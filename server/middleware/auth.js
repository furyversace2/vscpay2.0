import crypto from 'node:crypto';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { decrypt, hmacHex, timingSafeEqualStr, verifyJwt } from '../lib/crypto.js';
import { forbidden, HttpError, unauthorized } from '../lib/http.js';
import { verifyAdminSessionToken, verifyUserSessionToken } from '../services/sessions.js';

function bearer(req) {
  const h = req.headers.authorization || '';
  if (h.toLowerCase().startsWith('bearer ')) return h.slice(7).trim();
  return null;
}

/** Valida JWT emitido pelo Supabase Auth (HS256) quando SUPABASE_JWT_SECRET está configurado. */
function verifySupabaseJwt(token) {
  if (!config.supabaseJwtSecret || !config.supabaseUrl) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, bodyB64, sigB64] = parts;
  const expected = crypto
    .createHmac('sha256', config.supabaseJwtSecret)
    .update(`${headerB64}.${bodyB64}`)
    .digest('base64url');
  if (!timingSafeEqualStr(sigB64, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function assertAccountActive(user) {
  if (user?.blocked_at) {
    throw forbidden('account_blocked', user.blocked_reason ? `Conta bloqueada: ${user.blocked_reason}` : 'Sua conta foi bloqueada pelo administrador.');
  }
  return user;
}

/**
 * Resolve o usuário comum a partir do token de sessão.
 * - Tokens administrativos (scope superadmin / admin_challenge) NUNCA autenticam usuário comum.
 * - Sessões de usuário são validadas no servidor (revogação, expiração, hash do token).
 */
export async function userFromSessionToken(token) {
  if (!token) return null;
  const local = verifyJwt(token);
  if (local) {
    if (local.scope && local.scope !== 'user') return null;
    const verified = await verifyUserSessionToken(token);
    if (!verified) return null;
    const res = await query('SELECT * FROM users WHERE id = $1', [verified.payload.sub]);
    const user = res.rows[0] || null;
    return user ? assertAccountActive(user) : null;
  }
  const supa = verifySupabaseJwt(token);
  if (supa?.sub) {
    const existing = await query(
      'SELECT * FROM users WHERE external_auth_id = $1 OR email = $2',
      [supa.sub, supa.email || '__none__'],
    );
    if (existing.rows.length > 0) {
      const user = existing.rows[0];
      assertAccountActive(user);
      if (!user.external_auth_id) {
        await query('UPDATE users SET external_auth_id = $2 WHERE id = $1', [user.id, supa.sub]);
      }
      return user;
    }
    // Provisiona apenas se o cadastro estiver aberto.
    if (config.allowRegistration) {
      const count = await query('SELECT COUNT(*)::int AS total FROM users');
      const id = crypto.randomUUID();
      const role = Number(count.rows[0].total) === 0 ? 'owner' : 'member';
      const inserted = await query(
        `INSERT INTO users (id, email, password_hash, name, role, external_auth_id, email_verified_at)
         VALUES ($1, $2, 'supabase-auth', $3, $4, $5, now()) RETURNING *`,
        [id, supa.email || `${supa.sub}@supabase.local`, supa.user_metadata?.name || null, role, supa.sub],
      );
      return inserted.rows[0];
    }
  }
  return null;
}

/** Sessão do painel do usuário (cookie httpOnly ou Bearer). */
export async function requireUser(req, _res, next) {
  try {
    const token = req.cookies?.vsc_session || bearer(req);
    const user = await userFromSessionToken(token);
    if (!user) throw unauthorized('unauthenticated', 'Faça login para acessar o painel.');
    req.user = user;
    req.sessionToken = token;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Autorização do Super Administrador. Verifica no servidor em todas as rotas /api/admin.
 * Cookie próprio (vsc_admin_session) ou Bearer com scope superadmin.
 * Usuário comum autenticado recebe 403 explícito; sem sessão administrativa, 401.
 */
export async function requireSuperAdmin(req, _res, next) {
  try {
    const cookieToken = req.cookies?.vsc_admin_session || null;
    const bearerToken = bearer(req);

    let session = await verifyAdminSessionToken(cookieToken);
    let source = session ? 'cookie' : null;

    if (!session && bearerToken) {
      const payload = verifyJwt(bearerToken);
      if (payload?.scope === 'superadmin') {
        session = await verifyAdminSessionToken(bearerToken);
        if (session) source = 'bearer';
      } else {
        const user = await userFromSessionToken(bearerToken).catch(() => null);
        if (user) {
          throw forbidden('admin_only', 'Área restrita ao Super Administrador.');
        }
      }
    }

    if (!session) throw unauthorized('admin_auth_required', 'Autenticação administrativa necessária.');
    req.admin = { ...session, source };
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Autenticação de API machine-to-machine: API key + API secret.
 * - Authorization: Bearer <key_id>:<api_secret>  OU  X-API-Key / X-API-Secret
 * - Quando a chave exige assinatura, valida X-VSC-Signature:
 *     t=<unix_seconds>,v1=<hmac_sha256(secret, `${t}.${method}.${path}.${rawBody}`)>
 */
export async function requireApiKey(req, _res, next) {
  try {
    let keyId = req.headers['x-api-key'] || null;
    let secret = req.headers['x-api-secret'] || null;

    const bearerToken = bearer(req);
    if (bearerToken && bearerToken.includes(':')) {
      const idx = bearerToken.indexOf(':');
      keyId = bearerToken.slice(0, idx);
      secret = bearerToken.slice(idx + 1);
    } else if (bearerToken && !keyId) {
      keyId = bearerToken;
    }

    if (!keyId) {
      throw unauthorized('missing_api_key', 'Informe a API Key (X-API-Key ou Authorization: Bearer).');
    }

    const res = await query('SELECT * FROM api_keys WHERE key_id = $1', [String(keyId).trim()]);
    const key = res.rows[0];
    if (!key || key.revoked_at) throw unauthorized('invalid_api_key', 'API Key inválida ou revogada.');

    const apiSecret = key.secret_encrypted ? decrypt(key.secret_encrypted) : null;

    if (key.require_signature) {
      const sigHeader = req.headers['x-vsc-signature'];
      if (!sigHeader) {
        throw unauthorized(
          'signature_required',
          'Esta API Key exige assinatura X-VSC-Signature em todas as requisições.',
        );
      }
      if (secret && !timingSafeEqualStr(secret, apiSecret)) {
        throw unauthorized('invalid_api_secret', 'API Secret inválido.');
      }
      const parts = Object.fromEntries(
        String(sigHeader)
          .split(',')
          .map((p) => p.trim().split('='))
          .filter((p) => p.length === 2),
      );
      const timestamp = Number(parts.t || 0);
      const provided = parts.v1 || '';
      if (!timestamp || !provided) {
        throw unauthorized('invalid_signature', 'Formato de X-VSC-Signature inválido.');
      }
      if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
        throw unauthorized('signature_timestamp_expired', 'Timestamp da assinatura expirado.');
      }
      const path = req.originalUrl.split('?')[0];
      const rawBody = req.rawBody ?? '';
      const expected = hmacHex(apiSecret, `${timestamp}.${req.method.toUpperCase()}.${path}.${rawBody}`);
      if (!timingSafeEqualStr(provided, expected)) {
        throw unauthorized('invalid_signature', 'Assinatura não confere com a API Secret.');
      }
    } else if (apiSecret) {
      if (!secret) {
        throw unauthorized('missing_api_secret', 'Informe a API Secret (X-API-Secret ou Bearer <key>:<secret>).');
      }
      if (!timingSafeEqualStr(secret, apiSecret)) {
        throw unauthorized('invalid_api_secret', 'API Secret inválido.');
      }
    }

    await query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [key.id]).catch(() => {});
    const userRes = await query('SELECT * FROM users WHERE id = $1', [key.user_id]);
    if (!userRes.rows[0]) throw new HttpError(401, 'api_key_orphan', 'Usuário da API Key não existe.');
    assertAccountActive(userRes.rows[0]);

    req.user = userRes.rows[0];
    req.apiKey = key;
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireOwner(req, _res, next) {
  try {
    if (!req.user) throw unauthorized();
    if (req.user.role !== 'owner') throw forbidden('owner_only', 'Ação restrita ao proprietário da conta.');
    next();
  } catch (err) {
    next(err);
  }
}
