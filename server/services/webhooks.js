import { query, withTransaction } from '../db/index.js';
import { decrypt, hmacHex, randomId } from '../lib/crypto.js';
import { badRequest } from '../lib/http.js';
import { logAudit } from './audit.js';

export const WEBHOOK_EVENTS = [
  'payment.paid',
  'payment.expired',
  'withdrawal.completed',
  'withdrawal.failed',
];

export async function createEndpoint({ userId, url, events, secret }) {
  let parsed;
  try {
    parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    throw badRequest('invalid_webhook_url', 'URL de webhook inválida (somente http/https).');
  }
  const selected = (events?.length ? events : WEBHOOK_EVENTS).filter((e) => WEBHOOK_EVENTS.includes(e));
  if (selected.length === 0) throw badRequest('invalid_webhook_events', 'Selecione ao menos um evento válido.');

  const id = randomId();
  const { encrypt } = await import('../lib/crypto.js');
  await query(
    `INSERT INTO webhook_endpoints (id, user_id, url, secret_encrypted, events)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, userId, url, encrypt(secret), selected.join(',')],
  );
  return { id, url, events: selected };
}

export async function listEndpoints(userId) {
  const res = await query('SELECT * FROM webhook_endpoints WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  const deliveries = await query(
    `SELECT d.* FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.id = d.endpoint_id
      WHERE e.user_id = $1 ORDER BY d.created_at DESC LIMIT 50`,
    [userId],
  );
  return {
    endpoints: res.rows.map((r) => ({
      id: r.id,
      url: r.url,
      events: String(r.events).split(','),
      active: r.active,
      created_at: r.created_at,
    })),
    deliveries: deliveries.rows.map((d) => ({
      id: d.id,
      endpoint_id: d.endpoint_id,
      event: d.event,
      status: d.status,
      attempts: d.attempts,
      last_status: d.last_status,
      last_error: d.last_error,
      delivered_at: d.delivered_at,
      created_at: d.created_at,
    })),
  };
}

export async function deleteEndpoint(userId, id) {
  const res = await query('DELETE FROM webhook_endpoints WHERE id = $1 AND user_id = $2 RETURNING id', [id, userId]);
  if (res.rows.length === 0) throw badRequest('webhook_not_found', 'Webhook não encontrado.');
  return { deleted: true };
}

/**
 * Enfileira o evento para todos os endpoints ativos do usuário inscritos no evento.
 * Executa dentro da transação do chamador (client obrigatório).
 */
export async function enqueueEvent(client, { userId, event, reference, data }) {
  const endpoints = await client.query(
    'SELECT id, events FROM webhook_endpoints WHERE user_id = $1 AND active = TRUE',
    [userId],
  );
  const payload = { event, reference, created_at: new Date().toISOString(), data };
  let queued = 0;
  for (const endpoint of endpoints.rows) {
    const events = String(endpoint.events).split(',');
    if (!events.includes(event)) continue;
    const res = await client.query(
      `INSERT INTO webhook_deliveries (id, endpoint_id, dedupe_key, event, payload)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint_id, dedupe_key) DO NOTHING
       RETURNING id`,
      [randomId(), endpoint.id, `${event}:${reference}`, event, JSON.stringify(payload)],
    );
    if (res.rows.length > 0) queued += 1;
  }
  return queued;
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  return hmacHex(secret, `${timestamp}.${rawBody}`);
}

/** Entrega (tentativa real via HTTP) todas as entregas vencidas. */
export async function deliverPending({ limit = 20, fetchImpl = fetch } = {}) {
  const due = await query(
    `SELECT d.*, e.url, e.secret_encrypted, e.user_id AS endpoint_user_id
       FROM webhook_deliveries d
       JOIN webhook_endpoints e ON e.id = d.endpoint_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND e.active = TRUE
      ORDER BY d.next_attempt_at ASC
      LIMIT $1`,
    [limit],
  );

  const results = [];
  for (const delivery of due.rows) {
    const rawBody = JSON.stringify(delivery.payload);
    const timestamp = Math.floor(Date.now() / 1000);
    let secret;
    try {
      secret = decrypt(delivery.secret_encrypted);
    } catch {
      await markDelivery(delivery.id, {
        status: 'failed',
        error: 'secret_unreadable',
      });
      continue;
    }
    const signature = signWebhookPayload(secret, timestamp, rawBody);
    let statusCode = null;
    let errorMessage = null;
    try {
      const response = await fetchImpl(delivery.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'VSCPAY-Webhooks/1.0',
          'X-VSC-Event': delivery.event,
          'X-VSC-Delivery': delivery.id,
          'X-VSC-Timestamp': String(timestamp),
          'X-VSC-Signature': `t=${timestamp},v1=${signature}`,
        },
        body: rawBody,
        signal: AbortSignal.timeout(10000),
      });
      statusCode = response.status;
      if (!response.ok) errorMessage = `HTTP ${response.status}`;
    } catch (err) {
      errorMessage = err.message;
    }

    if (!errorMessage) {
      await markDelivery(delivery.id, { status: 'delivered', statusCode, error: null, increment: true });
      results.push({ id: delivery.id, delivered: true, status: statusCode });
    } else {
      const attempts = delivery.attempts + 1;
      const backoffSeconds = Math.min(3600, 30 * 2 ** (attempts - 1));
      const finalFailure = attempts >= 6;
      await query(
        `UPDATE webhook_deliveries
            SET attempts = $2,
                last_status = $3,
                last_error = $4,
                status = $5,
                next_attempt_at = now() + ($6 || ' seconds')::interval
          WHERE id = $1`,
        [delivery.id, attempts, statusCode, errorMessage, finalFailure ? 'failed' : 'pending', String(backoffSeconds)],
      );
      results.push({ id: delivery.id, delivered: false, status: statusCode, error: errorMessage, attempts });
    }
  }
  return results;
}

async function markDelivery(id, { status, statusCode = null, error = null, increment = false }) {
  await query(
    `UPDATE webhook_deliveries
        SET status = $2,
            last_status = $3,
            last_error = $4,
            attempts = attempts + $5,
            delivered_at = CASE WHEN $2 = 'delivered' THEN now() ELSE delivered_at END
      WHERE id = $1`,
    [id, status, statusCode, error, increment ? 1 : 0],
  );
}

/** Dispara a entrega imediatamente após a confirmação (best-effort) e registra auditoria. */
export async function flushAfterEvent(userId, event, reference) {
  try {
    await deliverPending({ limit: 10 });
    await logAudit({ userId, actor: 'system', action: 'webhook.dispatch', entity: 'event', entityId: reference, meta: { event } });
  } catch (err) {
    console.error('[vscpay:webhook] falha ao entregar webhook:', err.message);
  }
}

export { withTransaction };
