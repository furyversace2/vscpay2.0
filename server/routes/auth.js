import { Router } from 'express';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { hashPassword, randomId, signJwt, verifyPassword, timingSafeEqualStr } from '../lib/crypto.js';
import { asyncRoute, badRequest, forbidden, unauthorized } from '../lib/http.js';
import { requireUser } from '../middleware/auth.js';
import { ensureUserAccount } from '../services/ledger.js';
import { logAudit } from '../services/audit.js';

export const authRouter = Router();

// Proteção simples contra força bruta no login (memória do processo).
const loginAttempts = new Map();
function checkLoginRate(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, first: now };
  if (now - entry.first > 10 * 60 * 1000) {
    entry.count = 0;
    entry.first = now;
  }
  entry.count += 1;
  loginAttempts.set(ip, entry);
  return entry.count <= 20;
}

function setSessionCookie(res, token) {
  res.cookie('vsc_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    path: '/',
    maxAge: 12 * 60 * 60 * 1000,
  });
}

export function serializeUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, created_at: u.created_at };
}

authRouter.get(
  '/status',
  asyncRoute(async (_req, res) => {
    const users = await query('SELECT COUNT(*)::int AS total FROM users');
    const total = Number(users.rows[0]?.total ?? 0);
    res.json({
      has_users: total > 0,
      registration_open: total === 0 || config.allowRegistration,
      needs_bootstrap: total === 0,
      supabase_auth: Boolean(config.supabaseUrl && config.supabaseJwtSecret),
    });
  }),
);

authRouter.post(
  '/register',
  asyncRoute(async (req, res) => {
    const { email, password, name, registration_token: registrationToken } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email))) {
      throw badRequest('invalid_email', 'E-mail inválido.');
    }
    if (!password || String(password).length < 8) {
      throw badRequest('weak_password', 'A senha deve ter ao menos 8 caracteres.');
    }

    const users = await query('SELECT COUNT(*)::int AS total FROM users');
    const total = Number(users.rows[0]?.total ?? 0);
    const isFirst = total === 0;

    if (!isFirst) {
      if (!config.allowRegistration) {
        throw forbidden(
          'registration_closed',
          'A VSCPAY é privada: novos usuários só podem ser criados com registro habilitado e token de registro.',
        );
      }
      if (config.registrationToken && !timingSafeEqualStr(registrationToken, config.registrationToken)) {
        throw forbidden('invalid_registration_token', 'Token de registro inválido.');
      }
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
    if (existing.rows.length > 0) throw badRequest('email_in_use', 'Este e-mail já está cadastrado.');

    const id = randomId();
    const passwordHash = await hashPassword(password);
    const role = isFirst ? 'owner' : 'member';
    const inserted = await query(
      `INSERT INTO users (id, email, password_hash, name, role)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, normalizedEmail, passwordHash, name || null, role],
    );
    await ensureUserAccount(id);
    await logAudit({
      userId: id,
      actor: 'user',
      action: isFirst ? 'auth.owner_created' : 'auth.user_created',
      entity: 'user',
      entityId: id,
      ip: req.ip,
    });

    const token = signJwt({ sub: id, email: normalizedEmail, role });
    setSessionCookie(res, token);
    res.status(201).json({ token, user: serializeUser(inserted.rows[0]) });
  }),
);

authRouter.post(
  '/login',
  asyncRoute(async (req, res) => {
    const ip = req.ip || 'unknown';
    if (!checkLoginRate(ip)) throw unauthorized('too_many_attempts', 'Muitas tentativas de login. Aguarde alguns minutos.');
    const { email, password } = req.body || {};
    if (!email || !password) throw badRequest('missing_credentials', 'Informe e-mail e senha.');

    const normalizedEmail = String(email).trim().toLowerCase();
    const result = await query('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
    const user = result.rows[0];
    const ok = user ? await verifyPassword(password, user.password_hash) : false;
    if (!ok) {
      await logAudit({ actor: 'anonymous', action: 'auth.login_failed', entity: 'user', ip });
      throw unauthorized('invalid_credentials', 'E-mail ou senha inválidos.');
    }

    await ensureUserAccount(user.id);
    const token = signJwt({ sub: user.id, email: user.email, role: user.role });
    setSessionCookie(res, token);
    await logAudit({ userId: user.id, actor: 'user', action: 'auth.login', entity: 'user', entityId: user.id, ip });
    res.json({ token, user: serializeUser(user) });
  }),
);

authRouter.post('/logout', (req, res) => {
  res.clearCookie('vsc_session', { path: '/' });
  res.json({ ok: true });
});

authRouter.get(
  '/me',
  requireUser,
  asyncRoute(async (req, res) => {
    res.json({ user: serializeUser(req.user) });
  }),
);
