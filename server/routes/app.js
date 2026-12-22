import { Router } from 'express';
import { query } from '../db/index.js';
import { encrypt, randomId, randomToken, sha256Hex } from '../lib/crypto.js';
import { asyncRoute, badRequest, forbidden, notFound, toJsonSafe } from '../lib/http.js';
import { runIdempotent } from '../lib/idempotency.js';
import { requireOwner, requireUser } from '../middleware/auth.js';
import { getDailyVolume, getFinancialSummary } from '../services/ledger.js';
import {
  createPayment,
  listPayments,
  refreshPayment,
  serializePayment,
} from '../services/payments.js';
import {
  listWithdrawals,
  refreshWithdrawal,
  requestWithdrawal,
} from '../services/withdrawals.js';
import {
  getProviderStatus,
  publicBaseUrl,
  saveProviderConfig,
} from '../services/settings.js';
import {
  WEBHOOK_EVENTS,
  createEndpoint,
  deleteEndpoint,
  listEndpoints,
} from '../services/webhooks.js';
import { logAudit } from '../services/audit.js';

export const appRouter = Router();
appRouter.use(requireUser);

function serializeTransaction(row) {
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

function serializeApiKey(row) {
  return {
    id: row.id,
    name: row.name,
    key_id: row.key_id,
    require_signature: row.require_signature,
    revoked_at: row.revoked_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

appRouter.get(
  '/overview',
  asyncRoute(async (req, res) => {
    const userId = req.user.id;
    const [summary, chart, transactions, payments, withdrawals, provider, pixKeys, apiKeys, hookData] =
      await Promise.all([
        getFinancialSummary(userId),
        getDailyVolume(userId, 14),
        query('SELECT * FROM transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 12', [userId]),
        query('SELECT * FROM payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 8', [userId]),
        query('SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC LIMIT 8', [userId]),
        getProviderStatus(),
        query('SELECT * FROM pix_keys WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
        query('SELECT * FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC', [userId]),
        listEndpoints(userId),
      ]);

    const base = publicBaseUrl(req);
    res.json(
      toJsonSafe({
        summary,
        chart,
        recent_transactions: transactions.rows.map(serializeTransaction),
        recent_payments: payments.rows.map(serializePayment),
        recent_withdrawals: withdrawals.rows,
        provider,
        pix_keys: pixKeys.rows.map((k) => ({
          id: k.id,
          label: k.label,
          key: k.key,
          key_type: k.key_type,
          holder_name: k.holder_name,
          holder_document: k.holder_document,
          created_at: k.created_at,
        })),
        api_keys: apiKeys.rows.map(serializeApiKey),
        webhooks: hookData,
        integration: {
          api_base_url: `${base}/api/v1`,
          provider_webhook_url: `${base}/webhooks/provider/${provider.provider}`,
          docs_url: `${base}/docs`,
          openapi_url: `${base}/api/openapi.json`,
        },
      }),
    );
  }),
);

appRouter.get(
  '/transactions',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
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
    res.json({ data: rows.rows.map(serializeTransaction) });
  }),
);

appRouter.get(
  '/payments',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const status = req.query.status ? String(req.query.status) : null;
    const payments = await listPayments({ userId: req.user.id, limit, status });
    res.json({ data: payments });
  }),
);

appRouter.post(
  '/payments',
  asyncRoute(async (req, res) => {
    const { payment, reused } = await createPayment({
      userId: req.user.id,
      input: req.body || {},
      ip: req.ip,
    });
    res.status(reused ? 200 : 201).json({ data: payment });
  }),
);

appRouter.get(
  '/payments/:id',
  asyncRoute(async (req, res) => {
    const payment = await refreshPayment({ userId: req.user.id, id: req.params.id });
    res.json({ data: payment });
  }),
);

appRouter.get(
  '/withdrawals',
  asyncRoute(async (req, res) => {
    const withdrawals = await listWithdrawals({ userId: req.user.id, limit: 100 });
    res.json({ data: withdrawals });
  }),
);

appRouter.post(
  '/withdrawals',
  asyncRoute(async (req, res) => {
    const withdrawal = await requestWithdrawal({
      userId: req.user.id,
      input: req.body || {},
      ip: req.ip,
    });
    res.status(201).json({ data: withdrawal });
  }),
);

appRouter.get(
  '/withdrawals/:id',
  asyncRoute(async (req, res) => {
    const withdrawal = await refreshWithdrawal({ userId: req.user.id, id: req.params.id });
    res.json({ data: withdrawal });
  }),
);

// Chaves Pix cadastradas para saque
appRouter.get(
  '/pix-keys',
  asyncRoute(async (req, res) => {
    const rows = await query('SELECT * FROM pix_keys WHERE user_id = $1 ORDER BY created_at DESC', [req.user.id]);
    res.json({ data: rows.rows });
  }),
);

appRouter.post(
  '/pix-keys',
  asyncRoute(async (req, res) => {
    const { key, key_type, label, holder_name, holder_document } = req.body || {};
    if (!key || String(key).trim().length < 3) throw badRequest('invalid_pix_key', 'Informe uma chave Pix válida.');
    const id = randomId();
    try {
      await query(
        `INSERT INTO pix_keys (id, user_id, label, key, key_type, holder_name, holder_document)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, req.user.id, label || null, String(key).trim(), key_type || 'evp', holder_name || null, holder_document || null],
      );
    } catch (err) {
      if (String(err?.message || '').includes('duplicate key')) {
        throw badRequest('pix_key_duplicate', 'Esta chave Pix já está cadastrada.');
      }
      throw err;
    }
    const row = await query('SELECT * FROM pix_keys WHERE id = $1', [id]);
    res.status(201).json({ data: row.rows[0] });
  }),
);

appRouter.delete(
  '/pix-keys/:id',
  asyncRoute(async (req, res) => {
    const del = await query('DELETE FROM pix_keys WHERE id = $1 AND user_id = $2 RETURNING id', [
      req.params.id,
      req.user.id,
    ]);
    if (del.rows.length === 0) throw notFound('pix_key_not_found', 'Chave Pix não encontrada.');
    res.json({ deleted: true });
  }),
);

// API Keys (a secret só é exibida uma vez, na criação)
appRouter.get(
  '/api-keys',
  asyncRoute(async (req, res) => {
    const rows = await query('SELECT * FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC', [req.user.id]);
    res.json({ data: rows.rows.map(serializeApiKey) });
  }),
);

appRouter.post(
  '/api-keys',
  asyncRoute(async (req, res) => {
    const { name, require_signature } = req.body || {};
    if (!name || String(name).trim().length < 2) throw badRequest('invalid_name', 'Informe um nome para a API Key.');
    const keyId = `vsc_${randomToken(9)}`;
    const secret = `vsc_sk_${randomToken(24)}`;
    const id = randomId();
    const signature = require_signature !== undefined ? Boolean(require_signature) : true;
    await query(
      `INSERT INTO api_keys (id, user_id, name, key_id, secret_hash, secret_encrypted, key_encrypted, require_signature)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, req.user.id, String(name).trim(), keyId, sha256Hex(secret), encrypt(secret), encrypt(keyId), signature],
    );
    await logAudit({
      userId: req.user.id,
      actor: 'user',
      action: 'api_key.created',
      entity: 'api_key',
      entityId: id,
      ip: req.ip,
    });
    res.status(201).json({
      data: {
        id,
        name: String(name).trim(),
        key_id: keyId,
        api_secret: secret,
        require_signature: signature,
        warning: 'Guarde a API Secret agora: ela não será exibida novamente.',
      },
    });
  }),
);

appRouter.post(
  '/api-keys/:id/revoke',
  asyncRoute(async (req, res) => {
    const updated = await query(
      `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
      [req.params.id, req.user.id],
    );
    if (updated.rows.length === 0) throw notFound('api_key_not_found', 'API Key não encontrada ou já revogada.');
    await logAudit({ userId: req.user.id, actor: 'user', action: 'api_key.revoked', entity: 'api_key', entityId: req.params.id, ip: req.ip });
    res.json({ revoked: true });
  }),
);

// Webhooks de saída
appRouter.get(
  '/webhooks',
  asyncRoute(async (req, res) => {
    const data = await listEndpoints(req.user.id);
    res.json({ data, events: WEBHOOK_EVENTS });
  }),
);

appRouter.post(
  '/webhooks',
  asyncRoute(async (req, res) => {
    const { url, events, secret } = req.body || {};
    if (!url) throw badRequest('missing_url', 'Informe a URL de webhook (https).');
    const finalSecret = secret && String(secret).length >= 16 ? String(secret) : `vsc_whsec_${randomToken(24)}`;
    const endpoint = await createEndpoint({ userId: req.user.id, url, events, secret: finalSecret });
    await logAudit({ userId: req.user.id, actor: 'user', action: 'webhook.created', entity: 'webhook', entityId: endpoint.id, ip: req.ip });
    res.status(201).json({ data: { ...endpoint, secret: finalSecret } });
  }),
);

appRouter.delete(
  '/webhooks/:id',
  asyncRoute(async (req, res) => {
    const result = await deleteEndpoint(req.user.id, req.params.id);
    res.json(result);
  }),
);

// Configuração do provedor financeiro (credenciais nunca são devolvidas)
appRouter.get(
  '/settings/provider',
  asyncRoute(async (_req, res) => {
    const status = await getProviderStatus();
    res.json({ data: status });
  }),
);

appRouter.put(
  '/settings/provider',
  requireOwner,
  asyncRoute(async (req, res) => {
    const body = req.body || {};
    const asaas = body.asaas || {};
    if (asaas.environment && !['production', 'sandbox'].includes(asaas.environment)) {
      throw badRequest('invalid_environment', 'environment deve ser production ou sandbox.');
    }
    if (asaas.base_url) {
      try {
        const u = new URL(asaas.base_url);
        if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
      } catch {
        throw badRequest('invalid_base_url', 'base_url inválida.');
      }
    }
    await saveProviderConfig({
      provider: body.provider || 'asaas',
      asaas: {
        api_key: asaas.api_key ? String(asaas.api_key).trim() : undefined,
        webhook_token: asaas.webhook_token ? String(asaas.webhook_token).trim() : undefined,
        environment: asaas.environment,
        base_url: asaas.base_url ? String(asaas.base_url).trim() : undefined,
      },
    });
    await logAudit({ userId: req.user.id, actor: 'user', action: 'provider.settings_updated', entity: 'settings', ip: req.ip });
    const status = await getProviderStatus();
    res.json({ data: status });
  }),
);

appRouter.get(
  '/audit-logs',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    const rows = await query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1', [limit]);
    res.json({ data: rows.rows });
  }),
);
