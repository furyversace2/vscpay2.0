import { query } from '../db/index.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { config } from '../config.js';

export async function getSetting(key) {
  const res = await query('SELECT value FROM settings WHERE key = $1', [key]);
  return res.rows[0]?.value ?? null;
}

export async function setSetting(key, value) {
  await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value],
  );
}

/**
 * Configuração do provedor financeiro: valores de env têm precedência sobre os
 * salvos no banco (criptografados com AES-256-GCM).
 * Formato: { provider: 'asaas', asaas: { api_key, webhook_token, environment, base_url } }
 */
export async function getProviderConfig() {
  const raw = await getSetting('provider_config');
  let stored = {};
  if (raw) {
    try {
      stored = JSON.parse(decrypt(raw));
    } catch {
      stored = {};
    }
  }

  const asaasStored = stored.asaas || {};
  const asaas = {
    api_key: process.env.ASAAS_API_KEY || asaasStored.api_key || null,
    webhook_token: process.env.ASAAS_WEBHOOK_TOKEN || asaasStored.webhook_token || null,
    environment:
      process.env.ASAAS_ENV ||
      asaasStored.environment ||
      (process.env.NODE_ENV === 'production' ? 'production' : 'sandbox'),
    base_url: process.env.ASAAS_BASE_URL || asaasStored.base_url || null,
  };

  return {
    provider: process.env.VSCPAY_PROVIDER || stored.provider || 'asaas',
    asaas,
  };
}

export async function saveProviderConfig(patch) {
  const current = await getProviderConfig();
  const next = {
    provider: patch.provider || current.provider,
    asaas: {
      api_key: patch.asaas?.api_key ?? (await storedRaw()).asaas?.api_key ?? current.asaas.api_key,
      webhook_token:
        patch.asaas?.webhook_token ?? (await storedRaw()).asaas?.webhook_token ?? current.asaas.webhook_token,
      environment:
        patch.asaas?.environment ?? (await storedRaw()).asaas?.environment ?? current.asaas.environment,
      base_url: patch.asaas?.base_url ?? (await storedRaw()).asaas?.base_url ?? current.asaas.base_url,
    },
  };
  await setSetting('provider_config', encrypt(JSON.stringify(next)));
  return next;
}

async function storedRaw() {
  const raw = await getSetting('provider_config');
  if (!raw) return {};
  try {
    return JSON.parse(decrypt(raw)) || {};
  } catch {
    return {};
  }
}

/** Nunca retorna segredos: apenas o estado de configuração para o dashboard. */
export async function getProviderStatus() {
  const cfg = await getProviderConfig();
  const a = cfg.asaas;
  return {
    provider: cfg.provider,
    configured: Boolean(a.api_key && a.webhook_token),
    has_api_key: Boolean(a.api_key),
    has_webhook_token: Boolean(a.webhook_token),
    environment: a.environment,
    base_url: a.base_url || null,
    webhook_path: '/webhooks/provider/asaas',
    source: {
      api_key: process.env.ASAAS_API_KEY ? 'env' : a.api_key ? 'database' : 'missing',
      webhook_token: process.env.ASAAS_WEBHOOK_TOKEN ? 'env' : a.webhook_token ? 'database' : 'missing',
    },
    notes:
      'As credenciais são armazenadas criptografadas e nunca são devolvidas ao frontend. ' +
      'Variáveis de ambiente (ASAAS_API_KEY, ASAAS_WEBHOOK_TOKEN) têm precedência.',
    docs_url: 'https://docs.asaas.com/',
  };
}

export function publicBaseUrl(req) {
  if (config.publicUrl) return config.publicUrl.replace(/\/$/, '');
  const proto = req?.headers?.['x-forwarded-proto'] || req?.protocol || 'http';
  const host = req?.headers?.['x-forwarded-host'] || req?.headers?.host || `localhost:${config.port}`;
  return `${proto}://${host}`;
}
