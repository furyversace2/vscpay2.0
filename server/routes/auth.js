import { Router } from 'express';
import { adminPasswordConfigured, config } from '../config.js';
import { query } from '../db/index.js';
import { hashPassword, randomId, timingSafeEqualStr, verifyPassword } from '../lib/crypto.js';
import { asyncRoute, badRequest, forbidden, HttpError, unauthorized } from '../lib/http.js';
import { requireUser } from '../middleware/auth.js';
import { ensureUserAccount } from '../services/ledger.js';
import { logAudit } from '../services/audit.js';
import { logAuth } from '../services/authLog.js';
import { checkThrottle, registerFailure } from '../services/throttle.js';
import { consumeEmailToken, createEmailToken } from '../services/emailTokens.js';
import { emailProviderStatus, sendEmail } from '../services/email.js';
import { publicBaseUrl } from '../services/settings.js';
import {
  createUserSession,
  revokeAllUserSessions,
  revokeUserSession,
} from '../services/sessions.js';
import { registrationOpen } from '../services/platformSettings.js';
import { serializePermissions } from '../services/permissions.js';
import {
  supaRecover,
  supaSignIn,
  supaSignUp,
  supaUpdatePassword,
} from '../services/supabase.js';

export const authRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

function rateLimited(retryAfterSeconds, message = 'Muitas tentativas. Aguarde antes de tentar novamente.') {
  return new HttpError(429, 'too_many_attempts', message, { retry_after_seconds: retryAfterSeconds });
}

function clientIp(req) {
  return (req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').trim() || 'unknown';
}

export function serializeUser(user) {
  const permissions = serializePermissions(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    permissions,
    email_verified: Boolean(user.email_verified_at),
    provider: user.external_auth_id ? 'supabase' : 'local',
    created_at: user.created_at || null,
    last_login_at: user.last_login_at || null,
  };
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function validatePassword(password, confirm) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw badRequest('weak_password', `A senha deve ter pelo menos ${MIN_PASSWORD} caracteres.`);
  }
  if (password.length > 200) throw badRequest('invalid_password', 'Senha muito longa.');
  if (confirm !== undefined && confirm !== password) {
    throw badRequest('password_mismatch', 'As senhas não coincidem.');
  }
}

function setSessionCookie(res, token, maxAgeMs) {
  res.cookie('vsc_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: Boolean(config.isProduction),
    path: '/',
    maxAge: maxAgeMs,
  });
}

async function startUserSession(req, res, user) {
  const token = await createUserSession(user, {
    ip: clientIp(req),
    userAgent: req.headers['user-agent'] || null,
  });
  await query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]).catch(() => {});
  setSessionCookie(res, token, config.userSessionHours * 3600 * 1000);
  return token;
}

async function sendVerificationEmail(req, user) {
  const { token } = await createEmailToken({
    userId: user.id,
    email: user.email,
    purpose: 'verify_email',
    ttlSeconds: 24 * 3600,
  });
  const link = `${publicBaseUrl(req)}/?verify_token=${encodeURIComponent(token)}`;
  await sendEmail({
    to: user.email,
    subject: 'VSCPAY — confirme seu e-mail',
    text: `Olá${user.name ? ` ${user.name}` : ''},\n\nConfirme seu e-mail para ativar sua conta VSCPAY:\n${link}\n\nO link expira em 24 horas.`,
    html: `<p>Olá${user.name ? ` ${user.name}` : ''},</p><p>Confirme seu e-mail para ativar sua conta VSCPAY:</p><p><a href="${link}">Confirmar e-mail</a></p><p>O link expira em 24 horas.</p>`,
  });
}

function supabaseErrorToHttp(r) {
  const code = String(r.data?.error_code || r.data?.code || r.data?.error || '').toLowerCase();
  const msg = String(r.data?.msg || r.data?.message || r.data?.error_description || '').toLowerCase();
  const joined = `${code} ${msg}`;
  if (joined.includes('already') && (joined.includes('registered') || joined.includes('exists'))) {
    return badRequest('email_in_use', 'Este e-mail já está cadastrado.');
  }
  if (joined.includes('email_not_confirmed') || joined.includes('not confirmed')) {
    return new HttpError(403, 'email_not_verified', 'Confirme seu e-mail antes de entrar.');
  }
  if (joined.includes('invalid') || joined.includes('credentials') || joined.includes('grant')) {
    return unauthorized('invalid_credentials', 'E-mail ou senha incorretos.');
  }
  if (joined.includes('rate') || joined.includes('too many')) {
    return rateLimited(60, 'Muitas solicitações ao Supabase Auth. Aguarde um momento.');
  }
  return new HttpError(502, 'supabase_error', 'O Supabase Auth rejeitou a solicitação. Tente novamente.');
}

// ---------------------------------------------------------------------------
// Estado público da autenticação (sem segredos)
// ---------------------------------------------------------------------------
authRouter.get(
  '/status',
  asyncRoute(async (_req, res) => {
    const count = await query('SELECT COUNT(*)::int AS total FROM users');
    const email = emailProviderStatus();
    res.json({
      has_users: Number(count.rows[0].total) > 0,
      registration_open: Number(count.rows[0].total) === 0 || (await registrationOpen()),
      needs_bootstrap: Number(count.rows[0].total) === 0,
      supabase_auth: Boolean(config.supabaseUrl && config.supabaseAnonKey),
      email_configured: email.configured,
      admin_configured: adminPasswordConfigured(),
    });
  }),
);

// ---------------------------------------------------------------------------
// Criar conta
// ---------------------------------------------------------------------------
authRouter.post(
  '/register',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const ipLimit = await checkThrottle(`register:${ip}`, { max: 20, windowSeconds: 600, lockSeconds: 600 });
    if (ipLimit.locked) throw rateLimited(ipLimit.retryAfterSeconds);

    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const name = String(body.name || '').trim().slice(0, 120) || null;

    if (!EMAIL_RE.test(email) || email.length > 254) {
      throw badRequest('invalid_email', 'Informe um e-mail válido.');
    }
    validatePassword(body.password, body.confirm_password);

    const countRes = await query('SELECT COUNT(*)::int AS total FROM users');
    const total = Number(countRes.rows[0].total);
    const existing = await query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      await registerFailure(`register:${ip}`, 20, 600, 600);
      await logAuth({ scope: 'user', email, action: 'register', success: false, ip, userAgent: ua, detail: 'email_in_use' });
      throw badRequest('email_in_use', 'Este e-mail já está cadastrado.');
    }

    if (total > 0) {
      const open = await registrationOpen();
      const token = String(body.registration_token || '');
      const tokenOk = Boolean(config.registrationToken) && timingSafeEqualStr(token, config.registrationToken);
      if (!open && !tokenOk) {
        await logAuth({ scope: 'user', email, action: 'register', success: false, ip, userAgent: ua, detail: 'registration_closed' });
        throw forbidden('registration_closed', 'O cadastro está fechado. Peça um convite ao administrador ou use o token de cadastro.');
      }
    }

    const emailInfo = emailProviderStatus();
    const role = total === 0 ? 'owner' : 'member';
    const wantsSession = Boolean(body.issue_token ?? true);

    // ---- Supabase Auth
    if (config.supabaseUrl && config.supabaseAnonKey) {
      const r = await supaSignUp({ email, password: body.password, name });
      if (!r.ok) throw supabaseErrorToHttp(r);
      const supaUser = r.data?.user || r.data?.session?.user || null;
      const accessToken = r.data?.access_token || r.data?.session?.access_token || null;
      if (Array.isArray(supaUser?.identities) && supaUser.identities.length === 0) {
        await registerFailure(`register:${ip}`, 20, 600, 600);
        await logAuth({ scope: 'user', email, action: 'register', success: false, ip, userAgent: ua, detail: 'email_in_use' });
        throw badRequest('email_in_use', 'Este e-mail já está cadastrado.');
      }

      const id = randomId();
      const confirmed = Boolean(
        supaUser?.email_confirmed_at || supaUser?.confirmed_at || accessToken || !emailInfo.configured && !config.supabaseEmailConfirm,
      );
      const inserted = await query(
        `INSERT INTO users (id, email, password_hash, name, role, external_auth_id, email_verified_at, permissions)
         VALUES ($1, $2, 'supabase-auth', $3, $4, $5, $6, $7) RETURNING *`,
        [
          id,
          email,
          name,
          role,
          supaUser?.id || null,
          confirmed ? new Date().toISOString() : null,
          JSON.stringify(serializePermissions({})),
        ],
      );
      const user = inserted.rows[0];
      await ensureUserAccount(user.id);
      await logAudit({ userId: user.id, actor: 'user', action: 'auth.register', entity: 'user', entityId: user.id, ip, meta: { provider: 'supabase' } });
      await logAuth({ scope: 'user', email, userId: user.id, action: 'register', success: true, ip, userAgent: ua, detail: 'supabase' });

      if (accessToken && confirmed) {
        const token = await startUserSession(req, res, user);
        return res.status(201).json({ token, user: serializeUser(user), provider: 'supabase' });
      }
      return res.status(201).json({
        requires_verification: true,
        provider: 'supabase',
        message: 'Conta criada. Confirme o e-mail enviado pelo Supabase para entrar.',
        user: serializeUser(user),
      });
    }

    // ---- Cadastro local
    const passwordHash = await hashPassword(body.password);
    const requiresVerification = Boolean(emailInfo.configured);
    const inserted = await query(
      `INSERT INTO users (id, email, password_hash, name, role, email_verified_at, permissions)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        randomId(),
        email,
        passwordHash,
        name,
        role,
        requiresVerification ? null : new Date().toISOString(),
        JSON.stringify(serializePermissions({})),
      ],
    );
    const user = inserted.rows[0];
    await ensureUserAccount(user.id);
    await logAudit({ userId: user.id, actor: 'user', action: 'auth.register', entity: 'user', entityId: user.id, ip, meta: { provider: 'local' } });
    await logAuth({ scope: 'user', email, userId: user.id, action: 'register', success: true, ip, userAgent: ua, detail: 'local' });

    if (requiresVerification) {
      await sendVerificationEmail(req, user);
      return res.status(201).json({
        requires_verification: true,
        provider: 'local',
        message: 'Conta criada. Enviamos um link de confirmação para o seu e-mail.',
        user: serializeUser(user),
      });
    }

    const token = wantsSession ? await startUserSession(req, res, user) : null;
    return res.status(201).json({ token, user: serializeUser(user), provider: 'local' });
  }),
);

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------
authRouter.post(
  '/login',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email || !password) throw badRequest('invalid_credentials', 'Informe e-mail e senha.');

    const ipLimit = await checkThrottle(`login:ip:${ip}`, { max: 25, windowSeconds: 600, lockSeconds: 600 });
    if (ipLimit.locked) throw rateLimited(ipLimit.retryAfterSeconds);
    const emailLimit = await checkThrottle(`login:email:${email}`, { max: 8, windowSeconds: 900, lockSeconds: 900 });
    if (emailLimit.locked) {
      await logAuth({ scope: 'user', email, action: 'login', success: false, ip, userAgent: ua, detail: 'locked_out' });
      throw rateLimited(emailLimit.retryAfterSeconds, 'Muitas tentativas incorretas. Aguarde alguns minutos para tentar novamente.');
    }

    const existing = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0] || null;

    // ---- Login via Supabase Auth
    if (config.supabaseUrl && config.supabaseAnonKey) {
      const r = await supaSignIn({ email, password });
      if (!r.ok) {
        await registerFailure(`login:ip:${ip}`, 25, 600, 600);
        await registerFailure(`login:email:${email}`, 8, 900, 900);
        await logAuth({ scope: 'user', email, action: 'login', success: false, ip, userAgent: ua, detail: 'supabase_invalid' });
        throw supabaseErrorToHttp(r);
      }
      const supaData = r.data?.user || r.data;
      const supaId = supaData?.id || null;

      let user = existing;
      if (user?.blocked_at) {
        await logAuth({ scope: 'user', email, userId: user.id, action: 'login', success: false, ip, userAgent: ua, detail: 'blocked' });
        throw forbidden('account_blocked', 'Sua conta foi bloqueada pelo administrador.');
      }
      if (!user) {
        const total = Number((await query('SELECT COUNT(*)::int AS total FROM users')).rows[0].total);
        if (total > 0 && !(await registrationOpen())) {
          await logAuth({ scope: 'user', email, action: 'login', success: false, ip, userAgent: ua, detail: 'registration_closed' });
          throw forbidden('registration_closed', 'Conta não cadastrada e o cadastro está fechado.');
        }
        const inserted = await query(
          `INSERT INTO users (id, email, password_hash, name, role, external_auth_id, email_verified_at, permissions)
           VALUES ($1, $2, 'supabase-auth', $3, $4, $5, now(), $6) RETURNING *`,
          [
            randomId(),
            email,
            supaData?.user_metadata?.name || null,
            total === 0 ? 'owner' : 'member',
            supaId,
            JSON.stringify(serializePermissions({})),
          ],
        );
        user = inserted.rows[0];
        await ensureUserAccount(user.id);
      } else if (supaId && !user.external_auth_id) {
        await query('UPDATE users SET external_auth_id = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [user.id, supaId]);
        user.external_auth_id = supaId;
      }

      await query('UPDATE auth_throttle SET failed_count = 0, locked_until = NULL WHERE key = $1', [`login:email:${email}`]).catch(() => {});
      const token = await startUserSession(req, res, user);
      await logAuth({ scope: 'user', email, userId: user.id, action: 'login', success: true, ip, userAgent: ua, detail: 'supabase' });
      return res.json({ token, user: serializeUser(user), provider: 'supabase' });
    }

    // ---- Login local
    if (!existing || !existing.password_hash || existing.password_hash === 'supabase-auth') {
      await registerFailure(`login:ip:${ip}`, 25, 600, 600);
      await registerFailure(`login:email:${email}`, 8, 900, 900);
      await logAuth({ scope: 'user', email, action: 'login', success: false, ip, userAgent: ua, detail: 'unknown_user' });
      throw unauthorized('invalid_credentials', 'E-mail ou senha incorretos.');
    }

    const ok = await verifyPassword(password, existing.password_hash);
    if (!ok) {
      await registerFailure(`login:ip:${ip}`, 25, 600, 600);
      await registerFailure(`login:email:${email}`, 8, 900, 900);
      await logAuth({ scope: 'user', email, userId: existing.id, action: 'login', success: false, ip, userAgent: ua, detail: 'invalid_password' });
      throw unauthorized('invalid_credentials', 'E-mail ou senha incorretos.');
    }

    if (existing.blocked_at) {
      await logAuth({ scope: 'user', email, userId: existing.id, action: 'login', success: false, ip, userAgent: ua, detail: 'blocked' });
      throw forbidden('account_blocked', existing.blocked_reason ? `Sua conta foi bloqueada: ${existing.blocked_reason}` : 'Sua conta foi bloqueada pelo administrador.');
    }

    if (!existing.email_verified_at && emailProviderStatus().configured) {
      await logAuth({ scope: 'user', email, userId: existing.id, action: 'login', success: false, ip, userAgent: ua, detail: 'email_not_verified' });
      throw new HttpError(403, 'email_not_verified', 'Confirme seu e-mail antes de entrar. Reenvie o link de confirmação se necessário.');
    }

    await query('UPDATE auth_throttle SET failed_count = 0, locked_until = NULL WHERE key = $1', [`login:email:${email}`]).catch(() => {});
    const token = await startUserSession(req, res, existing);
    await logAuth({ scope: 'user', email, userId: existing.id, action: 'login', success: true, ip, userAgent: ua, detail: 'local' });
    return res.json({ token, user: serializeUser(existing), provider: 'local' });
  }),
);

// ---------------------------------------------------------------------------
// Sessão atual / logout
// ---------------------------------------------------------------------------
authRouter.get(
  '/me',
  requireUser,
  asyncRoute(async (req, res) => {
    res.json({ user: serializeUser(req.user) });
  }),
);

authRouter.post(
  '/logout',
  asyncRoute(async (req, res) => {
    const token = req.cookies?.vsc_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token) await revokeUserSession(token).catch(() => {});
    res.clearCookie('vsc_session', { path: '/' });
    await logAuth({ scope: 'user', action: 'logout', success: true, ip: clientIp(req), userAgent: req.headers['user-agent'] || null });
    res.json({ ok: true });
  }),
);

// ---------------------------------------------------------------------------
// Verificação de e-mail
// ---------------------------------------------------------------------------
authRouter.post(
  '/verify-email',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const token = String(req.body?.token || '').trim();
    if (!token) throw badRequest('invalid_token', 'Token de verificação ausente.');
    const record = await consumeEmailToken(token, 'verify_email');
    if (!record) throw badRequest('invalid_token', 'Link de confirmação inválido ou expirado.');
    const userRes = await query('SELECT * FROM users WHERE id = $1', [record.user_id]);
    const user = userRes.rows[0];
    if (!user) throw badRequest('invalid_token', 'Conta não encontrada.');
    if (user.blocked_at) throw forbidden('account_blocked', 'Sua conta foi bloqueada pelo administrador.');
    await query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [user.id]);
    await ensureUserAccount(user.id);
    user.email_verified_at = user.email_verified_at || new Date().toISOString();
    const sessionToken = await startUserSession(req, res, user);
    await logAuth({ scope: 'user', email: user.email, userId: user.id, action: 'email_verified', success: true, ip, userAgent: req.headers['user-agent'] || null });
    res.json({ token: sessionToken, user: serializeUser(user) });
  }),
);

authRouter.post(
  '/resend-verification',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const email = normalizeEmail(req.body?.email);
    if (!EMAIL_RE.test(email)) throw badRequest('invalid_email', 'Informe um e-mail válido.');
    const limit = await checkThrottle(`resend:${email}`, { max: 3, windowSeconds: 900, lockSeconds: 900 });
    if (limit.locked) throw rateLimited(limit.retryAfterSeconds, 'Aguarde antes de solicitar outro e-mail.');
    const ipLimit = await checkThrottle(`resend:ip:${ip}`, { max: 10, windowSeconds: 900, lockSeconds: 900 });
    if (ipLimit.locked) throw rateLimited(ipLimit.retryAfterSeconds);
    await registerFailure(`resend:${email}`, 3, 900, 900);

    if (!emailProviderStatus().configured) {
      throw new HttpError(503, 'email_not_configured', 'Envio de e-mail não está configurado no servidor.');
    }
    const user = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0];
    if (user && !user.email_verified_at && !user.blocked_at) {
      await sendVerificationEmail(req, user);
    }
    res.json({ ok: true, message: 'Se o e-mail estiver pendente de confirmação, enviaremos um novo link.' });
  }),
);

// ---------------------------------------------------------------------------
// Esqueci minha senha / redefinir senha
// ---------------------------------------------------------------------------
authRouter.post(
  '/forgot-password',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const email = normalizeEmail(req.body?.email);
    if (!EMAIL_RE.test(email)) throw badRequest('invalid_email', 'Informe um e-mail válido.');

    const ipLimit = await checkThrottle(`forgot:ip:${ip}`, { max: 15, windowSeconds: 900, lockSeconds: 900 });
    if (ipLimit.locked) throw rateLimited(ipLimit.retryAfterSeconds);
    const emailLimitKey = `forgot:email:${email}`;
    const emailLimit = await checkThrottle(emailLimitKey, { max: 5, windowSeconds: 900, lockSeconds: 900 });
    if (emailLimit.locked) throw rateLimited(emailLimit.retryAfterSeconds, 'Muitas solicitações de recuperação. Aguarde alguns minutos.');

    await registerFailure(emailLimitKey, 5, 900, 900);
    const user = (await query('SELECT * FROM users WHERE email = $1', [email])).rows[0] || null;

    if (user && !user.blocked_at) {
      if (config.supabaseUrl && config.supabaseAnonKey) {
        const r = await supaRecover({ email, redirectTo: `${publicBaseUrl(req)}/?recovery=1` });
        if (!r.ok) throw supabaseErrorToHttp(r);
      } else {
        if (!emailProviderStatus().configured) {
          throw new HttpError(503, 'email_not_configured', 'Envio de e-mail não está configurado no servidor.');
        }
        const { token } = await createEmailToken({
          userId: user.id,
          email,
          purpose: 'reset_password',
          ttlSeconds: 3600,
        });
        const link = `${publicBaseUrl(req)}/?reset_token=${encodeURIComponent(token)}`;
        await sendEmail({
          to: email,
          subject: 'VSCPAY — redefinição de senha',
          text: `Recebemos uma solicitação para redefinir sua senha VSCPAY.\n\nUse este link em até 1 hora:\n${link}\n\nSe não foi você, ignore este e-mail.`,
          html: `<p>Recebemos uma solicitação para redefinir sua senha VSCPAY.</p><p><a href="${link}">Redefinir senha</a> (expira em 1 hora)</p><p>Se não foi você, ignore este e-mail.</p>`,
        });
      }
      await logAuth({ scope: 'user', email, userId: user.id, action: 'forgot_password', success: true, ip, userAgent: ua });
    } else {
      await logAuth({ scope: 'user', email, action: 'forgot_password', success: false, ip, userAgent: ua, detail: user?.blocked_at ? 'blocked_or_unknown' : 'unknown_email' });
    }

    res.json({
      ok: true,
      message: 'Se este e-mail estiver cadastrado, você receberá instruções para redefinir a senha.',
      provider: config.supabaseUrl && config.supabaseAnonKey ? 'supabase' : 'local',
    });
  }),
);

authRouter.post(
  '/reset-password',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const body = req.body || {};
    validatePassword(body.password, body.confirm_password);
    const limit = await checkThrottle(`reset:ip:${ip}`, { max: 20, windowSeconds: 900, lockSeconds: 900 });
    if (limit.locked) throw rateLimited(limit.retryAfterSeconds);

    // Redefinição via token de recuperação do Supabase (access_token do link mágico)
    if (body.access_token) {
      const accessToken = String(body.access_token);
      const r = await supaUpdatePassword({ accessToken, password: body.password });
      if (!r.ok) throw supabaseErrorToHttp(r);
      const user = (await query("SELECT * FROM users WHERE password_hash = 'supabase-auth' ORDER BY created_at DESC")).rows.find(() => true);
      if (user) await revokeAllUserSessions(user.id).catch(() => {});
      await logAuth({ scope: 'user', email: body.email || null, action: 'reset_password', success: true, ip, userAgent: ua, detail: 'supabase' });
      return res.json({ ok: true, message: 'Senha redefinida com sucesso. Faça login com a nova senha.' });
    }

    const token = String(body.token || '').trim();
    if (!token) throw badRequest('invalid_token', 'Token de redefinição ausente.');
    const record = await consumeEmailToken(token, 'reset_password');
    if (!record) throw badRequest('invalid_token', 'Link de redefinição inválido ou expirado.');
    const user = (await query('SELECT * FROM users WHERE id = $1', [record.user_id])).rows[0];
    if (!user) throw badRequest('invalid_token', 'Conta não encontrada.');
    if (user.blocked_at) throw forbidden('account_blocked', 'Sua conta foi bloqueada pelo administrador.');
    const hash = await hashPassword(body.password);
    await query('UPDATE users SET password_hash = $2 WHERE id = $1', [user.id, hash]);
    await revokeAllUserSessions(user.id);
    await logAudit({ userId: user.id, actor: 'user', action: 'auth.password_reset', entity: 'user', entityId: user.id, ip });
    await logAuth({ scope: 'user', email: user.email, userId: user.id, action: 'reset_password', success: true, ip, userAgent: ua, detail: 'local' });
    res.json({ ok: true, message: 'Senha redefinida com sucesso. Faça login com a nova senha.' });
  }),
);
