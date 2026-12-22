import { query } from '../db/index.js';
import { sha256Hex } from './crypto.js';
import { conflict } from './http.js';

/**
 * Executa um handler com idempotência persistida (header Idempotency-Key).
 * Replay com mesmo payload retorna a resposta original; payload diferente gera 409.
 */
export async function runIdempotent({ userId, scope, key, requestPayload, handler }) {
  if (!key) return handler();
  const normalizedKey = String(key).trim();
  if (normalizedKey.length < 8 || normalizedKey.length > 200) return handler();

  const hash = sha256Hex(JSON.stringify(requestPayload ?? {}));

  const claimed = await query(
    `INSERT INTO idempotency_keys (user_id, scope, key, request_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, scope, key) DO NOTHING
     RETURNING key`,
    [userId, scope, normalizedKey, hash],
  );

  if (claimed.rows.length === 0) {
    const existing = await query(
      'SELECT * FROM idempotency_keys WHERE user_id = $1 AND scope = $2 AND key = $3',
      [userId, scope, normalizedKey],
    );
    const row = existing.rows[0];
    if (!row) throw conflict('idempotency_conflict', 'Conflito ao processar Idempotency-Key.');
    if (row.request_hash !== hash) {
      throw conflict(
        'idempotency_key_reuse',
        'Idempotency-Key já utilizada com um corpo de requisição diferente.',
      );
    }
    if (row.status_code) {
      return {
        status: row.status_code,
        body: JSON.parse(row.response_body),
        replayed: true,
      };
    }
    throw conflict(
      'idempotency_in_progress',
      'Já existe uma requisição em processamento com esta Idempotency-Key. Tente novamente em instantes.',
    );
  }

  try {
    const result = await handler();
    await query(
      `UPDATE idempotency_keys
          SET status_code = $4, response_body = $5
        WHERE user_id = $1 AND scope = $2 AND key = $3`,
      [userId, scope, normalizedKey, result.status, JSON.stringify(result.body)],
    );
    return { ...result, replayed: false };
  } catch (err) {
    await query('DELETE FROM idempotency_keys WHERE user_id = $1 AND scope = $2 AND key = $3', [
      userId,
      scope,
      normalizedKey,
    ]).catch(() => {});
    throw err;
  }
}
