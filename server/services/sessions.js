import { query } from '../db/index.js';
import { randomId, sha256Hex, signJwt, timingSafeEqualStr, verifyJwt } from '../lib/crypto.js';

function expiresAt(seconds) {
  return new Date(Date.now() + seconds * 1000);
}

/** Sessão de usuário comum: JWT com sid + registro revogável no banco. */
export async function createUserSession(user, { ip = null, userAgent = null, expiresInSeconds } = {}) {
  const ttl = Number(expiresInSeconds || 0) > 0 ? Number(expiresInSeconds) : 60 * 60 * 24; // sobrescrito por config abaixo
  const seconds = ttl === 60 * 60 * 24 ? undefined : ttl;
  const finalSeconds = seconds || 12 * 3600;
  const sid = randomId();
  const exp = expiresAt(finalSeconds);
  const token = signJwt(
    { sub: user.id, email: user.email, role: user.role, scope: 'user', sid },
    { expiresInSeconds: finalSeconds },
  );
  await query(
    `INSERT INTO user_sessions (id, user_id, token_hash, ip, user_agent, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())`,
    [sid, user.id, sha256Hex(token), ip, userAgent ? String(userAgent).slice(0, 300) : null, exp.toISOString()],
  );
  return { token, session_id: sid, expires_at: exp.toISOString() };
}

export async function verifyUserSessionToken(token) {
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload || payload.scope !== 'user' || !payload.sid) return null;
  const res = await query('SELECT * FROM user_sessions WHERE id = $1', [payload.sid]);
  const session = res.rows[0];
  if (!session || session.revoked_at) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) return null;
  if (session.user_id !== payload.sub) return null;
  if (!timingSafeEqualStr(session.token_hash, sha256Hex(token))) return null;
  await query('UPDATE user_sessions SET last_seen_at = now() WHERE id = $1', [session.id]).catch(() => {});
  return { session, payload };
}

export const revokeUserSession = revokeUserSessionByToken;

export async function revokeUserSessionByToken(token) {
  if (!token) return;
  const payload = verifyJwt(token);
  if (!payload?.sid) return;
  await query('UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [payload.sid]);
}

export async function revokeAllUserSessions(userId) {
  const res = await query(
    'UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id',
    [userId],
  );
  return res.rows.length;
}

// ===== Sessões administrativas (tabela separada, cookie separado) =====

export async function createAdminSession({ email, ip = null, userAgent = null, expiresInSeconds }) {
  const seconds = Number(expiresInSeconds || 0) > 0 ? Number(expiresInSeconds) : 2 * 3600;
  const sid = randomId();
  const exp = expiresAt(seconds);
  const token = signJwt({ scope: 'superadmin', sub: 'superadmin', sid, email }, { expiresInSeconds: seconds });
  await query(
    `INSERT INTO admin_sessions (id, email, token_hash, ip, user_agent, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())`,
    [sid, email, sha256Hex(token), ip, userAgent ? String(userAgent).slice(0, 300) : null, exp.toISOString()],
  );
  return { token, session_id: sid, expires_at: exp.toISOString(), authenticated_at: new Date().toISOString() };
}

export async function verifyAdminSessionToken(token) {
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload || payload.scope !== 'superadmin' || !payload.sid) return null;
  const res = await query('SELECT * FROM admin_sessions WHERE id = $1', [payload.sid]);
  const session = res.rows[0];
  if (!session || session.revoked_at) return null;
  if (new Date(session.expires_at).getTime() <= Date.now()) return null;
  if (!timingSafeEqualStr(session.token_hash, sha256Hex(token))) return null;
  await query('UPDATE admin_sessions SET last_seen_at = now() WHERE id = $1', [session.id]).catch(() => {});
  return session;
}

export async function markAdminReauth(sessionId) {
  await query('UPDATE admin_sessions SET reauth_at = now() WHERE id = $1', [sessionId]);
}

export async function revokeAdminSession(sessionId) {
  await query('UPDATE admin_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
}

export async function revokeAdminSessionByToken(token) {
  if (!token) return;
  const payload = verifyJwt(token);
  if (!payload?.sid || payload.scope !== 'superadmin') return;
  await revokeAdminSession(payload.sid);
}

/** Desafio 2FA: JWT de curta duração vinculado ao registro admin_challenges. */
export async function createAdminChallenge({ challengeId, ip = null, userAgent = null, expiresInSeconds }) {
  const seconds = Number(expiresInSeconds || 0) > 0 ? Number(expiresInSeconds) : 300;
  return signJwt(
    { scope: 'admin_challenge', sub: 'superadmin', cid: challengeId, ip, ua: userAgent ? String(userAgent).slice(0, 120) : null },
    { expiresInSeconds: seconds },
  );
}

export async function verifyAdminChallenge(token) {
  if (!token) return null;
  const payload = verifyJwt(token);
  if (!payload || payload.scope !== 'admin_challenge' || !payload.cid) return null;
  const res = await query('SELECT * FROM admin_challenges WHERE id = $1', [payload.cid]);
  return res.rows[0] || null;
}

export async function revokeAllAdminSessions({ exceptId = null } = {}) {
  if (exceptId) {
    const res = await query(
      'UPDATE admin_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND id <> $1 RETURNING id',
      [exceptId],
    );
    return res.rows.length;
  }
  const res = await query('UPDATE admin_sessions SET revoked_at = now() WHERE revoked_at IS NULL RETURNING id');
  return res.rows.length;
}
