/**
 * Regressão do fluxo financeiro da VSCPAY.
 * Usa PGlite em memória e intercepta o transporte HTTP (fetch) para a API Asaas,
 * exercitando o adaptador real de provedor e o pipeline completo:
 * bootstrap -> API key assinada -> cobrança Pix -> webhook do provedor -> saldo ->
 * saque -> confirmação de transferência -> idempotência e validações de segurança.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vscpay-test-'));
process.env.VSCPAY_DATA_DIR = tmpDir;
process.env.PGLITE_DIR = 'memory://';
process.env.NODE_ENV = 'test';
process.env.APP_SECRET = crypto.randomBytes(32).toString('base64');
process.env.APP_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
process.env.ALLOW_REGISTRATION = 'false';
delete process.env.DATABASE_URL;
delete process.env.ASAAS_API_KEY;
delete process.env.ASAAS_WEBHOOK_TOKEN;

const state = {
  paymentValue: 0,
  paymentStatus: 'PENDING',
  transferStatus: 'PENDING',
  transferCalls: 0,
  customerCalls: 0,
  paymentCalls: 0,
  webhookDeliveries: [],
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const realFetch = globalThis.fetch.bind(globalThis);

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  const method = (init.method || 'GET').toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null;

  if (u.hostname.endsWith('asaas.com')) {
    const p = u.pathname.replace(/^\/v3/, '');
    if (method === 'POST' && p === '/customers') {
      state.customerCalls += 1;
      return jsonRes({ id: 'cus_test_1', name: body.name });
    }
    if (method === 'POST' && p === '/payments') {
      state.paymentCalls += 1;
      state.paymentValue = body.value;
      state.paymentStatus = 'PENDING';
      return jsonRes({ id: 'pay_test_1', status: 'PENDING', value: body.value });
    }
    if (method === 'GET' && p === '/payments/pay_test_1/pixQrCode') {
      return jsonRes({
        payload: '00020126360014BR.GOV.BCB.PIX0114+5511999999999520400005303986540510.005802BR5913VSCPAY TEST6009SAO PAULO62070503***6304ABCD',
        encodedImage: null,
        expirationDate: new Date(Date.now() + 3600_000).toISOString(),
      });
    }
    if (method === 'GET' && p === '/payments/pay_test_1') {
      return jsonRes({
        id: 'pay_test_1',
        status: state.paymentStatus,
        value: state.paymentValue,
        paymentDate: state.paymentStatus === 'RECEIVED' ? new Date().toISOString() : null,
      });
    }
    if (method === 'POST' && p === '/transfers') {
      state.transferCalls += 1;
      return jsonRes({ id: 'tr_test_1', status: 'PENDING' });
    }
    if (method === 'GET' && p === '/transfers/tr_test_1') {
      return jsonRes({ id: 'tr_test_1', status: state.transferStatus });
    }
    if (method === 'GET' && p === '/finance/balance') {
      return jsonRes({ balance: 125.5 });
    }
    throw new Error(`Asaas mock sem rota: ${method} ${u.pathname}`);
  }

  if (u.hostname === 'hooks.example.test') {
    state.webhookDeliveries.push({
      url: String(url),
      headers: init.headers || {},
      body: JSON.parse(init.body || '{}'),
    });
    return new Response('ok', { status: 200 });
  }

  // Chamadas ao próprio servidor de teste seguem para a rede real.
  return realFetch(url, init);
};

let server;
let baseUrl;
let db;
let ownerToken;
let keyId;
let apiSecret;
let webhookSecret;
let paymentId;

const owner = { email: 'owner@vscpay.test', password: 'senha-forte-123', name: 'Owner' };

async function call(method, route, { token, headers = {}, body } = {}) {
  const h = { ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: h,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
}

function signedApiCall(method, route, body, { idempotencyKey, badSecret = false } = {}) {
  const raw = body !== undefined ? JSON.stringify(body) : '';
  const t = Math.floor(Date.now() / 1000);
  const secret = badSecret ? 'vsc_sk_errado' : apiSecret;
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${method}.${route}.${raw}`).digest('hex');
  const headers = { 'x-api-key': keyId, 'x-vsc-signature': `t=${t},v1=${v1}` };
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  return call(method, route, { headers, body });
}

before(async () => {
  const { initDb } = await import('../server/db/index.js');
  const { createApp } = await import('../server/app.js');
  db = await initDb();
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '0.0.0.0', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  try {
    const { closeDb } = await import('../server/db/index.js');
    await closeDb();
  } catch {
    /* ignore */
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('healthcheck e bootstrap privado do proprietário', async () => {
  const health = await call('GET', '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const apiHealth = await call('GET', '/api/health');
  assert.equal(apiHealth.status, 200);
  assert.equal(apiHealth.data.ok, true);

  const status = await call('GET', '/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.needs_bootstrap, true);

  const reg = await call('POST', '/api/auth/register', { body: owner });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.role, 'owner');
  ownerToken = reg.data.token;

  const second = await call('POST', '/api/auth/register', {
    body: { email: 'outro@vscpay.test', password: 'senha-forte-456', name: 'Outro' },
  });
  assert.equal(second.status, 403, 'cadastro deve ser fechado para não-proprietários');

  const me = await call('GET', '/api/auth/me', { token: ownerToken });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, owner.email);
});

test('configuração do provedor, API key e webhook de saída', async () => {
  const provider = await call('PUT', '/api/app/settings/provider', {
    token: ownerToken,
    body: {
      provider: 'asaas',
      asaas: { api_key: 'asaas_test_key_123', webhook_token: 'wh_inbound_secret', environment: 'sandbox' },
    },
  });
  assert.equal(provider.status, 200);
  assert.equal(provider.data.data.configured, true);
  assert.equal(JSON.stringify(provider.data).includes('asaas_test_key_123'), false, 'credencial nunca deve ser exposta');

  const key = await call('POST', '/api/app/api-keys', {
    token: ownerToken,
    body: { name: 'onionbot', require_signature: true },
  });
  assert.equal(key.status, 201);
  keyId = key.data.data.key_id;
  apiSecret = key.data.data.api_secret;
  assert.ok(keyId && apiSecret);

  const listed = await call('GET', '/api/app/api-keys', { token: ownerToken });
  assert.equal(JSON.stringify(listed.data).includes(apiSecret), false, 'secret não deve voltar na listagem');

  const hook = await call('POST', '/api/app/webhooks', {
    token: ownerToken,
    body: { url: 'https://hooks.example.test/vscpay', events: ['payment.paid', 'withdrawal.completed'] },
  });
  assert.equal(hook.status, 201);
  webhookSecret = hook.data.data.secret;

  // Sem provedor configurado o erro seria 503; aqui já está configurado.
  const overview = await call('GET', '/api/app/overview', { token: ownerToken });
  assert.equal(overview.status, 200);
  assert.equal(overview.data.provider.configured, true);
});

test('API v1 exige autenticação e assinatura válidas', async () => {
  const anon = await call('POST', '/api/v1/payments', { body: { amount_cents: 10000 } });
  assert.equal(anon.status, 401);

  const badSig = await signedApiCall('POST', '/api/v1/payments', { amount_cents: 10000 }, { badSecret: true });
  assert.equal(badSig.status, 401);
  assert.equal(badSig.data.error.code, 'invalid_signature');
});

test('criação de cobrança Pix com idempotência e QR/copia-e-cola', async () => {
  const payload = {
    amount_cents: 10000,
    description: 'Pedido 123',
    external_id: 'pedido-123',
    payer: { name: 'Cliente Teste', cpf: '123.456.789-09' },
  };
  const created = await signedApiCall('POST', '/api/v1/payments', payload, { idempotencyKey: 'idem-pay-1' });
  assert.equal(created.status, 201);
  const data = created.data.data;
  paymentId = data.id;
  assert.equal(data.status, 'pending');
  assert.equal(data.amount_cents, 10000);
  assert.ok(data.pix.copia_e_cola.startsWith('000201'));
  assert.equal(data.provider, 'asaas');
  assert.equal(state.paymentCalls, 1);

  // Replay da mesma Idempotency-Key não cria nova cobrança
  const replay = await signedApiCall('POST', '/api/v1/payments', payload, { idempotencyKey: 'idem-pay-1' });
  assert.equal(replay.status, 201);
  assert.equal(replay.data.data.id, paymentId);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(state.paymentCalls, 1);

  // external_id repetido com o mesmo valor devolve a mesma cobrança (sem chamar o provedor)
  const sameExternal = await signedApiCall('POST', '/api/v1/payments', payload);
  assert.equal(sameExternal.status, 200);
  assert.equal(sameExternal.data.data.id, paymentId);
  assert.equal(state.paymentCalls, 1);

  // external_id repetido com outro valor é conflito
  const conflictExt = await signedApiCall('POST', '/api/v1/payments', { ...payload, amount_cents: 20000 });
  assert.equal(conflictExt.status, 409);

  const balancePending = await signedApiCall('GET', '/api/v1/balance');
  assert.equal(balancePending.status, 200);
  assert.equal(balancePending.data.data.available_cents, 0);
  assert.equal(balancePending.data.data.pending_cents, 10000);
});

test('webhook do provedor confirma pagamento, credita saldo e dispara webhook assinado', async () => {
  const body = {
    id: 'evt_paid_1',
    event: 'PAYMENT_RECEIVED',
    payment: { id: 'pay_test_1', paymentDate: new Date().toISOString() },
  };

  const invalid = await call('POST', '/webhooks/provider/asaas', {
    headers: { 'asaas-access-token': 'token-errado' },
    body,
  });
  assert.equal(invalid.status, 401);

  state.paymentStatus = 'RECEIVED';
  const received = await call('POST', '/webhooks/provider/asaas', {
    headers: { 'asaas-access-token': 'wh_inbound_secret' },
    body,
  });
  assert.equal(received.status, 200);
  assert.equal(received.data.action, 'payment.paid');
  assert.equal(received.data.changed, true);

  // Reentrega do mesmo evento é deduplicada e não credita duas vezes
  const duplicate = await call('POST', '/webhooks/provider/asaas', {
    headers: { 'asaas-access-token': 'wh_inbound_secret' },
    body,
  });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.duplicate, true);

  const balance = await signedApiCall('GET', '/api/v1/balance');
  assert.equal(balance.data.data.available_cents, 10000);
  assert.equal(balance.data.data.pending_cents, 0);
  assert.equal(balance.data.data.total_received_cents, 10000);
  assert.equal(balance.data.data.transactions_count, 1);

  const payment = await signedApiCall('GET', `/api/v1/payments/${paymentId}`);
  assert.equal(payment.status, 200);
  assert.equal(payment.data.data.status, 'paid');
  assert.ok(payment.data.data.paid_at);

  // Webhook de saída entregue com assinatura HMAC válida
  const delivery = state.webhookDeliveries.find((d) => d.body?.event === 'payment.paid');
  assert.ok(delivery, 'webhook payment.paid deve ter sido entregue');
  assert.equal(delivery.body.data.payment_id, paymentId);
  const sigHeader = delivery.headers['X-VSC-Signature'] || delivery.headers['x-vsc-signature'];
  assert.ok(sigHeader, 'webhook deve conter assinatura');
  const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.trim().split('=')));
  const rawBody = JSON.stringify(delivery.body);
  const expected = crypto.createHmac('sha256', webhookSecret).update(`${parts.t}.${rawBody}`).digest('hex');
  assert.equal(parts.v1, expected, 'assinatura do webhook de saída deve conferir');
});

test('saque Pix real: reserva, confirmação de transferência e validações', async () => {
  // sem assinatura o saque não é aceito
  const unsigned = await call('POST', '/api/v1/withdrawals', { body: { amount_cents: 4000 } });
  assert.equal(unsigned.status, 401);

  const insufficient = await signedApiCall('POST', '/api/v1/withdrawals', {
    amount_cents: 999999,
    pix_key: 'chave@example.com',
    pix_key_type: 'email',
  });
  assert.equal(insufficient.status, 400);
  assert.equal(insufficient.data.error.code, 'insufficient_funds');

  const requested = await signedApiCall(
    'POST',
    '/api/v1/withdrawals',
    { amount_cents: 4000, pix_key: 'chave@example.com', pix_key_type: 'email', holder_name: 'Owner' },
    { idempotencyKey: 'idem-wd-1' },
  );
  assert.equal(requested.status, 201);
  const withdrawalId = requested.data.data.id;
  assert.equal(requested.data.data.status, 'processing');
  assert.equal(state.transferCalls, 1);

  // Replay idempotente não cria segunda transferência
  const replay = await signedApiCall(
    'POST',
    '/api/v1/withdrawals',
    { amount_cents: 4000, pix_key: 'chave@example.com', pix_key_type: 'email', holder_name: 'Owner' },
    { idempotencyKey: 'idem-wd-1' },
  );
  assert.equal(replay.data.data.id, withdrawalId);
  assert.equal(state.transferCalls, 1);

  let balance = await signedApiCall('GET', '/api/v1/balance');
  assert.equal(balance.data.data.available_cents, 6000);
  assert.equal(balance.data.data.pending_withdrawals_cents, 4000);

  // Confirmação real da transferência via webhook do provedor
  state.transferStatus = 'DONE';
  const done = await call('POST', '/webhooks/provider/asaas', {
    headers: { 'asaas-access-token': 'wh_inbound_secret' },
    body: { id: 'evt_tr_1', event: 'TRANSFER_DONE', transfer: { id: 'tr_test_1' } },
  });
  assert.equal(done.status, 200);
  assert.equal(done.data.action, 'transfer.completed');
  assert.equal(done.data.changed, true);

  balance = await signedApiCall('GET', '/api/v1/balance');
  assert.equal(balance.data.data.available_cents, 6000);
  assert.equal(balance.data.data.pending_withdrawals_cents, 0);
  assert.equal(balance.data.data.total_withdrawn_cents, 4000);

  const wd = await call('GET', `/api/app/withdrawals/${withdrawalId}`, { token: ownerToken });
  assert.equal(wd.status, 200);
  assert.equal(wd.data.data.status, 'completed');

  const delivery = state.webhookDeliveries.find((d) => d.body?.event === 'withdrawal.completed');
  assert.ok(delivery, 'webhook withdrawal.completed deve ter sido entregue');
});

test('transações, documentação OpenAPI e Swagger', async () => {
  const txs = await signedApiCall('GET', '/api/v1/transactions');
  assert.equal(txs.status, 200);
  const types = txs.data.data.map((t) => `${t.type}:${t.direction}`);
  assert.ok(types.includes('payment:in'));
  assert.ok(types.includes('withdrawal:out'));

  const spec = await call('GET', '/api/openapi.json');
  assert.equal(spec.status, 200);
  assert.ok(String(spec.data.servers?.[0]?.url || '').endsWith('/api/v1'), 'servers deve apontar para /api/v1');
  for (const p of ['/payments', '/payments/{id}', '/balance', '/withdrawals', '/transactions']) {
    assert.ok(spec.data.paths[p], `OpenAPI deve documentar ${p}`);
  }

  const docs = await fetch(`${baseUrl}/docs`);
  assert.equal(docs.status, 200);
  const html = await docs.text();
  assert.ok(html.includes('swagger') || html.includes('Swagger'));

  const audit = await call('GET', '/api/app/audit-logs', { token: ownerToken });
  assert.equal(audit.status, 200);
  assert.ok(audit.data.data.length > 0);
});
