import { config } from '../config.js';
import { serviceUnavailable } from '../lib/http.js';

function baseUrl() {
  return String(config.supabaseUrl || '').replace(/\/+$/, '');
}

async function supaRequest(path, { method = 'POST', body, token, apiKey } = {}) {
  if (!config.supabaseUrl || !config.supabaseAnonKey) {
    throw serviceUnavailable('supabase_not_configured', 'Supabase Auth não está configurado (SUPABASE_URL / SUPABASE_ANON_KEY).');
  }
  let res;
  try {
    res = await fetch(`${baseUrl()}/auth/v1${path}`, {
      method,
      headers: {
        apikey: apiKey || config.supabaseAnonKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    console.error('[vscpay:supabase] falha de rede', err?.message || err);
    throw serviceUnavailable('supabase_unavailable', 'Não foi possível conectar ao Supabase Auth.');
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

export async function supaSignUp({ email, password, name }) {
  const r = await supaRequest('/signup', { body: { email, password, data: { name: name || '' } } });
  return r;
}

export async function supaSignIn({ email, password }) {
  return supaRequest('/token?grant_type=password', { body: { email, password } });
}

export async function supaRecover(email, redirectTo) {
  return supaRequest('/recover', { body: { email, redirect_to: redirectTo } });
}

export async function supaGetUser(accessToken) {
  return supaRequest('/user', { method: 'GET', token: accessToken });
}

export async function supaUpdatePassword(accessToken, password) {
  return supaRequest('/user', { method: 'PUT', token: accessToken, body: { password } });
}

export async function supaSignOut(accessToken) {
  return supaRequest('/logout', { method: 'POST', token: accessToken }).catch(() => null);
}

export function supabaseErrorCode(status, data) {
  const msg = String(data?.msg || data?.message || data?.error_description || data?.error || '').toLowerCase();
  if (status === 429) return 'too_many_attempts';
  if (msg.includes('already registered') || msg.includes('already exists') || msg.includes('user already')) return 'email_in_use';
  if (msg.includes('invalid login') || msg.includes('invalid credentials')) return 'invalid_credentials';
  if (msg.includes('email not confirmed')) return 'email_not_verified';
  if (msg.includes('weak') || msg.includes('password should')) return 'weak_password';
  if (msg.includes('invalid') && msg.includes('email')) return 'invalid_email';
  return 'supabase_error';
}
