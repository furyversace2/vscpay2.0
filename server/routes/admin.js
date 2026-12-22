import { Router } from 'express';
import { adminPasswordConfigured, config, emailConfigured } from '../config.js';
import { query } from '../db/index.js';
import { randomId, randomNumericCode, sha256Hex, timingSafeEqualStr, verifyPassword } from '../lib/crypto.js';
import { asyncRoute, badRequest, forbidden, HttpError, notFound, tooMany, unauthorized } from '../lib/http.js';
import { listServerErrors } from '../lib/errors.js';
import { requireSuperAdmin } from '../middleware/auth.js';
import { logAudit } from '../services/audit.js';
import { logAuth } from '../services/authLog.js';
import { checkThrottle, registerFailure } from '../services/throttle.js';
import { emailProviderStatus, sendEmail } from '../services/email.js';
import { createAdminSession, createAdminChallenge, revokeAllAdminSessions, revokeAdminSessionByToken, verifyAdminChallenge } from '../services/sessions.js';
import { getProviderConfig, getProviderStatus, saveProviderConfig } from '../services/settings.js';
import { getPlatformSettings, updatePlatformSettings } from '../services/platformSettings.js';
import { PERMISSION_KEYS, sanitizePermissionPatch, serializePermissions } from '../services/permissions.js';

export const adminRouter = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function rateLimited(retryAfterSeconds, message = 'Muitas tentativas. Aguarde antes de tentar novamente.') {
  return new HttpError(429, 'too_many_attempts', message, { retry_after_seconds: retryAfterSeconds });
}

function clientIp(req) {
  return (req.headers['x-forwarded-for']?.split(',')[0] || req.ip || '').trim() || 'unknown';
}

function setAdminCookie(res, token, maxAgeMs) {
  res.cookie('vsc_admin_session', token, {
    httpOnly: true,
    sameSite: 'strict',
    secure: Boolean(config.isProduction),
    path: '/',
    maxAge: maxAgeMs,
  });
}

async function verifyAdminPassword(candidate) {
  if (config.adminPasswordHash) {
    return verifyPassword(candidate, config.adminPasswordHash);
  }
  if (config.adminPassword) {
    return timingSafeEqualStr(sha256Hex(candidate), sha256Hex(config.adminPassword));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Estado do login administrativo (sem segredos)
// ---------------------------------------------------------------------------
adminRouter.get(
  '/status',
  asyncRoute(async (_req, res) => {
    res.json({
      admin_configured: adminPasswordConfigured(),
      email_configured: emailConfigured(),
      admin_email: config.adminEmail ? config.adminEmail.replace(/^(.).*(@.*)$/, (_, a, b) => `${a}***${b}`) : null,
      code_ttl_seconds: config.admin2faTtlSeconds,
      resend_cooldown_seconds: config.admin2faResendSeconds,
      max_attempts: config.admin2faMaxAttempts,
    });
  }),
);

// ---------------------------------------------------------------------------
// ETAPA 1 — senha administrativa (validada exclusivamente no backend)
// ---------------------------------------------------------------------------
adminRouter.post(
  '/auth/password',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;

    if (!adminPasswordConfigured()) {
      throw new HttpError(503, 'admin_not_configured', 'Super Administrador não está configurado no servidor. Defina VSCPAY_ADMIN_PASSWORD.');
    }

    const ipLimit = await checkThrottle(`admin:ip:${ip}`, { max: 10, windowSeconds: 900, lockSeconds: 1800 });
    if (ipLimit.locked) {
      await logAuth({ scope: 'admin', email: 'admin', action: 'password', success: false, ip, userAgent: ua, detail: 'locked_out' });
      throw rateLimited(ipLimit.retryAfterSeconds, 'Muitas tentativas administrativas. Acesso temporariamente bloqueado.');
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) throw badRequest('invalid_request', 'Informe a senha administrativa.');

    const ok = await verifyAdminPassword(password);
    if (!ok) {
      await registerFailure(`admin:ip:${ip}`, 10, 900, 1800);
      await logAuth({ scope: 'admin', email: 'admin', action: 'password', success: false, ip, userAgent: ua, detail: 'invalid_password' });
      await logAudit({ actor: 'admin', action: 'admin.auth_password_failed', entity: 'admin', ip, meta: { user_agent: ua } });
      // Mensagem genérica para não diferenciar configuração de senha incorreta.
      throw unauthorized('invalid_admin_credentials', 'Credenciais administrativas inválidas.');
    }

    if (!emailConfigured()) {
      throw new HttpError(
        503,
        'email_not_configured',
        'Envio de e-mail não configurado (SMTP). Não é possível enviar o código 2FA.',
      );
    }

    const code = randomNumericCode(6);
    const codeHash = sha256Hex(code);
    const expiresAt = new Date(Date.now() + config.admin2faTtlSeconds * 1000).toISOString();

    // Invalida desafios anteriores e emite um novo (uso único).
    await query('UPDATE admin_challenges SET used_at = now() WHERE ip = $1 AND used_at IS NULL AND expires_at > now()', [ip]);
    const inserted = await query(
      `INSERT INTO admin_challenges (id, code_hash, ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id, expires_at`,
      [randomId(), codeHash, ip, ua, expiresAt],
    );
    const challengeId = inserted.rows[0].id;

    try {
      await sendEmail({
        to: config.adminEmail,
        subject: 'VSCPAY — código de verificação administrativa',
        text: `Seu código de verificação do Super Admin VSCPAY é: ${code}\n\nEle expira em ${Math.round(config.admin2faTtlSeconds / 60)} minutos e só pode ser usado uma vez.\nSe você não solicitou este acesso, ignore este e-mail e altere a senha administrativa.`,
        html: `<p>Seu código de verificação do Super Admin VSCPAY é:</p><p style="font-size:28px;font-weight:800;letter-spacing:6px">${code}</p><p>Ele expira em ${Math.round(config.admin2faTtlSeconds / 60)} minutos e só pode ser usado uma vez.</p><p>Se você não solicitou este acesso, ignore este e-mail.</p>`,
      });
    } catch (err) {
      await query('UPDATE admin_challenges SET used_at = now() WHERE id = $1', [challengeId]).catch(() => {});
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_send', success: false, ip, userAgent: ua, detail: 'email_send_failed' });
      throw new HttpError(503, 'email_send_failed', 'Não foi possível enviar o código por e-mail. Verifique a configuração SMTP.');
    }

    const challengeToken = await createAdminChallenge({ challengeId, ip, userAgent: ua, expiresInSeconds: config.admin2faTtlSeconds });
    await logAuth({ scope: 'admin', email: 'admin', action: '2fa_send', success: true, ip, userAgent: ua });
    await logAudit({ actor: 'admin', action: 'admin.2fa_sent', entity: 'admin', entityId: challengeId, ip });

    res.json({
      challenge_token: challengeToken,
      sent_to: config.adminEmail.replace(/^(.).*(@.*)$/, (_, a, b) => `${a}***${b}`),
      expires_in_seconds: config.admin2faTtlSeconds,
      resend_cooldown_seconds: config.admin2faResendSeconds,
      message: 'Enviamos um código de verificação para o e-mail administrativo.',
    });
  }),
);

// ---------------------------------------------------------------------------
// Reenvio de código 2FA (respeita intervalo de segurança e invalida o anterior)
// ---------------------------------------------------------------------------
adminRouter.post(
  '/auth/2fa/resend',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const token = String(req.body?.challenge_token || '').trim();
    const challenge = await verifyAdminChallenge(token);
    if (!challenge || challenge.used_at) throw unauthorized('challenge_invalid', 'Desafio expirado ou inválido. Informe a senha administrativa novamente.');
    if (new Date(challenge.expires_at).getTime() < Date.now()) throw unauthorized('challenge_invalid', 'Desafio expirado ou inválido. Informe a senha administrativa novamente.');
    if (!emailConfigured()) throw new HttpError(503, 'email_not_configured', 'Envio de e-mail não configurado.');

    // Limite de reenvio por IP: um novo código por intervalo de segurança.
    const resendLimit = await checkThrottle(`admin:resend:${ip}`);
    if (resendLimit.locked) {
      throw rateLimited(resendLimit.retryAfterSeconds || resendLimit.retry_after_seconds, 'Aguarde para solicitar um novo código.');
    }

    const code = randomNumericCode(6);
    const expiresAt = new Date(Date.now() + config.admin2faTtlSeconds * 1000).toISOString();
    await query('UPDATE admin_challenges SET used_at = now() WHERE id = $1', [challenge.id]);
    const inserted = await query(
      `INSERT INTO admin_challenges (id, code_hash, ip, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [randomId(), sha256Hex(code), ip, ua, expiresAt],
    );
    try {
      await sendEmail({
        to: config.adminEmail,
        subject: 'VSCPAY — novo código de verificação administrativa',
        text: `Seu novo código de verificação do Super Admin VSCPAY é: ${code}\n\nEle expira em ${Math.round(config.admin2faTtlSeconds / 60)} minutos.`,
        html: `<p>Seu novo código de verificação do Super Admin VSCPAY é:</p><p style="font-size:28px;font-weight:800;letter-spacing:6px">${code}</p><p>Expira em ${Math.round(config.admin2faTtlSeconds / 60)} minutos.</p>`,
      });
    } catch {
      await query('UPDATE admin_challenges SET used_at = now() WHERE id = $1', [inserted.rows[0].id]).catch(() => {});
      throw new HttpError(503, 'email_send_failed', 'Não foi possível reenviar o código por e-mail.');
    }
    const newToken = await createAdminChallenge({
      challengeId: inserted.rows[0].id,
      ip,
      userAgent: ua,
      expiresInSeconds: config.admin2faTtlSeconds,
    });
    await logAuth({ scope: 'admin', email: 'admin', action: '2fa_resend', success: true, ip, userAgent: ua });
    await registerFailure(`admin:resend:${ip}`, 1, config.admin2faResendSeconds, config.admin2faResendSeconds);
    res.json({
      challenge_token: newToken,
      expires_in_seconds: config.admin2faTtlSeconds,
      resend_cooldown_seconds: config.admin2faResendSeconds,
    });
  }),
);

// ---------------------------------------------------------------------------
// ETAPA 2 — verificação do código 2FA e emissão da sessão administrativa
// ---------------------------------------------------------------------------
adminRouter.post(
  '/auth/2fa/verify',
  asyncRoute(async (req, res) => {
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || null;
    const token = String(req.body?.challenge_token || '').trim();
    const code = String(req.body?.code || '').replace(/\D/g, '');

    const challenge = await verifyAdminChallenge(token);
    if (!challenge) {
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_verify', success: false, ip, userAgent: ua, detail: 'invalid_challenge' });
      throw unauthorized('challenge_invalid', 'Desafio expirado ou inválido. Informe a senha administrativa novamente.');
    }
    const row = challenge;
    if (row.used_at) {
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_verify', success: false, ip, userAgent: ua, detail: 'already_used' });
      throw unauthorized('code_used', 'Este código já foi utilizado. Solicite um novo código.');
    }
    if (new Date(row.expires_at).getTime() < Date.now()) {
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_verify', success: false, ip, userAgent: ua, detail: 'code_expired' });
      throw unauthorized('code_expired', 'Código expirado. Solicite um novo código.');
    }
    if (!code || code.length !== 6) {
      throw badRequest('invalid_code', 'Informe o código de 6 dígitos recebido por e-mail.');
    }

    const attempts = Number(row.attempts || 0);
    if (attempts >= config.admin2faMaxAttempts) {
      await query('UPDATE admin_challenges SET used_at = now() WHERE id = $1', [row.id]);
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_verify', success: false, ip, userAgent: ua, detail: 'max_attempts' });
      throw tooMany('too_many_attempts', 'Limite de tentativas do código atingido. Solicite um novo código informando a senha administrativa novamente.');
    }

    if (!timingSafeEqualStr(sha256Hex(code), row.code_hash)) {
      const next = attempts + 1;
      if (next >= config.admin2faMaxAttempts) {
        await query('UPDATE admin_challenges SET attempts = $2, used_at = now() WHERE id = $1', [row.id, next]);
      } else {
        await query('UPDATE admin_challenges SET attempts = $2 WHERE id = $1', [row.id, next]);
      }
      await registerFailure(`admin:ip:${ip}`, 10, 900, 1800);
      await logAuth({ scope: 'admin', email: 'admin', action: '2fa_verify', success: false, ip, userAgent: ua, detail: 'invalid_code' });
      throw unauthorized('invalid_code', 'Código incorreto.');
    }

    // Uso único: invalida imediatamente, de forma atômica.
    const consumed = await query(
      'UPDATE admin_challenges SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id',
      [row.id],
    );
    if (consumed.rows.length === 0) throw unauthorized('code_used', 'Este código já foi utilizado.');

    const sessionToken = await createAdminSession({
      email: config.adminEmail,
      ip,
      userAgent: ua,
      expiresInSeconds: config.adminSessionHours * 3600,
    });
    setAdminCookie(res, sessionToken, config.adminSessionHours * 3600 * 1000);
    await logAuth({ scope: 'admin', email: 'admin', action: 'login', success: true, ip, userAgent: ua, detail: '2fa_ok' });
    await logAudit({ actor: 'admin', action: 'admin.login', entity: 'admin', ip, meta: { user_agent: ua } });
    res.json({
      token: sessionToken,
      expires_in_seconds: config.adminSessionHours * 3600,
      admin: { email: config.adminEmail, scope: 'superadmin' },
    });
  }),
);

adminRouter.post(
  '/auth/logout',
  asyncRoute(async (req, res) => {
    const cookieToken = req.cookies?.vsc_admin_session || null;
    const bearerToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (cookieToken) await revokeAdminSessionByToken(cookieToken).catch(() => {});
    if (bearerToken) await revokeAdminSessionByToken(bearerToken).catch(() => {});
    res.clearCookie('vsc_admin_session', { path: '/' });
    await logAuth({ scope: 'admin', email: 'admin', action: 'logout', success: true, ip: clientIp(req) });
    await logAudit({ actor: 'admin', action: 'admin.logout', entity: 'admin', ip: clientIp(req) });
    res.json({ ok: true });
  }),
);

// ===========================================================================
// Rotas protegidas — exigem sessão administrativa válida (verificada no servidor)
// ===========================================================================
adminRouter.use(requireSuperAdmin);

adminRouter.get(
  '/session',
  asyncRoute(async (req, res) => {
    res.json({
      admin: { email: config.adminEmail, scope: 'superadmin', session_id: req.admin.id },
      expires_at: req.admin.expires_at || null,
      email_configured: emailConfigured(),
      admin_configured: adminPasswordConfigured(),
    });
  }),
);

adminRouter.post(
  '/auth/logout-all',
  asyncRoute(async (req, res) => {
    await revokeAllAdminSessions();
    await logAudit({ actor: 'admin', action: 'admin.sessions_revoked', entity: 'admin_sessions', ip: clientIp(req) });
    res.clearCookie('vsc_admin_session', { path: '/' });
    res.json({ ok: true });
  }),
);

// Reautenticação: confirma a senha administrativa para operações críticas.
async function reauthenticate(req) {
  const password = typeof req.body?.admin_password === 'string' ? req.body.admin_password : '';
  if (!password) throw badRequest('reauth_required', 'Informe sua senha administrativa para confirmar esta operação.');
  const ok = await verifyAdminPassword(password);
  if (!ok) {
    await logAuth({ scope: 'admin', email: 'admin', action: 'reauth', success: false, ip: clientIp(req), detail: 'invalid_password' });
    throw unauthorized('invalid_admin_credentials', 'Senha administrativa incorreta.');
  }
  return true;
}
adminRouter.post(
  '/auth/reauth',
  asyncRoute(async (req, res) => {
    await reauthenticate(req);
    await logAuth({ scope: 'admin', email: 'admin', action: 'reauth', success: true, ip: clientIp(req) });
    res.json({ ok: true });
  }),
);

// ------------------------- Visão geral -------------------------
adminRouter.get(
  '/overview',
  asyncRoute(async (_req, res) => {
    const [users, payments, withdrawals, transactions, apiKeys, webhooks, blocked, recentUsers] = await Promise.all([
      query('SELECT COUNT(*)::int AS total FROM users'),
      query("SELECT COUNT(*)::int AS total, COALESCE(SUM(amount_cents),0) AS volume FROM payments"),
      query("SELECT COUNT(*)::int AS total, COALESCE(SUM(amount_cents),0) AS volume FROM withdrawals"),
      query('SELECT COUNT(*)::int AS total FROM transactions'),
      query('SELECT COUNT(*)::int AS total FROM api_keys WHERE revoked_at IS NULL'),
      query('SELECT COUNT(*)::int AS total FROM webhook_endpoints'),
      query('SELECT COUNT(*)::int AS total FROM users WHERE blocked_at IS NOT NULL'),
      query('SELECT id, email, name, role, blocked_at, created_at, last_login_at FROM users ORDER BY created_at DESC LIMIT 8'),
    ]);
    const accounts = await query(
      `SELECT COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_cents ELSE -e.amount_cents END), 0) AS available
         FROM ledger_accounts a
         LEFT JOIN ledger_entries e ON e.account_id = a.id
        WHERE a.code = 'user_payable' AND a.user_id IS NOT NULL`,
    );
    const pendingRes = await query("SELECT COALESCE(SUM(amount_cents), 0) AS pending FROM payments WHERE status = 'pending'");
    const statuses = await query('SELECT status, COUNT(*)::int AS total FROM withdrawals GROUP BY status');
    res.json({
      counts: {
        users: users.rows[0].total,
        blocked_users: blocked.rows[0].total,
        payments: payments.rows[0].total,
        withdrawals: withdrawals.rows[0].total,
        transactions: transactions.rows[0].total,
        api_keys: apiKeys.rows[0].total,
        webhooks: webhooks.rows[0].total,
      },
      totals: {
        payments_volume: payments.rows[0].volume,
        withdrawals_volume: withdrawals.rows[0].volume,
        user_available_balance: accounts.rows[0]?.available ?? 0,
        user_pending_balance: pendingRes.rows[0]?.pending ?? 0,
      },
      withdrawals_by_status: statuses.rows,
      recent_users: recentUsers.rows,
    });
  }),
);

// ------------------------- Usuários -------------------------
function adminUserRow(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    permissions: serializePermissions(u),
    provider: u.external_auth_id ? 'supabase' : 'local',
    email_verified: Boolean(u.email_verified_at),
    blocked: Boolean(u.blocked_at),
    blocked_at: u.blocked_at,
    blocked_reason: u.blocked_reason,
    created_at: u.created_at,
    last_login_at: u.last_login_at,
    balance: {
      available: u.available_balance ?? null,
      pending: u.pending_balance ?? null,
    },
    counters: {
      payments: Number(u.payments_count || 0),
      transactions: Number(u.transactions_count || 0),
      withdrawals: Number(u.withdrawals_count || 0),
      api_keys: Number(u.api_keys_count || 0),
    },
  };
}

adminRouter.get(
  '/users',
  asyncRoute(async (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const params = [];
    let where = '';
    if (search) {
      params.push(`%${search}%`);
      where = `WHERE LOWER(u.email) LIKE $1 OR LOWER(COALESCE(u.name,'')) LIKE $1`;
    }
    const result = await query(
      `SELECT u.*,
              (SELECT COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_cents ELSE -e.amount_cents END), 0)
                 FROM ledger_accounts la JOIN ledger_entries e ON e.account_id = la.id
                WHERE la.user_id = u.id AND la.code = 'user_payable') AS available_balance,
              (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.user_id = u.id AND p.status = 'pending') AS pending_balance,
              (SELECT COUNT(*)::int FROM payments p WHERE p.user_id = u.id) AS payments_count,
              (SELECT COUNT(*)::int FROM transactions t WHERE t.user_id = u.id) AS transactions_count,
              (SELECT COUNT(*)::int FROM withdrawals w WHERE w.user_id = u.id) AS withdrawals_count,
              (SELECT COUNT(*)::int FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS api_keys_count
         FROM users u
         ${where}
        ORDER BY u.created_at DESC
        LIMIT 200`,
      params,
    );
    res.json({ users: result.rows.map(adminUserRow), permission_keys: PERMISSION_KEYS });
  }),
);

adminRouter.get(
  '/users/:id',
  asyncRoute(async (req, res) => {
    const result = await query(
      `SELECT u.*,
              (SELECT COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_cents ELSE -e.amount_cents END), 0)
                 FROM ledger_accounts la JOIN ledger_entries e ON e.account_id = la.id
                WHERE la.user_id = u.id AND la.code = 'user_payable') AS available_balance,
              (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.user_id = u.id AND p.status = 'pending') AS pending_balance,
              (SELECT COUNT(*)::int FROM payments p WHERE p.user_id = u.id) AS payments_count,
              (SELECT COUNT(*)::int FROM transactions t WHERE t.user_id = u.id) AS transactions_count,
              (SELECT COUNT(*)::int FROM withdrawals w WHERE w.user_id = u.id) AS withdrawals_count,
              (SELECT COUNT(*)::int FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS api_keys_count
         FROM users u
        WHERE u.id = $1`,
      [req.params.id],
    );
    const u = result.rows[0];
    if (!u) throw notFound('not_found', 'Usuário não encontrado.');
    const [sessions, audit, logins] = await Promise.all([
      query('SELECT id, ip, user_agent, created_at, expires_at, revoked_at FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20', [u.id]),
      query('SELECT * FROM audit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50', [u.id]),
      query('SELECT action, success, ip, detail, created_at FROM auth_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [u.id]),
    ]);
    res.json({ user: adminUserRow(u), sessions: sessions.rows, audit_logs: audit.rows, auth_logs: logins.rows, permission_keys: PERMISSION_KEYS });
  }),
);

adminRouter.post(
  '/users/:id/block',
  asyncRoute(async (req, res) => {
    const u = (await query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!u) throw notFound('not_found', 'Usuário não encontrado.');
    const reason = String(req.body?.reason || '').trim().slice(0, 300) || null;
    await query('UPDATE users SET blocked_at = now(), blocked_reason = $2 WHERE id = $1', [u.id, reason]);
    const revoked = await query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [u.id]);
    await logAudit({
      userId: u.id,
      actor: 'superadmin',
      action: 'admin.user_blocked',
      entity: 'user',
      entityId: u.id,
      ip: clientIp(req),
      meta: { reason, sessions_revoked: revoked.rows.length },
    });
    await logAuth({ scope: 'admin', email: u.email, userId: u.id, action: 'user_blocked', success: true, ip: clientIp(req) });
    res.json({ ok: true, user: adminUserRow({ ...u, blocked_at: new Date().toISOString(), blocked_reason: reason }) });
  }),
);

adminRouter.post(
  '/users/:id/unblock',
  asyncRoute(async (req, res) => {
    const u = (await query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!u) throw notFound('not_found', 'Usuário não encontrado.');
    await query('UPDATE users SET blocked_at = NULL, blocked_reason = NULL WHERE id = $1', [u.id]);
    await logAudit({ userId: u.id, actor: 'superadmin', action: 'admin.user_unblocked', entity: 'user', entityId: u.id, ip: clientIp(req) });
    await logAuth({ scope: 'admin', email: u.email, userId: u.id, action: 'user_unblocked', success: true, ip: clientIp(req) });
    res.json({ ok: true, user: adminUserRow({ ...u, blocked_at: null, blocked_reason: null }) });
  }),
);

adminRouter.put(
  '/users/:id/permissions',
  asyncRoute(async (req, res) => {
    const u = (await query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!u) throw notFound('not_found', 'Usuário não encontrado.');
    const before = serializePermissions(u);
    const patch = sanitizePermissionPatch(req.body?.permissions || req.body);
    const next = { ...before, ...patch };
    await query('UPDATE users SET permissions = $2 WHERE id = $1', [u.id, JSON.stringify(next)]);
    await logAudit({
      userId: u.id,
      actor: 'superadmin',
      action: 'admin.permissions_updated',
      entity: 'user',
      entityId: u.id,
      ip: clientIp(req),
      meta: { before, after: next },
    });
    res.json({ ok: true, permissions: next, user: adminUserRow({ ...u, permissions: JSON.stringify(next) }) });
  }),
);

adminRouter.post(
  '/users/:id/revoke-sessions',
  asyncRoute(async (req, res) => {
    const u = (await query('SELECT * FROM users WHERE id = $1', [req.params.id])).rows[0];
    if (!u) throw notFound('not_found', 'Usuário não encontrado.');
    const revoked = await query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [u.id]);
    await logAudit({
      userId: u.id,
      actor: 'superadmin',
      action: 'admin.user_sessions_revoked',
      entity: 'user',
      entityId: u.id,
      ip: clientIp(req),
      meta: { count: revoked.rows.length },
    });
    res.json({ ok: true, revoked: revoked.rows.length });
  }),
);

// ------------------------- Pagamentos / Saques / Transações -------------------------
adminRouter.get(
  '/payments',
  asyncRoute(async (req, res) => {
    const status = String(req.query.status || '').trim();
    const params = [];
    let where = '';
    if (status) {
      params.push(status);
      where = 'WHERE p.status = $1';
    }
    const rows = await query(
      `SELECT p.*, u.email AS user_email FROM payments p LEFT JOIN users u ON u.id = p.user_id ${where} ORDER BY p.created_at DESC LIMIT 200`,
      params,
    );
    res.json({ payments: rows.rows });
  }),
);

adminRouter.post(
  '/payments/:id/sync',
  asyncRoute(async (req, res) => {
    const payment = (await query('SELECT * FROM payments WHERE id = $1', [req.params.id])).rows[0];
    if (!payment) throw notFound('not_found', 'Cobrança não encontrada.');
    // Apenas consulta ativa no provedor via serviço existente; nunca marca como pago manualmente.
    const { refreshPayment } = await import('../services/payments.js');
    const updated = await refreshPayment({ userId: payment.user_id, id: payment.id });
    await logAudit({ userId: payment.user_id, actor: 'superadmin', action: 'admin.payment_synced', entity: 'payment', entityId: payment.id, ip: clientIp(req), meta: { status: updated?.status } });
    res.json({ payment: updated });
  }),
);

adminRouter.get(
  '/withdrawals',
  asyncRoute(async (req, res) => {
    const status = String(req.query.status || '').trim();
    const params = [];
    let where = '';
    if (status) {
      params.push(status);
      where = 'WHERE w.status = $1';
    }
    const rows = await query(
      `SELECT w.*, u.email AS user_email FROM withdrawals w LEFT JOIN users u ON u.id = w.user_id ${where} ORDER BY w.created_at DESC LIMIT 200`,
      params,
    );
    res.json({ withdrawals: rows.rows });
  }),
);

adminRouter.post(
  '/withdrawals/:id/sync',
  asyncRoute(async (req, res) => {
    const w = (await query('SELECT * FROM withdrawals WHERE id = $1', [req.params.id])).rows[0];
    if (!w) throw notFound('not_found', 'Saque não encontrado.');
    const { refreshWithdrawal } = await import('../services/withdrawals.js');
    const updated = await refreshWithdrawal({ userId: w.user_id, id: w.id });
    await logAudit({ userId: w.user_id, actor: 'superadmin', action: 'admin.withdrawal_synced', entity: 'withdrawal', entityId: w.id, ip: clientIp(req), meta: { status: updated?.status } });
    res.json({ withdrawal: updated });
  }),
);

adminRouter.get(
  '/transactions',
  asyncRoute(async (req, res) => {
    const rows = await query(
      `SELECT t.*, u.email AS user_email
         FROM transactions t LEFT JOIN users u ON u.id = t.user_id
        ORDER BY t.created_at DESC LIMIT 300`,
    );
    res.json({ transactions: rows.rows });
  }),
);

adminRouter.get(
  '/balances',
  asyncRoute(async (_req, res) => {
    const rows = await query(
      `SELECT la.id, la.user_id, la.code, la.name, la.type,
              COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount_cents ELSE -e.amount_cents END), 0) AS available_balance,
              (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.user_id = la.user_id AND p.status = 'pending') AS pending_balance,
              u.email AS user_email, u.name AS user_name
         FROM ledger_accounts la
         LEFT JOIN ledger_entries e ON e.account_id = la.id
         LEFT JOIN users u ON u.id = la.user_id
        WHERE la.user_id IS NOT NULL AND la.code = 'user_payable'
        GROUP BY la.id, la.user_id, la.code, la.name, la.type, u.email, u.name
        ORDER BY available_balance DESC`,
    );
    // Registros contábeis (ledger) são a fonte de verdade; o admin só visualiza.
    res.json({ balances: rows.rows });
  }),
);

// ------------------------- API Keys e Webhooks -------------------------
adminRouter.get(
  '/api-keys',
  asyncRoute(async (_req, res) => {
    const rows = await query(
      `SELECT k.id, k.user_id, k.name, k.key_id, k.require_signature, k.last_used_at, k.revoked_at, k.created_at, u.email AS user_email
         FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
        ORDER BY k.created_at DESC LIMIT 200`,
    );
    res.json({ api_keys: rows.rows });
  }),
);

adminRouter.post(
  '/api-keys/:id/revoke',
  asyncRoute(async (req, res) => {
    const key = (await query('SELECT * FROM api_keys WHERE id = $1', [req.params.id])).rows[0];
    if (!key) throw notFound('not_found', 'API Key não encontrada.');
    await query('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [key.id]);
    await logAudit({ userId: key.user_id, actor: 'superadmin', action: 'admin.api_key_revoked', entity: 'api_key', entityId: key.id, ip: clientIp(req) });
    res.json({ ok: true });
  }),
);

adminRouter.get(
  '/webhooks',
  asyncRoute(async (_req, res) => {
    const [endpoints, deliveries] = await Promise.all([
      query(
        `SELECT w.id, w.user_id, w.url, w.events, w.active, w.created_at, u.email AS user_email
           FROM webhook_endpoints w LEFT JOIN users u ON u.id = w.user_id
          ORDER BY w.created_at DESC LIMIT 200`,
      ),
      query(
        `SELECT d.*, w.url AS endpoint_url, w.user_id
           FROM webhook_deliveries d LEFT JOIN webhook_endpoints w ON w.id = d.endpoint_id
          ORDER BY d.created_at DESC LIMIT 100`,
      ),
    ]);
    res.json({ endpoints: endpoints.rows, deliveries: deliveries.rows });
  }),
);

// ------------------------- Logs / Auditoria -------------------------
adminRouter.get(
  '/audit-logs',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const rows = await query(
      `SELECT l.*, u.email AS user_email FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT $1`,
      [limit],
    );
    res.json({ audit_logs: rows.rows });
  }),
);

adminRouter.get(
  '/auth-logs',
  asyncRoute(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 200, 500);
    const rows = await query('SELECT * FROM auth_logs ORDER BY created_at DESC LIMIT $1', [limit]);
    res.json({ auth_logs: rows.rows });
  }),
);

// ------------------------- Configurações da plataforma -------------------------
adminRouter.get(
  '/settings',
  asyncRoute(async (_req, res) => {
    const [platform, provider] = await Promise.all([getPlatformSettings(), getProviderStatus()]);
    res.json({
      platform,
      registration_env_open: config.allowRegistration,
      provider,
      security: {
        admin_password_source: config.adminPasswordHash ? 'env_hash' : config.adminPassword ? 'env_plain' : 'missing',
        admin_email: config.adminEmail,
        email_provider: emailProviderStatus(),
        session_hours: config.adminSessionHours,
        code_ttl_seconds: config.admin2faTtlSeconds,
        max_code_attempts: config.admin2faMaxAttempts,
      },
    });
  }),
);

adminRouter.put(
  '/settings/platform',
  asyncRoute(async (req, res) => {
    const before = await getPlatformSettings();
    const updated = await updatePlatformSettings(req.body || {});
    await logAudit({ actor: 'superadmin', action: 'admin.platform_settings_updated', entity: 'settings', ip: clientIp(req), meta: { before, after: updated } });
    res.json({ ok: true, platform: await getPlatformSettings() });
  }),
);

// Configuração do provedor financeiro (credenciais criptografadas; nunca retornadas)
adminRouter.get(
  '/provider',
  asyncRoute(async (_req, res) => {
    res.json({ provider: await getProviderStatus() });
  }),
);

adminRouter.put(
  '/provider',
  asyncRoute(async (req, res) => {
    await reauthenticate(req);
    const body = req.body || {};
    const patch = {
      provider: body.provider,
      asaas: {},
    };
    for (const field of ['api_key', 'webhook_token', 'environment', 'base_url']) {
      if (body.asaas && body.asaas[field] !== undefined && body.asaas[field] !== '') {
        patch.asaas[field] = body.asaas[field];
      }
    }
    if (patch.asaas.environment && !['sandbox', 'production'].includes(patch.asaas.environment)) {
      throw badRequest('invalid_environment', 'Ambiente do provedor deve ser sandbox ou production.');
    }
    await saveProviderConfig(patch);
    await logAudit({
      actor: 'superadmin',
      action: 'admin.provider_updated',
      entity: 'settings',
      ip: clientIp(req),
      meta: {
        provider: patch.provider || null,
        fields: Object.keys(patch.asaas),
        environment: patch.asaas.environment || null,
      },
    });
    res.json({ ok: true, provider: await getProviderStatus() });
  }),
);

adminRouter.post(
  '/provider/test',
  asyncRoute(async (_req, res) => {
    const cfg = await getProviderConfig();
    const configured = Boolean(cfg.asaas?.api_key && cfg.asaas?.webhook_token);
    if (!configured) throw badRequest('provider_not_configured', 'Configure API Key e token de webhook do Asaas antes de testar.');
    // Verifica conectividade real com o provedor (consulta de saldo) sem alterar o ledger.
    const { AsaasProvider } = await import('../providers/asaas.js');
    const provider = new AsaasProvider(cfg.asaas);
    let ok = false;
    let message = 'Provedor respondeu.';
    try {
      const balance = await provider.getBalance();
      ok = true;
      message = `Conexão OK. Saldo retornado pelo provedor: ${JSON.stringify(balance)}`;
    } catch (err) {
      message = `Falha ao consultar o provedor: ${err?.message || 'erro desconhecido'}`;
    }
    await logAudit({ actor: 'superadmin', action: 'admin.provider_tested', entity: 'settings', ip: clientIp(req), meta: { ok } });
    res.json({ ok, message, environment: cfg.asaas.environment });
  }),
);

// ------------------------- Serviços / Erros -------------------------
adminRouter.get(
  '/services',
  asyncRoute(async (_req, res) => {
    const dbStart = Date.now();
    let dbOk = false;
    try {
      await query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const dbLatency = Date.now() - dbStart;
    const provider = await getProviderStatus();
    const email = emailProviderStatus();
    res.json({
      services: [
        { name: 'Backend API', status: 'operational', detail: `Express em ${process.env.NODE_ENV || 'development'}` },
        { name: 'Banco de dados', status: dbOk ? 'operational' : 'degraded', detail: dbOk ? `Postgres/PGlite (${dbLatency} ms)` : 'Sem conexão' },
        { name: 'Provedor financeiro', status: provider.configured ? 'configured' : 'not_configured', detail: `${provider.provider} · ${provider.environment}` },
        { name: 'Envio de e-mail (2FA/verificação)', status: email.configured ? 'configured' : 'not_configured', detail: email.provider || 'SMTP não configurado' },
        { name: 'Supabase Auth', status: config.supabaseUrl && config.supabaseAnonKey ? 'configured' : 'not_configured', detail: config.supabaseUrl ? 'Credenciais presentes' : 'Defina SUPABASE_URL e SUPABASE_ANON_KEY' },
        { name: 'Super Admin', status: adminPasswordConfigured() ? 'configured' : 'not_configured', detail: adminPasswordConfigured() ? 'Senha definida por variável de ambiente' : 'Defina VSCPAY_ADMIN_PASSWORD' },
      ],
      uptime_seconds: Math.round(process.uptime()),
      memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      node_version: process.version,
      timestamp: new Date().toISOString(),
    });
  }),
);

adminRouter.get(
  '/errors',
  asyncRoute(async (_req, res) => {
    res.json({ errors: listServerErrors() });
  }),
);

// Nenhuma rota administrativa altera saldos nem conclui pagamentos/saques manualmente.
adminRouter.all(
  '/*',
  asyncRoute(async (_req, _res) => {
    throw notFound('not_found', 'Rota administrativa não encontrada.');
  }),
);
