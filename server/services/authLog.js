import { query } from '../db/index.js';
import { randomId } from '../lib/crypto.js';

export async function logAuth({
  scope = 'user',
  email = null,
  userId = null,
  action,
  success = false,
  ip = null,
  userAgent = null,
  detail = null,
}) {
  try {
    await query(
      `INSERT INTO auth_logs (id, scope, email, user_id, action, success, ip, user_agent, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomId(), scope, email, userId, action, Boolean(success), ip, userAgent ? String(userAgent).slice(0, 300) : null, detail],
    );
  } catch (err) {
    console.error('[vscpay:auth-log]', err?.message || err);
  }
}

export async function listAuthLogs({ limit = 200, scope = null } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 500);
  if (scope) {
    const res = await query('SELECT * FROM auth_logs WHERE scope = $1 ORDER BY created_at DESC LIMIT $2', [scope, lim]);
    return res.rows;
  }
  const res = await query('SELECT * FROM auth_logs ORDER BY created_at DESC LIMIT $1', [lim]);
  return res.rows;
}
