import { query, withTransaction } from '../db/index.js';
import { randomId } from '../lib/crypto.js';
import { badRequest, conflict, notFound, ProviderError } from '../lib/http.js';
import { getActiveProvider } from '../providers/index.js';
import { postLedger } from './ledger.js';
import { enqueueEvent } from './webhooks.js';
import { logAudit } from './audit.js';

export function serializePayment(row) {
  if (!row) return null;
  return {
    id: row.id,
    external_id: row.external_id ?? null,
    status: row.status,
    amount_cents: Number(row.amount_cents),
    description: row.description ?? null,
    pix: {
      copia_e_cola: row.pix_code ?? null,
      qr_code_image: row.qr_image ?? null,
      expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    },
    provider: row.provider,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    paid_at: row.paid_at ? new Date(row.paid_at).toISOString() : null,
  };
}

async function resolveCustomer(provider, providerName, userId, payer) {
  const cleanDoc = payer?.cpf ? String(payer.cpf).replace(/\D/g, '') : null;
  const email = payer?.email ? String(payer.email).trim().toLowerCase() : null;
  const dedupeKey = cleanDoc ? `cpf:${cleanDoc}` : email ? `email:${email}` : `default:${userId}`;

  const existing = await query(
    'SELECT provider_customer_id FROM provider_customers WHERE user_id = $1 AND provider = $2 AND dedupe_key = $3',
    [userId, providerName, dedupeKey],
  );
  if (existing.rows.length > 0) return existing.rows[0].provider_customer_id;

  const created = await provider.createCustomer({
    name: payer?.name || 'Cliente VSCPAY',
    cpfCnpj: cleanDoc,
    email,
    externalReference: `vscpay:${userId}`,
  });

  await query(
    `INSERT INTO provider_customers (id, user_id, provider, dedupe_key, provider_customer_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, provider, dedupe_key) DO UPDATE SET provider_customer_id = EXCLUDED.provider_customer_id`,
    [randomId(), userId, providerName, dedupeKey, created.id],
  );
  return created.id;
}

/**
 * Cria uma cobrança Pix real no provedor financeiro configurado.
 */
export async function createPayment({ userId, apiKeyId = null, input, ip = null }) {
  const { provider, name: providerName } = await getActiveProvider();

  const amountCents = input.amount_cents ?? Math.round(Number(input.amount) * 100);
  if (!Number.isInteger(amountCents) || amountCents < 100) {
    throw badRequest('invalid_amount', 'Valor inválido. Informe amount (reais) ou amount_cents >= 100.');
  }

  // Reutiliza cobrança pendente equivalente quando o cliente externo informa external_id repetido.
  if (input.external_id) {
    const existing = await query(
      'SELECT * FROM payments WHERE user_id = $1 AND external_id = $2',
      [userId, input.external_id],
    );
    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      if (Number(row.amount_cents) === amountCents) return { payment: serializePayment(row), reused: true };
      throw conflict('external_id_conflict', 'external_id já utilizado com outro valor.', {
        payment_id: row.id,
        amount_cents: Number(row.amount_cents),
      });
    }
  }

  const paymentId = randomId();
  const customerId = await resolveCustomer(provider, providerName, userId, input.payer || {});

  const charge = await provider.createCharge({
    amountCents,
    description: input.description || null,
    externalReference: paymentId,
    customerId,
  });
  if (!charge?.providerPaymentId) {
    throw new ProviderError('Provedor não retornou o identificador da cobrança.', {
      code: 'provider_invalid_response',
      provider: providerName,
    });
  }

  const expiresAt =
    charge.expiresAt ||
    new Date(Date.now() + (Number(input.expires_in_seconds) || 3600) * 1000).toISOString();
  const qrImage = charge.qrImageBase64 ? `data:${charge.qrImageMime || 'image/png'};base64,${charge.qrImageBase64}` : null;

  const inserted = await query(
    `INSERT INTO payments
       (id, user_id, external_id, description, amount_cents, status, provider, provider_payment_id,
        pix_code, qr_image, expires_at, api_key_id)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$10,$11)
     RETURNING *`,
    [
      paymentId,
      userId,
      input.external_id ?? null,
      input.description ?? null,
      amountCents,
      providerName,
      charge.providerPaymentId,
      charge.pixCode ?? null,
      qrImage,
      expiresAt,
      apiKeyId,
    ],
  );

  await logAudit({
    userId,
    actor: apiKeyId ? 'api_key' : 'user',
    action: 'payment.created',
    entity: 'payment',
    entityId: paymentId,
    ip,
    meta: { amount_cents: amountCents, provider: providerName, external_id: input.external_id ?? null },
  });

  return { payment: serializePayment(inserted.rows[0]), reused: false };
}

export async function getPaymentById({ userId, id }) {
  const res = await query('SELECT * FROM payments WHERE id = $1 AND user_id = $2', [id, userId]);
  if (res.rows.length === 0) throw notFound('payment_not_found', 'Cobrança não encontrada.');
  return res.rows[0];
}

export async function listPayments({ userId, limit = 50, status = null }) {
  const params = [userId];
  let sql = 'SELECT * FROM payments WHERE user_id = $1';
  if (status) {
    params.push(status);
    sql += ` AND status = $${params.length}`;
  }
  params.push(limit);
  sql += ` ORDER BY created_at DESC LIMIT $${params.length}`;
  const res = await query(sql, params);
  return res.rows.map(serializePayment);
}

/**
 * Confirma (ou expira) uma cobrança com garantia de idempotência contábil.
 * Só a transição pending -> paid gera lançamento no ledger e webhook.
 */
export async function applyPaymentStatus(paymentId, { status, paidAt = null, source = 'provider' }) {
  if (!['paid', 'expired', 'cancelled', 'failed'].includes(status)) {
    throw badRequest('invalid_status_transition', 'Status de pagamento inválido.');
  }

  const outcome = await withTransaction(async (client) => {
    const current = await client.query('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId]);
    if (current.rows.length === 0) return { changed: false, payment: null, reason: 'not_found' };
    const payment = current.rows[0];
    if (payment.status !== 'pending') {
      return { changed: false, payment, reason: 'already_final' };
    }

    if (status === 'paid') {
      const updated = await client.query(
        `UPDATE payments
            SET status = 'paid', paid_at = COALESCE($2::timestamptz, now()), updated_at = now()
          WHERE id = $1 AND status = 'pending'
          RETURNING *`,
        [paymentId, paidAt],
      );
      if (updated.rows.length === 0) return { changed: false, payment, reason: 'already_final' };

      await postLedger({
        client,
        userId: payment.user_id,
        reference: `payment:${paymentId}:settlement`,
        kind: 'payment.settlement',
        description: `Cobrança Pix ${paymentId} confirmada`,
        entries: [
          { account: 'providerClearing', direction: 'debit', amountCents: Number(payment.amount_cents) },
          { account: { userId: payment.user_id }, direction: 'credit', amountCents: Number(payment.amount_cents) },
        ],
      });

      await client.query(
        `INSERT INTO transactions
           (id, user_id, type, direction, amount_cents, status, description, payment_id)
         VALUES ($1, $2, 'payment', 'in', $3, 'paid', $4, $5)
         ON CONFLICT (payment_id) WHERE payment_id IS NOT NULL DO NOTHING`,
        [
          randomId(),
          payment.user_id,
          Number(payment.amount_cents),
          payment.description || `Cobrança Pix ${payment.external_id || payment.id}`,
          payment.id,
        ],
      );

      await enqueueEvent(client, {
        userId: payment.user_id,
        event: 'payment.paid',
        reference: `payment:${paymentId}`,
        data: {
          payment_id: payment.id,
          external_id: payment.external_id,
          status: 'paid',
          amount_cents: Number(payment.amount_cents),
          paid_at: new Date().toISOString(),
          description: payment.description,
        },
      });

      await logAudit({
        client,
        userId: payment.user_id,
        actor: source,
        action: 'payment.paid',
        entity: 'payment',
        entityId: payment.id,
        meta: { amount_cents: Number(payment.amount_cents) },
      });

      return { changed: true, payment: updated.rows[0], reason: 'settled' };
    }

    const updated = await client.query(
      `UPDATE payments
          SET status = $2, updated_at = now()
        WHERE id = $1 AND status = 'pending'
        RETURNING *`,
      [paymentId, status],
    );
    if (updated.rows.length === 0) return { changed: false, payment, reason: 'already_final' };

    if (status === 'expired') {
      await enqueueEvent(client, {
        userId: payment.user_id,
        event: 'payment.expired',
        reference: `payment:${paymentId}`,
        data: {
          payment_id: payment.id,
          external_id: payment.external_id,
          status: 'expired',
          amount_cents: Number(payment.amount_cents),
        },
      });
      await logAudit({
        client,
        userId: payment.user_id,
        actor: source,
        action: 'payment.expired',
        entity: 'payment',
        entityId: payment.id,
      });
    }
    return { changed: true, payment: updated.rows[0], reason: status };
  });

  return outcome;
}

/**
 * Consulta o estado real da cobrança no provedor (quando pendente) e aplica a transição.
 */
export async function refreshPayment({ userId, id, force = false }) {
  const payment = await getPaymentById({ userId, id });
  if (payment.status !== 'pending') return serializePayment(payment);

  if (!force && payment.expires_at && new Date(payment.expires_at).getTime() < Date.now()) {
    const result = await applyPaymentStatus(payment.id, { status: 'expired', source: 'expiry_check' });
    return serializePayment(result.payment || payment);
  }

  let provider;
  try {
    ({ provider } = await getActiveProvider());
  } catch {
    // Provedor não configurado: apenas expira localmente se o prazo passou.
    if (payment.expires_at && new Date(payment.expires_at).getTime() < Date.now()) {
      const result = await applyPaymentStatus(payment.id, { status: 'expired', source: 'expiry_check' });
      return serializePayment(result.payment || payment);
    }
    return serializePayment(payment);
  }

  if (!payment.provider_payment_id) return serializePayment(payment);

  const remote = await provider.getCharge(payment.provider_payment_id);
  if (remote.status === 'paid') {
    const result = await applyPaymentStatus(payment.id, {
      status: 'paid',
      paidAt: remote.paidAt ? new Date(remote.paidAt).toISOString() : null,
      source: 'provider_poll',
    });
    return serializePayment(result.payment || payment);
  }
  if (remote.status === 'expired' || remote.status === 'cancelled') {
    const result = await applyPaymentStatus(payment.id, {
      status: remote.status === 'cancelled' ? 'cancelled' : 'expired',
      source: 'provider_poll',
    });
    return serializePayment(result.payment || payment);
  }
  return serializePayment(payment);
}
