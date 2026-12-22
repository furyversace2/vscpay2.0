import { query, withTransaction } from '../db/index.js';
import { randomId } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/http.js';
import { getActiveProvider } from '../providers/index.js';
import { getUserAvailableCents, lockUserBalance, postLedger } from './ledger.js';
import { enqueueEvent } from './webhooks.js';
import { logAudit } from './audit.js';

export function serializeWithdrawal(row) {
  if (!row) return null;
  return {
    id: row.id,
    amount_cents: Number(row.amount_cents),
    status: row.status,
    pix_key: row.pix_key,
    pix_key_type: row.pix_key_type,
    holder_name: row.holder_name,
    description: row.description,
    provider: row.provider,
    provider_transfer_id: row.provider_transfer_id,
    failure_reason: row.failure_reason,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    completed_at: row.completed_at ? new Date(row.completed_at).toISOString() : null,
  };
}

export async function getWithdrawalById({ userId, id }) {
  const res = await query('SELECT * FROM withdrawals WHERE id = $1 AND user_id = $2', [id, userId]);
  if (res.rows.length === 0) throw notFound('withdrawal_not_found', 'Saque não encontrado.');
  return res.rows[0];
}

export async function listWithdrawals({ userId, limit = 50 }) {
  const res = await query(
    'SELECT * FROM withdrawals WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
    [userId, limit],
  );
  return res.rows.map(serializeWithdrawal);
}

/**
 * Solicita um saque: reserva o valor no ledger e executa a transferência Pix real via provedor.
 * Se o provedor rejeitar, a reserva é estornada e o saque fica 'failed'.
 */
export async function requestWithdrawal({ userId, input, ip = null }) {
  const { provider, name: providerName } = await getActiveProvider();

  const amountCents = input.amount_cents ?? Math.round(Number(input.amount) * 100);
  if (!Number.isInteger(amountCents) || amountCents < 100) {
    throw badRequest('invalid_amount', 'Valor de saque inválido (mínimo R$ 1,00).');
  }
  if (!input.pix_key || String(input.pix_key).trim().length < 3) {
    throw badRequest('invalid_pix_key', 'Informe uma chave Pix válida.');
  }

  const withdrawalId = randomId();
  const pixKey = String(input.pix_key).trim();

  await withTransaction(async (client) => {
    await lockUserBalance(userId, client);
    const available = await getUserAvailableCents(userId, client);
    if (available < amountCents) {
      throw badRequest('insufficient_funds', 'Saldo disponível insuficiente para o saque.', {
        available_cents: available,
        requested_cents: amountCents,
      });
    }

    await client.query(
      `INSERT INTO withdrawals
         (id, user_id, amount_cents, status, pix_key, pix_key_type, holder_name, holder_document, description, provider)
       VALUES ($1,$2,$3,'processing',$4,$5,$6,$7,$8,$9)`,
      [
        withdrawalId,
        userId,
        amountCents,
        pixKey,
        input.pix_key_type || null,
        input.holder_name || null,
        input.holder_document || null,
        input.description || null,
        providerName,
      ],
    );

    await postLedger({
      client,
      userId,
      reference: `withdrawal:${withdrawalId}:reserve`,
      kind: 'withdrawal.reserve',
      description: `Reserva de saque ${withdrawalId}`,
      entries: [
        { account: { userId }, direction: 'debit', amountCents },
        { account: 'withdrawalClearing', direction: 'credit', amountCents },
      ],
    });

    await client.query(
      `INSERT INTO transactions (id, user_id, type, direction, amount_cents, status, description, withdrawal_id)
       VALUES ($1,$2,'withdrawal','out',$3,'processing',$4,$5)`,
      [randomId(), userId, amountCents, input.description || `Saque Pix ${pixKey}`, withdrawalId],
    );

    await logAudit({
      client,
      userId,
      actor: 'user',
      action: 'withdrawal.requested',
      entity: 'withdrawal',
      entityId: withdrawalId,
      ip,
      meta: { amount_cents: amountCents, provider: providerName },
    });
  });

  // Transferência real no provedor (fora da transação do banco).
  try {
    const transfer = await provider.createTransfer({
      amountCents,
      pixKey,
      pixKeyType: input.pix_key_type || null,
      holderName: input.holder_name || null,
      holderDocument: input.holder_document || null,
      description: input.description || null,
      externalReference: withdrawalId,
    });

    await query(
      'UPDATE withdrawals SET provider_transfer_id = $2, updated_at = now() WHERE id = $1',
      [withdrawalId, transfer.providerTransferId],
    );

    if (transfer.status === 'completed') {
      await applyWithdrawalStatus(withdrawalId, { status: 'completed', source: 'provider_create' });
    } else if (transfer.status === 'failed') {
      await applyWithdrawalStatus(withdrawalId, {
        status: 'failed',
        reason: 'Provedor retornou a transferência como falha.',
        source: 'provider_create',
      });
    }
  } catch (err) {
    await applyWithdrawalStatus(withdrawalId, {
      status: 'failed',
      reason: err?.message || 'Falha ao solicitar transferência ao provedor.',
      source: 'provider_create',
    });
  }

  const row = await getWithdrawalById({ userId, id: withdrawalId });
  return serializeWithdrawal(row);
}

/**
 * Aplica transição final do saque. 'completed' só ocorre após confirmação do provedor.
 */
export async function applyWithdrawalStatus(withdrawalId, { status, reason = null, source = 'provider' }) {
  const outcome = await withTransaction(async (client) => {
    const current = await client.query('SELECT * FROM withdrawals WHERE id = $1 FOR UPDATE', [withdrawalId]);
    if (current.rows.length === 0) return { changed: false, withdrawal: null };
    const withdrawal = current.rows[0];
    if (withdrawal.status !== 'processing') return { changed: false, withdrawal };

    const updated = await client.query(
      `UPDATE withdrawals
          SET status = $2,
              failure_reason = $3,
              completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END,
              updated_at = now()
        WHERE id = $1 AND status = 'processing'
        RETURNING *`,
      [withdrawalId, status, status === 'failed' ? reason : null],
    );
    if (updated.rows.length === 0) return { changed: false, withdrawal };

    if (status === 'completed') {
      await postLedger({
        client,
        userId: withdrawal.user_id,
        reference: `withdrawal:${withdrawalId}:complete`,
        kind: 'withdrawal.complete',
        description: `Saque ${withdrawalId} confirmado pelo provedor`,
        entries: [
          { account: 'withdrawalClearing', direction: 'debit', amountCents: Number(withdrawal.amount_cents) },
          { account: 'providerClearing', direction: 'credit', amountCents: Number(withdrawal.amount_cents) },
        ],
      });
      await client.query(
        "UPDATE transactions SET status = 'completed' WHERE withdrawal_id = $1",
        [withdrawalId],
      );
      await enqueueEvent(client, {
        userId: withdrawal.user_id,
        event: 'withdrawal.completed',
        reference: `withdrawal:${withdrawalId}`,
        data: {
          withdrawal_id: withdrawal.id,
          status: 'completed',
          amount_cents: Number(withdrawal.amount_cents),
          provider_transfer_id: withdrawal.provider_transfer_id,
          completed_at: new Date().toISOString(),
        },
      });
      await logAudit({
        client,
        userId: withdrawal.user_id,
        actor: source,
        action: 'withdrawal.completed',
        entity: 'withdrawal',
        entityId: withdrawalId,
        meta: { amount_cents: Number(withdrawal.amount_cents) },
      });
    } else {
      await postLedger({
        client,
        userId: withdrawal.user_id,
        reference: `withdrawal:${withdrawalId}:refund`,
        kind: 'withdrawal.refund',
        description: `Estorno de saque ${withdrawalId} não realizado`,
        entries: [
          { account: 'withdrawalClearing', direction: 'debit', amountCents: Number(withdrawal.amount_cents) },
          { account: { userId: withdrawal.user_id }, direction: 'credit', amountCents: Number(withdrawal.amount_cents) },
        ],
      });
      await client.query(
        "UPDATE transactions SET status = 'failed' WHERE withdrawal_id = $1",
        [withdrawalId],
      );
      await enqueueEvent(client, {
        userId: withdrawal.user_id,
        event: 'withdrawal.failed',
        reference: `withdrawal:${withdrawalId}`,
        data: {
          withdrawal_id: withdrawal.id,
          status: 'failed',
          amount_cents: Number(withdrawal.amount_cents),
          failure_reason: reason,
        },
      });
      await logAudit({
        client,
        userId: withdrawal.user_id,
        actor: source,
        action: 'withdrawal.failed',
        entity: 'withdrawal',
        entityId: withdrawalId,
        meta: { reason },
      });
    }
    return { changed: true, withdrawal: updated.rows[0] };
  });

  return outcome;
}

export async function refreshWithdrawal({ userId, id }) {
  const withdrawal = await getWithdrawalById({ userId, id });
  if (withdrawal.status !== 'processing' || !withdrawal.provider_transfer_id) {
    return serializeWithdrawal(withdrawal);
  }
  let provider;
  try {
    ({ provider } = await getActiveProvider());
  } catch {
    return serializeWithdrawal(withdrawal);
  }
  const remote = await provider.getTransfer(withdrawal.provider_transfer_id);
  if (remote.status === 'completed' || remote.status === 'failed') {
    await applyWithdrawalStatus(withdrawal.id, { status: remote.status, source: 'provider_poll' });
  }
  const updated = await getWithdrawalById({ userId, id });
  return serializeWithdrawal(updated);
}
