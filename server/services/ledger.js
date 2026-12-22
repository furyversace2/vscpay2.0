import { query, withTransaction } from '../db/index.js';
import { randomId } from '../lib/crypto.js';
import { badRequest } from '../lib/http.js';

export const SYSTEM_ACCOUNTS = {
  providerClearing: { code: 'provider_clearing', name: 'Provedor — liquidação', type: 'asset' },
  withdrawalClearing: { code: 'withdrawal_clearing', name: 'Saídas em processamento', type: 'asset' },
  userPayable: { code: 'user_payable', name: 'Saldo do usuário', type: 'liability' },
};

let systemAccounts = null;

async function ensureSystemAccounts(client = null) {
  if (systemAccounts) return systemAccounts;
  const run = client ? client.query : query;
  const out = {};
  for (const key of Object.keys(SYSTEM_ACCOUNTS)) {
    const def = SYSTEM_ACCOUNTS[key];
    const existing = await run(
      "SELECT * FROM ledger_accounts WHERE user_id IS NULL AND code = $1",
      [def.code],
    );
    if (existing.rows.length > 0) {
      out[key] = existing.rows[0];
      continue;
    }
    const id = randomId();
    await run(
      'INSERT INTO ledger_accounts (id, user_id, code, name, type) VALUES ($1, NULL, $2, $3, $4)',
      [id, def.code, def.name, def.type],
    );
    out[key] = { id, user_id: null, code: def.code, name: def.name, type: def.type };
  }
  systemAccounts = out;
  return out;
}

export async function ensureUserAccount(userId, client = null) {
  const run = client ? client.query : query;
  const existing = await run(
    'SELECT * FROM ledger_accounts WHERE user_id = $1 AND code = $2',
    [userId, SYSTEM_ACCOUNTS.userPayable.code],
  );
  if (existing.rows.length > 0) return existing.rows[0];
  const id = randomId();
  await run(
    'INSERT INTO ledger_accounts (id, user_id, code, name, type) VALUES ($1, $2, $3, $4, $5)',
    [id, userId, SYSTEM_ACCOUNTS.userPayable.code, SYSTEM_ACCOUNTS.userPayable.name, 'liability'],
  );
  return { id, user_id: userId, code: 'user_payable', type: 'liability' };
}

/**
 * Lançamento contábil de dupla entrada, idempotente por `reference`.
 * `entries`: [{ account: 'providerClearing' | 'withdrawalClearing' | { userId }, direction, amountCents }]
 */
export async function postLedger({ reference, kind, description, entries, client = null, userId = null }) {
  const run = client ? client.query : query;

  const existing = await run('SELECT * FROM ledger_transactions WHERE reference = $1', [reference]);
  if (existing.rows.length > 0) {
    return { idempotent: true, transactionId: existing.rows[0].id };
  }

  const totals = entries.reduce(
    (acc, e) => {
      if (e.direction === 'debit') acc.debit += e.amountCents;
      if (e.direction === 'credit') acc.credit += e.amountCents;
      return acc;
    },
    { debit: 0, credit: 0 },
  );
  if (entries.length === 0 || totals.debit !== totals.credit || totals.debit <= 0) {
    throw badRequest('ledger_unbalanced', 'Lançamento contábil desbalanceado.');
  }
  for (const e of entries) {
    if (!Number.isInteger(e.amountCents) || e.amountCents <= 0) {
      throw badRequest('ledger_invalid_amount', 'Valor de lançamento inválido.');
    }
  }

  const system = await ensureSystemAccounts(client);
  const accounts = {};
  for (const e of entries) {
    if (typeof e.account === 'string') {
      const found = system[e.account];
      if (!found) throw badRequest('ledger_unknown_account', `Conta contábil desconhecida: ${e.account}`);
      accounts[e.account] = found;
    }
  }
  let userAccount = null;
  if (entries.some((e) => e.account && typeof e.account === 'object' && e.account.userId)) {
    userAccount = await ensureUserAccount(entries.find((e) => typeof e.account === 'object').account.userId, client);
  }

  const txId = randomId();
  const inserted = await run(
    'INSERT INTO ledger_transactions (id, reference, kind, description) VALUES ($1, $2, $3, $4) RETURNING id',
    [txId, reference, kind, description ?? null],
  );

  for (const e of entries) {
    const accountId =
      typeof e.account === 'string' ? accounts[e.account].id : userAccount.id;
    await run(
      'INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_cents) VALUES ($1, $2, $3, $4, $5)',
      [randomId(), inserted.rows[0].id, accountId, e.direction, e.amountCents],
    );
  }

  return { idempotent: false, transactionId: inserted.rows[0].id };
}

/**
 * Saldo disponível do usuário (passivo: créditos - débitos), em centavos.
 */
export async function getUserAvailableCents(userId, client = null) {
  const run = client ? client.query : query;
  const account = await ensureUserAccount(userId, client);
  const res = await run(
    `SELECT COALESCE(SUM(CASE WHEN direction = 'credit' THEN amount_cents ELSE -amount_cents END), 0) AS balance
       FROM ledger_entries WHERE account_id = $1`,
    [account.id],
  );
  return Number(res.rows[0]?.balance ?? 0);
}

/**
 * Bloqueia a linha do usuário dentro da transação para serializar saques concorrentes.
 */
export async function lockUserBalance(userId, client) {
  await client.query('SELECT id FROM ledger_accounts WHERE user_id = $1 FOR UPDATE', [userId]);
  const account = await ensureUserAccount(userId, client);
  await client.query('SELECT id FROM ledger_accounts WHERE id = $1 FOR UPDATE', [account.id]);
}

export async function getFinancialSummary(userId) {
  const [available, payments, withdrawals, counts, ledgerRows] = await Promise.all([
    getUserAvailableCents(userId),
    query(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_cents END), 0) AS total_received,
         COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_cents END), 0) AS pending_amount_pending,
         COALESCE(SUM(CASE WHEN status = 'pending' AND (expires_at IS NULL OR expires_at > now()) THEN amount_cents END), 0) AS pending,
         COUNT(*) AS payment_count
       FROM payments WHERE user_id = $1`,
      [userId],
    ),
    query(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'completed' THEN amount_cents END), 0) AS total_withdrawn,
         COALESCE(SUM(CASE WHEN status = 'processing' THEN amount_cents END), 0) AS pending_withdrawals,
         COUNT(*) AS withdrawal_count
       FROM withdrawals WHERE user_id = $1`,
      [userId],
    ),
    query('SELECT COUNT(*) AS total FROM transactions WHERE user_id = $1', [userId]),
    query(
      `SELECT EXTRACT(EPOCH FROM (created_at - date_trunc('day', now() AT TIME ZONE 'UTC'))) AS secs, amount_cents, direction
         FROM (
           SELECT t.created_at, t.amount_cents, t.direction
             FROM transactions t
            WHERE t.user_id = $1
            ORDER BY t.created_at DESC
            LIMIT 500
         ) recent`,
      [userId],
    ),
  ]);

  const p = payments.rows[0];
  const w = withdrawals.rows[0];
  return {
    available_cents: available,
    pending_cents: Number(p.pending),
    total_received_cents: Number(p.total_received),
    total_withdrawn_cents: Number(w.total_withdrawn),
    pending_withdrawals_cents: Number(w.pending_withdrawals),
    transactions_count: Number(counts.rows[0].total),
    payments_count: Number(p.payment_count),
    withdrawals_count: Number(w.withdrawal_count),
  };
}

export async function getDailyVolume(userId, days = 14) {
  const res = await query(
    `SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
            COALESCE(SUM(CASE WHEN direction = 'in' THEN amount_cents ELSE 0 END), 0) AS inflow_cents,
            COALESCE(SUM(CASE WHEN direction = 'out' THEN amount_cents ELSE 0 END), 0) AS outflow_cents
       FROM transactions
      WHERE user_id = $1 AND created_at >= (now() - ($2 || ' days')::interval)
      GROUP BY 1
      ORDER BY 1 ASC`,
    [userId, String(days)],
  );

  const map = new Map(res.rows.map((r) => [r.day, r]));
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const row = map.get(d);
    out.push({
      day: d,
      inflow_cents: Number(row?.inflow_cents ?? 0),
      outflow_cents: Number(row?.outflow_cents ?? 0),
    });
  }
  return out;
}

export function withLedgerTransaction(fn) {
  return withTransaction(fn);
}
