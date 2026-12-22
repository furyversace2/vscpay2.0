import { Router } from 'express';
import { query } from '../db/index.js';
import { randomId } from '../lib/crypto.js';
import { asyncRoute, ProviderError } from '../lib/http.js';
import { getProviderForWebhook } from '../providers/index.js';
import { applyPaymentStatus } from '../services/payments.js';
import { applyWithdrawalStatus } from '../services/withdrawals.js';
import { flushAfterEvent } from '../services/webhooks.js';

export const inboundRouter = Router();

/**
 * POST /webhooks/provider/:provider — recebe a notificação do provedor financeiro.
 * Valida o token do provedor, deduplica por event_id e aplica a transição contábil
 * de forma idempotente (um evento repetido nunca credita duas vezes).
 */
inboundRouter.post(
  '/provider/:provider',
  asyncRoute(async (req, res) => {
    const providerName = String(req.params.provider || '').toLowerCase();
    let provider;
    try {
      provider = await getProviderForWebhook(providerName);
    } catch (err) {
      const status = err?.status === 401 ? 401 : err?.status === 503 ? 503 : 400;
      return res.status(status).json({ error: { code: err.code || 'provider_webhook_unavailable', message: err.message } });
    }

    let parsed;
    try {
      parsed = provider.verifyAndParseWebhook({ headers: req.headers, body: req.body ?? {} });
    } catch (err) {
      if (err instanceof ProviderError) {
        const status = err.code === 'invalid_provider_signature' ? 401 : 503;
        return res.status(status).json({ error: { code: err.code, message: err.message } });
      }
      throw err;
    }

    const inserted = await query(
      `INSERT INTO provider_events (id, provider, event_id, event_type, payload, result)
       VALUES ($1, $2, $3, $4, $5, 'received')
       ON CONFLICT (provider, event_id) DO NOTHING
       RETURNING id`,
      [randomId(), providerName, parsed.eventId, parsed.eventType, JSON.stringify(req.body ?? {})],
    );
    if (inserted.rows.length === 0) {
      return res.json({ received: true, duplicate: true });
    }
    const eventRowId = inserted.rows[0].id;

    let outcome = { action: 'ignored' };
    let userId = null;
    let eventName = null;
    let reference = null;

    try {
      if (parsed.type === 'payment.paid' || parsed.type === 'payment.expired') {
        if (!parsed.providerPaymentId) {
          outcome = { action: parsed.type, ignored_reason: 'missing_payment_id' };
        } else {
          const found = await query(
            'SELECT * FROM payments WHERE provider = $1 AND provider_payment_id = $2',
            [providerName, parsed.providerPaymentId],
          );
          const payment = found.rows[0];
          if (!payment) {
            outcome = { action: parsed.type, ignored_reason: 'payment_not_found' };
          } else {
            const status = parsed.type === 'payment.paid' ? 'paid' : 'expired';
            const result = await applyPaymentStatus(payment.id, {
              status,
              paidAt: req.body?.payment?.paymentDate || req.body?.payment?.confirmedDate || null,
              source: 'provider_webhook',
            });
            outcome = {
              action: parsed.type,
              payment_id: payment.id,
              changed: result.changed,
              reason: result.reason,
            };
            if (result.changed) {
              userId = payment.user_id;
              eventName = parsed.type;
              reference = `payment:${payment.id}`;
            }
          }
        }
      } else if (parsed.type === 'transfer.completed' || parsed.type === 'transfer.failed') {
        if (!parsed.providerTransferId) {
          outcome = { action: parsed.type, ignored_reason: 'missing_transfer_id' };
        } else {
          const found = await query(
            'SELECT * FROM withdrawals WHERE provider = $1 AND provider_transfer_id = $2',
            [providerName, parsed.providerTransferId],
          );
          const withdrawal = found.rows[0];
          if (!withdrawal) {
            outcome = { action: parsed.type, ignored_reason: 'withdrawal_not_found' };
          } else {
            const status = parsed.type === 'transfer.completed' ? 'completed' : 'failed';
            const reason =
              status === 'failed'
                ? req.body?.transfer?.failReason || req.body?.transfer?.status || 'Transferência rejeitada pelo provedor.'
                : null;
            const result = await applyWithdrawalStatus(withdrawal.id, {
              status,
              reason,
              source: 'provider_webhook',
            });
            outcome = {
              action: parsed.type,
              withdrawal_id: withdrawal.id,
              changed: result.changed,
            };
            if (result.changed) {
              userId = withdrawal.user_id;
              eventName = status === 'completed' ? 'withdrawal.completed' : 'withdrawal.failed';
              reference = `withdrawal:${withdrawal.id}`;
            }
          }
        }
      }

      await query('UPDATE provider_events SET result = $2 WHERE id = $1', [
        eventRowId,
        JSON.stringify(outcome),
      ]);
    } catch (err) {
      await query('UPDATE provider_events SET result = $2 WHERE id = $1', [
        eventRowId,
        JSON.stringify({ error: err?.message || 'processing_error' }),
      ]).catch(() => {});
      throw err;
    }

    if (userId && eventName) {
      await flushAfterEvent(userId, eventName, reference);
    }
    res.json({ received: true, ...outcome });
  }),
);
