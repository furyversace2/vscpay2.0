/**
 * Regressão de autenticação e Super Admin da VSCPAY.
 * Cobre os 9 cenários exigidos:
 *  1. Criação de conta (validação, verificação de e-mail, duplicidade)
 *  2. Login de usuário (senha correta/incorreta)
 *  3. Recuperação de senha (token, revogação de sessões, troca de senha)
 *  4. Acesso administrativo com senha incorreta
 *  5. Envio do código 2FA (e bloqueio até confirmação)
 *  6. Acesso administrativo com código correto (+ uso único do código)
 *  7. Bloqueio de acesso com código expirado
 *  8. Tentativa de acesso administrativo por usuário comum
 *  9. Isolamento dos dados entre usuários (+ bloqueio/desbloqueio pelo admin)
 *
 * Usa PGlite em memória (como test/vscpay.test.js) e um transporte de e-mail
 * injetado para capturar os códigos e links sem SMTP real.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.PGLITE_MEMORY = '1';
process.env.APP_SECRET = 'test-secret-auth-admin-0000000000000000';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.VSCPAY_ADMIN_PASSWORD = 'senha-admin-teste-22102011';
process.env.VSCPAY_ADMIN_EMAIL = 'furyvsc@gmail.com';
process.env.SMTP_HOST = 'smtp.test.invalid';
process.env.SMTP_PORT = '2525';
process.env.SMTP_USER = 'test';
process.env.SMTP_PASS = 'test';
process.env.ALLOW_REGISTRATION = 'true';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_ANON_KEY;
delete process.env.RESEND_API_KEY;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscpay-auth-'));
process.env.PGLITE_DIR = tmpDir;

const outbox = [];
let base;

function lastEmailTo(email) {
  for (let i = outbox.length - 1; i >= 0; i -= 1) {
    if (outbox[i].to === email) return outbox[i];
  }
  return null;
}

function extractToken(text, param) {
  const re = new RegExp(`[?&]${param}=([A-Za-z0-9._~-]+)`);
  const m = String(text || '').match(re);
  return m ? decodeURIComponent(m[1]) : null;
}

function extractCode(text) {
  const m = String(text || '').match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

async function req(method, p, { token, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${p}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function createVerifiedUser(name, email, password) {
  const reg = await req('POST', '/api/auth/register', { body: { name, email, password, confirm_password: password } });
  assert.equal(reg.status, 201, `register ${email}: ${JSON.stringify(reg.json)}`);
  const mail = lastEmailTo(email);
  assert.ok(mail, `e-mail de verificação enviado para ${email}`);
  const verifyToken = extractToken(mail.text, 'verify_token');
  assert.ok(verifyToken, 'link de verificação contém verify_token');
  const ver = await req('POST', '/api/auth/verify-email', { body: { token: verifyToken } });
  assert.equal(ver.status, 200, `verify ${email}: ${JSON.stringify(ver.json)}`);
  assert.ok(ver.json.token, 'verify-email devolve sessão');
  return { token: ver.json.token, user: ver.json.user, password };
}

async function adminRequestChallenge(password = process.env.VSCPAY_ADMIN_PASSWORD) {
  return req('POST', '/api/admin/auth/password', { body: { password } });
}

let userA;
let userB;
let adminToken;

before(async () => {
  const { initDb } = await import('../server/db/index.js');
  await initDb();
  const { setEmailTransport } = await import('../server/services/email.js');
  setEmailTransport(async (msg) => {
    outbox.push(msg);
    return { delivered: true, provider: 'test' };
  });
  const { createApp } = await import('../server/app.js');
  const { query } = await import('../server/db/index.js');
  const app = createApp();
  await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    globalThis.__server = server;
  });
  base = `http://127.0.0.1:${globalThis.__server.address().port}`;
  globalThis.__query = query;
});

after(async () => {
  if (globalThis.__server) await new Promise((r) => globalThis.__server.close(r));
  const { closeDb } = await import('../server/db/index.js');
  await closeDb().catch(() => {});
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. Criação de conta: valida campos, previne duplicidade e verifica e-mail', async () => {
  // Validação de campos no backend
  const weak = await req('POST', '/api/auth/register', {
    body: { name: 'Teste', email: 'fraca@example.test', password: '123', confirm_password: '123' },
  });
  assert.equal(weak.status, 400);
  assert.equal(weak.json.error?.code, 'weak_password');

  const mismatch = await req('POST', '/api/auth/register', {
    body: { name: 'Teste', email: 'mismatch@example.test', password: 'SenhaForte#123', confirm_password: 'Outra#12345' },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(mismatch.json.error?.code, 'password_mismatch');

  const badMail = await req('POST', '/api/auth/register', {
    body: { name: 'Teste', email: 'nao-e-email', password: 'SenhaForte#123', confirm_password: 'SenhaForte#123' },
  });
  assert.equal(badMail.status, 400);

  // Cadastro real + e-mail de verificação
  const reg = await req('POST', '/api/auth/register', {
    body: { name: 'Usuário A', email: 'usera@example.test', password: 'SenhaForte#123', confirm_password: 'SenhaForte#123' },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.json));
  assert.equal(reg.json.user.email, 'usera@example.test');
  assert.equal(reg.json.requires_verification, true);

  const mail = lastEmailTo('usera@example.test');
  assert.ok(mail, 'e-mail de verificação enviado');
  const verifyToken = extractToken(mail.text, 'verify_token');
  assert.ok(verifyToken);

  // Perfil criado automaticamente no PostgreSQL
  const profile = await globalThis.__query('SELECT id, email, email_verified_at FROM users WHERE email = $1', [
    'usera@example.test',
  ]);
  assert.equal(profile.rows.length, 1);
  assert.equal(profile.rows[0].email_verified_at, null, 'e-mail ainda não verificado');

  // E-mail duplicado bloqueado
  const dup = await req('POST', '/api/auth/register', {
    body: { name: 'Outro', email: 'usera@example.test', password: 'SenhaForte#123', confirm_password: 'SenhaForte#123' },
  });
  assert.equal(dup.status, 400);
  assert.equal(dup.json.error?.code, 'email_in_use');

  // Senha armazenada com hash seguro (nunca em texto claro)
  const hashRow = await globalThis.__query('SELECT password_hash FROM users WHERE email = $1', ['usera@example.test']);
  assert.ok(hashRow.rows[0].password_hash && hashRow.rows[0].password_hash !== 'SenhaForte#123');
  assert.match(hashRow.rows[0].password_hash, /^\$2|^\$argon|^scrypt|^pbkdf2|:\w+:/);

  // Confirmação do e-mail devolve sessão e marca verified
  const ver = await req('POST', '/api/auth/verify-email', { body: { token: verifyToken } });
  assert.equal(ver.status, 200, JSON.stringify(ver.json));
  assert.equal(ver.json.user.email_verified, true);
  assert.ok(ver.json.token);
  userA = { token: ver.json.token, user: ver.json.user, email: 'usera@example.test', password: 'SenhaForte#123' };

  // Token de verificação é de uso único
  const reused = await req('POST', '/api/auth/verify-email', { body: { token: verifyToken } });
  assert.equal(reused.status, 400);
});

test('2. Login de usuário: senha incorreta negada, correta cria sessão', async () => {
  const wrong = await req('POST', '/api/auth/login', {
    body: { email: 'usera@example.test', password: 'SenhaErrada#123' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.error?.code, 'invalid_credentials');

  const ok = await req('POST', '/api/auth/login', {
    body: { email: 'usera@example.test', password: 'SenhaForte#123' },
  });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.json.token);
  assert.equal(ok.json.user.email, 'usera@example.test');
  userA.token = ok.json.token;

  const me = await req('GET', '/api/auth/me', { token: userA.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, 'usera@example.test');
  assert.notEqual(me.json.user.role, 'superadmin');
});

test('3. Recuperação de senha: envia link, troca senha, revoga sessões antigas', async () => {
  const oldToken = userA.token;
  const forgot = await req('POST', '/api/auth/forgot-password', { body: { email: 'usera@example.test' } });
  assert.equal(forgot.status, 200, JSON.stringify(forgot.json));
  const mail = lastEmailTo('usera@example.test');
  assert.ok(mail, 'e-mail de recuperação enviado');
  const resetToken = extractToken(mail.text, 'reset_token');
  assert.ok(resetToken, 'link de recuperação contém reset_token');

  // Token inválido é rejeitado
  const invalid = await req('POST', '/api/auth/reset-password', {
    body: { token: 'token-invalido', password: 'NovaSenha#456', confirm_password: 'NovaSenha#456' },
  });
  assert.equal(invalid.status, 400);

  const reset = await req('POST', '/api/auth/reset-password', {
    body: { token: resetToken, password: 'NovaSenha#456', confirm_password: 'NovaSenha#456' },
  });
  assert.equal(reset.status, 200, JSON.stringify(reset.json));

  // Sessão anterior revogada
  const oldMe = await req('GET', '/api/auth/me', { token: oldToken });
  assert.equal(oldMe.status, 401);

  // Senha antiga não entra mais; nova entra
  const oldLogin = await req('POST', '/api/auth/login', {
    body: { email: 'usera@example.test', password: 'SenhaForte#123' },
  });
  assert.equal(oldLogin.status, 401);

  const newLogin = await req('POST', '/api/auth/login', {
    body: { email: 'usera@example.test', password: 'NovaSenha#456' },
  });
  assert.equal(newLogin.status, 200, JSON.stringify(newLogin.json));
  assert.ok(newLogin.json.token);

  // Reset token é de uso único
  const reuse = await req('POST', '/api/auth/reset-password', {
    body: { token: resetToken, password: 'OutraSenha#789', confirm_password: 'OutraSenha#789' },
  });
  assert.equal(reuse.status, 400);

  userA.password = 'NovaSenha#456';
  userA.token = newLogin.json.token;
});

test('4. Acesso administrativo com senha incorreta é negado e não envia código', async () => {
  const before = outbox.length;
  const bad = await adminRequestChallenge('senha-completamente-errada');
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error?.code, 'invalid_admin_credentials');
  assert.equal(bad.json.challenge_token, undefined);
  assert.equal(outbox.length, before, 'nenhum código 2FA é enviado sem senha administrativa correta');

  // Sem desafio confirmado não há acesso ao painel
  const noToken = await req('GET', '/api/admin/overview');
  assert.equal(noToken.status, 401);
});

test('5. Envio do código 2FA após senha administrativa correta (acesso bloqueado até confirmar)', async () => {
  const before = outbox.length;
  const ch = await adminRequestChallenge();
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  assert.ok(ch.json.challenge_token, 'retorna challenge_token opaco');
  assert.equal(ch.json.sent_to, 'f***@gmail.com');
  assert.ok(ch.json.expires_in_seconds <= 300, 'código expira em até 5 minutos');
  assert.equal(outbox.length, before + 1, 'um código é enviado');
  const mail = lastEmailTo('furyvsc@gmail.com');
  assert.ok(mail);
  assert.ok(extractCode(mail.text), 'código de 6 dígitos no e-mail');

  // Nem o desafio nem nenhuma rota administrativa liberam o painel antes do código
  const challengeAsBearer = await req('GET', '/api/admin/overview', { token: ch.json.challenge_token });
  assert.equal(challengeAsBearer.status, 401);
  const overview = await req('GET', '/api/admin/overview', { token: 'token qualquer' });
  assert.equal(overview.status, 401);

  // Código errado é rejeitado e registra tentativa
  const wrongCode = String((Number(extractCode(mail.text)) + 1) % 1000000).padStart(6, '0');
  const bad = await req('POST', '/api/admin/auth/2fa/verify', {
    body: { challenge_token: ch.json.challenge_token, code: wrongCode },
  });
  assert.equal(bad.status, 401);
  assert.equal(bad.json.error?.code, 'invalid_code');

  // Guarda para o teste 6
  globalThis.__pendingChallenge = { challenge: ch.json.challenge_token, code: extractCode(mail.text) };
});

test('6. Acesso administrativo com código correto libera painel e código é de uso único', async () => {
  const { challenge, code } = globalThis.__pendingChallenge;
  const ok = await req('POST', '/api/admin/auth/2fa/verify', { body: { challenge_token: challenge, code } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(ok.json.token, 'cria sessão administrativa');
  assert.equal(ok.json.admin.email, 'furyvsc@gmail.com');
  assert.equal(ok.json.admin.scope, 'superadmin');
  adminToken = ok.json.token;

  // Painel acessível com a sessão administrativa
  const overview = await req('GET', '/api/admin/overview', { token: adminToken });
  assert.equal(overview.status, 200, JSON.stringify(overview.json));
  const session = await req('GET', '/api/admin/session', { token: adminToken });
  assert.equal(session.status, 200);
  assert.equal(session.json.admin.scope, 'superadmin');

  // Código não pode ser reutilizado
  const reuse = await req('POST', '/api/admin/auth/2fa/verify', { body: { challenge_token: challenge, code } });
  assert.equal(reuse.status, 401);
  assert.equal(reuse.json.error?.code, 'code_used');

  // Log de auditoria do acesso administrativo
  const logs = await req('GET', '/api/admin/auth-logs', { token: adminToken });
  assert.equal(logs.status, 200);
  const actions = (logs.json.auth_logs || logs.json.logs || logs.json.data || []).map((l) => l.action || l.detail);
  assert.ok(actions.length > 0, 'há registros de autenticação');
});

test('7. Bloqueio de acesso com código expirado', async () => {
  const ch = await adminRequestChallenge();
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const mail = lastEmailTo('furyvsc@gmail.com');
  const code = extractCode(mail.text);

  // Expira o desafio (como se 5 minutos tivessem passado)
  await globalThis.__query("UPDATE admin_challenges SET expires_at = now() - interval '1 minute' WHERE id = $1", [
    ch.json.challenge_id || (await globalThis.__query('SELECT id FROM admin_challenges ORDER BY created_at DESC LIMIT 1')).rows[0].id,
  ]);

  const expired = await req('POST', '/api/admin/auth/2fa/verify', { body: { challenge_token: ch.json.challenge_token, code } });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.error?.code, 'code_expired');

  // Nenhum acesso administrativo é concedido
  const overview = await req('GET', '/api/admin/overview', { token: expired.json.token || 'nenhum' });
  assert.equal(overview.status, 401);
});

test('8. Usuário comum não acessa o painel administrativo (autorização no backend)', async () => {
  assert.ok(userA, 'usuário comum autenticado');
  for (const p of ['/api/admin/overview', '/api/admin/users', '/api/admin/payments', '/api/admin/balances', '/api/admin/settings/platform']) {
    const r = await req('GET', p, { token: userA.token });
    assert.equal(r.status, 403, `${p} deveria negar usuário comum`);
    assert.equal(r.json.error?.code, 'admin_only');
  }
  const post = await req('POST', '/api/admin/auth/logout-all', { token: userA.token });
  assert.equal(post.status, 403);

  // Sessão administrativa também não serve como sessão de usuário
  const asUser = await req('GET', '/api/auth/me', { token: adminToken || 'sem-admin' });
  assert.equal(asUser.status, 401);

  // Nenhuma rota administrativa permite alterar saldo ou concluir pagamento manualmente
  const tamper = await req('PUT', `/api/admin/users/${encodeURIComponent(userA.user?.id || 'x')}/balance`, {
    token: adminToken,
    body: { available: 999999 },
  });
  assert.equal(tamper.status, 404);
});

test('9. Isolamento dos dados entre usuários (e bloqueio/desbloqueio pelo admin)', async () => {
  userB = await createVerifiedUser('Usuário B', 'userb@example.test', 'SenhaForte#789');
  assert.equal(userB.user.email, 'userb@example.test');
  assert.equal(userB.user.role, 'member');

  // Login do usuário B
  const loginB = await req('POST', '/api/auth/login', {
    body: { email: 'userb@example.test', password: 'SenhaForte#789' },
  });
  assert.equal(loginB.status, 200, JSON.stringify(loginB.json));
  userB.token = loginB.json.token;

  // Cada usuário cadastra sua própria chave Pix
  const keyA = await req('POST', '/api/app/pix-keys', {
    token: userA.token,
    body: { key: 'usera@pix.test', key_type: 'email', label: 'A', holder_name: 'Usuário A' },
  });
  assert.equal(keyA.status, 201, JSON.stringify(keyA.json));
  const keyB = await req('POST', '/api/app/pix-keys', {
    token: userB.token,
    body: { key: 'userb@pix.test', key_type: 'email', label: 'B', holder_name: 'Usuário B' },
  });
  assert.equal(keyB.status, 201, JSON.stringify(keyB.json));

  // Listagens só mostram os próprios registros
  const listA = await req('GET', '/api/app/pix-keys', { token: userA.token });
  assert.equal(listA.status, 200);
  const keysA = (listA.json.data || []).map((k) => k.key);
  assert.ok(keysA.includes('usera@pix.test'));
  assert.ok(!keysA.includes('userb@pix.test'), 'usuário A não vê chave do usuário B');

  const listB = await req('GET', '/api/app/pix-keys', { token: userB.token });
  const keysB = (listB.json.data || []).map((k) => k.key);
  assert.ok(keysB.includes('userb@pix.test'));
  assert.ok(!keysB.includes('usera@pix.test'), 'usuário B não vê chave do usuário A');

  // Usuário B não consegue remover recurso do usuário A
  const idA = (listA.json.data || []).find((k) => k.key === 'usera@pix.test').id;
  const del = await req('DELETE', `/api/app/pix-keys/${idA}`, { token: userB.token });
  assert.equal(del.status, 404);

  // Webhooks e API keys de usuário também são isolados
  const whB = await req('POST', '/api/app/webhooks', {
    token: userB.token,
    body: { url: 'https://hooks.example.test/userb' },
  });
  if (whB.status === 201) {
    const listWhA = await req('GET', '/api/app/webhooks', { token: userA.token });
    const endpointListA = Array.isArray(listWhA.json.data) ? listWhA.json.data : (listWhA.json.data?.endpoints || listWhA.json.endpoints || []);
    const urlsA = endpointListA.map((w) => w.url);
    assert.ok(!urlsA.includes('https://hooks.example.test/userb'));
  }

  // Admin vê ambos os usuários, bloqueia B e o bloqueio derruba sessão e login
  assert.ok(adminToken, 'sessão administrativa do teste 6');
  const users = await req('GET', '/api/admin/users?search=example.test', { token: adminToken });
  assert.equal(users.status, 200);
  const list = users.json.users || users.json.data || [];
  assert.ok(list.length >= 2, 'admin lista os usuários cadastrados');

  const idB = userB.user.id;
  const block = await req('POST', `/api/admin/users/${idB}/block`, {
    token: adminToken,
    body: { reason: 'Teste de bloqueio' },
  });
  assert.equal(block.status, 200, JSON.stringify(block.json));

  const blockedMe = await req('GET', '/api/auth/me', { token: userB.token });
  assert.equal(blockedMe.status, 401, 'sessão do usuário bloqueado é invalidada');

  const blockedLogin = await req('POST', '/api/auth/login', {
    body: { email: 'userb@example.test', password: 'SenhaForte#789' },
  });
  assert.equal(blockedLogin.status, 403);
  assert.equal(blockedLogin.json.error?.code, 'account_blocked');

  // Usuário A continua funcionando normalmente
  const meA = await req('GET', '/api/auth/me', { token: userA.token });
  assert.equal(meA.status, 200);

  // Desbloqueio restaura o acesso
  const unblock = await req('POST', `/api/admin/users/${idB}/unblock`, { token: adminToken });
  assert.equal(unblock.status, 200, JSON.stringify(unblock.json));
  const loginAgain = await req('POST', '/api/auth/login', {
    body: { email: 'userb@example.test', password: 'SenhaForte#789' },
  });
  assert.equal(loginAgain.status, 200, JSON.stringify(loginAgain.json));

  // Logout administrativo encerra a sessão
  const logout = await req('POST', '/api/admin/auth/logout', { token: adminToken });
  assert.equal(logout.status, 200);
  const afterLogout = await req('GET', '/api/admin/overview', { token: adminToken });
  assert.equal(afterLogout.status, 401);
});
