import { AsaasProvider } from './asaas.js';
import { getProviderConfig } from '../services/settings.js';
import { serviceUnavailable } from '../lib/http.js';

/**
 * Registro modular de provedores financeiros.
 * Para adicionar outro provedor (ex.: Efí/Gerencianet, Mercado Pago, Stark Bank),
 * implemente as mesmas operações e registre aqui:
 *   createCharge, getCharge, getBalance, createTransfer, getTransfer,
 *   createCustomer, verifyAndParseWebhook.
 */
export const PROVIDERS = {
  asaas: (cfg) =>
    new AsaasProvider({
      apiKey: cfg.api_key,
      webhookToken: cfg.webhook_token,
      environment: cfg.environment,
      baseUrl: cfg.base_url,
    }),
};

export const SUPPORTED_PROVIDERS = Object.keys(PROVIDERS);

export async function getActiveProvider({ requireConfigured = true } = {}) {
  const cfg = await getProviderConfig();
  const providerName = cfg.provider;
  const factory = PROVIDERS[providerName];
  if (!factory) {
    throw serviceUnavailable(
      'provider_unsupported',
      `Provedor financeiro "${providerName}" não suportado. Suportados: ${SUPPORTED_PROVIDERS.join(', ')}.`,
    );
  }
  const providerCfg = cfg[providerName] || {};
  if (requireConfigured && (!providerCfg.api_key || !providerCfg.webhook_token)) {
    const missing = [];
    if (!providerCfg.api_key) missing.push(`${providerName.toUpperCase()}_API_KEY`);
    if (!providerCfg.webhook_token) missing.push(`${providerName.toUpperCase()}_WEBHOOK_TOKEN`);
    throw serviceUnavailable(
      'provider_not_configured',
      `Provedor de pagamentos não configurado. Configure as credenciais (${missing.join(', ')}) em Settings → Environment variables ou no painel de Configurações.`,
      { provider: providerName, missing },
    );
  }
  return { provider: factory(providerCfg), name: providerName, config: providerCfg };
}

/** Instância para validar webhooks mesmo quando só o token está configurado. */
export async function getProviderForWebhook(providerName) {
  const cfg = await getProviderConfig();
  if (cfg.provider !== providerName) {
    throw serviceUnavailable('provider_mismatch', `Webhook de provedor não ativo: ${providerName}.`);
  }
  const providerCfg = cfg[providerName] || {};
  if (!providerCfg.webhook_token) {
    throw serviceUnavailable(
      'provider_webhook_unconfigured',
      `Token de webhook não configurado para ${providerName}.`,
    );
  }
  // Para validar o webhook só precisamos do token; a api_key pode estar ausente.
  return PROVIDERS[providerName]({ ...providerCfg, api_key: providerCfg.api_key || 'unset' });
}
