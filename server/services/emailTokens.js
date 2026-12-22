import { query } from '../db/index.js';
import { randomId, randomToken, sha256Hex } from '../lib/crypto.js';

export async function createEmailToken({ userId, email, purpose, ttlSeconds }) {
  const token = randomToken(32);
  const exp = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  await query(
    `INSERT INTO email_tokens (id, user_id, email, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [randomId(), userId, email, purpose, sha256Hex(token), exp],
  );
  return { token, expires_at: exp };
}

/** Busca um token válido (não usado, não expirado) e marca como usado atomicamente. */
export async function consumeEmailToken(token, purpose) {
  if (!token) return null;
  const hash = sha256Hex(token);
  const res = await query(
    `SELECT * FROM email_tokens WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC LIMIT 1`,
    [hash, purpose],
  );
  const row = res.rows[0];
  if (!row) return null;
  const upd = await query(
    'UPDATE email_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id',
    [row.id],
  );
  if (upd.rows.length === 0) return null;
  return row;
}

export async function invalidateEmailTokens(userId, purpose) {
  await query('UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL', [
    userId,
    purpose,
  ]);
}
