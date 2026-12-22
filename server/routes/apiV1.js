import { Router } from 'express';
import { query } from '../db/index.js';
import { asyncRoute, badRequest, notFound, toJsonSafe } from '../lib/http.js';
import { runIdempotent } from '../lib/idempotency.js';
import { requireApiKey } from '../middleware/auth.js';
import { getFinancialSummary } from '../services/ledger.js';
import { createPayment, refreshPayment } from '../services/payments.js';
import { getWithdrawalById, refreshWithdrawal, requestWithdrawal, serializeWithdrawal } from '../services/withdrawals.js';
import { getActiveProvider } from '../providers/index.js';

export const apiV1 = Router();
apiV1.use(requireApiKey);

function serializeTx(row) {
  return {
    id: row.id,
    type: row.type,
    direction: row.direction,
    amount_cents: Number(row.amount_cents),
    status: row.status,
    description: row.description,
    payment_id: row.payment_id,
    withdrawal_id: row.withdrawal_id,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
  };
}

/**
 * POST /api/v1/payments — cria uma cobrança Pix real.
 * Suporta Idempotency-Key para evitar cobranças duplicadas.
 */
apiV1.post(
  '/payments',
  asyncRoute(async (req, res) => {
    const body = req.body || {};
    const result = await runIdempotent({
      userId: req.user.id,
      scope: 'POST /api/v1/payments',
      key: req.headers['idempotency-key'],
      requestPayload: body,
      handler: async () => {
        const { payment, reused } = await createPayment({
          userId: req.user.id,
          apiKeyId: req.apiKey.id,
          input: body,
          ip: req.ip,
        });
        return { status: reused ? 200 : 201, body: { data: payment } };
      },
    });
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  }),
);

/** GET /api/v1/payments/:id — consulta cobrança, sincronizando estado real no provedor. */
apiV1.get(
  '/payments/:id',
  asyncRoute(async (req, res) => {
    const payment = await refreshPayment({ userId: req.user.id, id: req.params.id });
    res.json({ data: payment });
  }),
);

/** GET /api/v1/balance — saldos calculados do ledger. */
apiV1.get(
  '/balance',
  asyncRoute(async (req, res) => {
    const summary = await getFinancialSummary(req.user.id);
    let providerBalance = null;
    try {
      const { provider, name } = await getActiveProvider({ requireConfigured: false });
      if ((await import('../services/settings.js')).getProviderConfig) {
        const cfg = await (await import('../services/settings.js')).getProviderConfig();
        if (cfg?.[name]?.api_key) {
          const bal = await provider.getBalance();
          providerBalance = { provider: name, available_cents: bal.availableCents };
        }
      }
    } catch {
      providerBalance = null;
    }
    res.json({
      data: {
        currency: 'BRL',
        available_cents: summary.available_cents,
        pending_cents: summary.pending_cents,
        pending_withdrawals_cents: summary.pending_withdrawals_cents,
        total_received_cents: summary.total_received_cents,
        total_withdrawn_cents: summary.total_withdrawn_cents,
        transactions_count: summary.transactions_count,
        provider_balance: providerBalance,
      },
    });
  }),
);

/** POST /api/v1/withdrawals — solicita transferência Pix real (exige provedor configurado). */
apiV1.post(
  '/withdrawals',
  asyncRoute(async (req, res) => {
    const body = req.body || {};
    const result = await runIdempotent({
      userId: req.user.id,
      scope: 'POST /api/v1/withdrawals',
      key: req.headers['idempotency-key'],
      requestPayload: body,
      handler: async () => {
        const withdrawal = await requestWithdrawal({
          userId: req.user.id,
          input: body,
          ip: req.ip,
        });
        return { status: 201, body: { data: withdrawal } };
      },
    });
    if (result.replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.status).json(result.body);
  }),
);

apiV1.get(
  '/withdrawals/:id',
  asyncRoute(async (req, res) => {
    const withdrawal = await refreshWithdrawal({ userId: req.user.id, id: req.params.id });
    res.json({ data: withdrawal });
  }),
);

/** GET /api/v1/transactions — histórico de movimentações. */
apiV1.get(
  '/transactions',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const params = [req.user.id];
    let sql = 'SELECT * FROM transactions WHERE user_id = $1';
    if (req.query.type) {
      params.push(String(req.query.type));
      sql += ` AND type = $${params.length}`;
    }
    if (req.query.status) {
      params.push(String(req.query.status));
      sql += ` AND status = $${params.length}`;
    }
    params.push(limit);
    sql += ` ORDER BY created_at DESC LIMIT $${params.length}`;
    const rows = await query(sql, params);
    res.json({ data: rows.rows.map(serializeTx), count: rows.rows.length });
  }),
);
