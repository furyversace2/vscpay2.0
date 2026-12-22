import { query } from '../db/index.js';

/**
 * Rate limit / proteção contra força bruta persistido no banco.
 * Cada chave controla uma janela (windowSeconds) e um bloqueio temporário (lockSeconds).
 */
export async function checkThrottle(key) {
  const res = await query('SELECT * FROM auth_throttle WHERE key = $1', [key]);
  const row = res.rows[0];
  if (!row || !row.locked_until) return { locked: false, retry_after_seconds: 0, retryAfterSeconds: 0 };
  const until = new Date(row.locked_until).getTime();
  if (until > Date.now()) {
    const retry = Math.ceil((until - Date.now()) / 1000);
    return { locked: true, retry_after_seconds: retry, retryAfterSeconds: retry };
  }
  return { locked: false, retry_after_seconds: 0, retryAfterSeconds: 0 };
}

// Aceita configuração por objeto ou posicional: registerFailure(key, max, windowSeconds, lockSeconds).
export async function registerFailure(key, options = {}) {
  const opts = typeof options === 'object' && options !== null ? options : null;
  const max = Number(opts?.max) || (typeof options === 'number' && options > 0 ? options : 5);
  const windowSeconds = Number(opts?.windowSeconds ?? arguments[2]) || 900;
  const lockSeconds = Number(opts?.lockSeconds ?? arguments[3]) || 900;
  const now = Date.now();
  const res = await query('SELECT * FROM auth_throttle WHERE key = $1', [key]);
  const row = res.rows[0];
  const windowMs = windowSeconds * 1000;
  let count = 1;

  if (row) {
    const lockUntil = row.locked_until ? new Date(row.locked_until).getTime() : 0;
    if (lockUntil > now) {
      return { locked: true, retry_after_seconds: Math.ceil((lockUntil - now) / 1000), count: row.count };
    }
    const ws = new Date(row.window_start).getTime();
    if (now - ws < windowMs) count = Number(row.count) + 1;
    await query(
      'UPDATE auth_throttle SET count = $2, window_start = $3, locked_until = NULL, updated_at = now() WHERE key = $1',
      [key, count, new Date(count === 1 ? now : ws).toISOString()],
    );
  } else {
    await query('INSERT INTO auth_throttle (key, count, window_start) VALUES ($1, 1, now()) ON CONFLICT (key) DO NOTHING', [key]);
  }

  if (count >= max) {
    const lockUntil = new Date(now + lockSeconds * 1000).toISOString();
    await query('UPDATE auth_throttle SET locked_until = $2, updated_at = now() WHERE key = $1', [key, lockUntil]);
    return { locked: true, retry_after_seconds: lockSeconds, count };
  }
  return { locked: false, retry_after_seconds: 0, count, remaining: max - count };
}

export async function resetThrottle(key) {
  await query('DELETE FROM auth_throttle WHERE key = $1', [key]);
}
