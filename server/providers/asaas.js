import { ProviderError } from '../lib/http.js';
import { sha256Hex, timingSafeEqualStr } from '../lib/crypto.js';

const BASES = {
  production: 'https://api.asaas.com/v3',
  sandbox: 'https://api-sandbox.asaas.com/v3',
};

const PIX_KEY_TYPES = {
  cpf: 'CPF',
  cnpj: 'CNPJ',
  email: 'EMAIL',
  phone: 'PHONE',
  evp: 'EVP',
  random: 'EVP',
};

function centsToReais(cents) {
  return Math.round(cents) / 100;
}

function reaisToCents(value) {
  return Math.round(Number(value) * 100);
}

/**
 * Adaptador Asaas (API REST v3 real — https://docs.asaas.com/).
 * Todas as operações são requisições HTTP reais; não existe simulação.
 */
export class AsaasProvider {
  constructor({ apiKey, webhookToken, environment = 'sandbox', baseUrl = null }) {
    this.name = 'asaas';
    this.apiKey = apiKey;
    this.webhookToken = webhookToken;
    this.environment = environment;
    this.baseUrl = (baseUrl || BASES[environment] || BASES.sandbox).replace(/\/$/, '');
  }

  async request(method, path, { body, query } = {}) {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
      }
    }
    const response = await fetch(url, {
      method,
      headers: {
        access_token: this.apiKey,
        'Content-Type': 'application/json',
        'User-Agent': 'VSCPAY/1.0',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    }).catch((err) => {
      throw new ProviderError(`Falha de rede ao contatar o provedor: ${err.message}`, {
        code: 'provider_unreachable',
        provider: this.name,
        status: 504,
      });
    });

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }

    if (!response.ok) {
      const providerMessage =
        data?.errors?.[0]?.description || data?.message || `HTTP ${response.status}`;
      throw new ProviderError(`Provedor rejeitou a operação: ${providerMessage}`, {
        code: 'provider_rejected',
        provider: this.name,
        status: response.status,
        raw: data,
      });
    }
    return data;
  }

  async createCustomer({ name, cpfCnpj, email, mobilePhone, externalReference }) {
    const payload = { name, externalReference };
    if (cpfCnpj) payload.cpfCnpj = cpfCnpj.replace(/\D/g, '');
    if (email) payload.email = email;
    if (mobilePhone) payload.mobilePhone = mobilePhone;
    const data = await this.request('POST', '/customers', { body: payload });
    return { id: data.id, raw: data };
  }

  async createCharge({ amountCents, description, externalReference, customerId, dueDate }) {
    const payment = await this.request('POST', '/payments', {
      body: {
        customer: customerId,
        billingType: 'PIX',
        value: centsToReais(amountCents),
        dueDate: dueDate || new Date().toISOString().slice(0, 10),
        description: description || undefined,
        externalReference: externalReference || undefined,
      },
    });

    const qr = await this.request('GET', `/payments/${payment.id}/pixQrCode`);
    return {
      providerPaymentId: payment.id,
      status: 'pending',
      pixCode: qr?.payload || null,
      qrImageBase64: qr?.encodedImage || null,
      qrImageMime: 'image/png',
      expiresAt: qr?.expirationDate ? new Date(qr.expirationDate).toISOString() : null,
      raw: { payment, qr },
    };
  }

  mapPaymentStatus(status) {
    switch (status) {
      case 'RECEIVED':
      case 'CONFIRMED':
        return 'paid';
      case 'OVERDUE':
      case 'EXPIRED':
        return 'expired';
      case 'CANCELLED':
      case 'REFUNDED':
        return 'cancelled';
      case 'PENDING':
      case 'AWAITING_RISK_ANALYSIS':
        return 'pending';
      default:
        return 'pending';
    }
  }

  async getCharge(providerPaymentId) {
    const payment = await this.request('GET', `/payments/${providerPaymentId}`);
    return {
      status: this.mapPaymentStatus(payment.status),
      amountCents: payment.value !== undefined ? reaisToCents(payment.value) : null,
      paidAt: payment.paymentDate || payment.confirmedDate || null,
      raw: payment,
    };
  }

  async getBalance() {
    const data = await this.request('GET', '/finance/balance');
    return { availableCents: reaisToCents(data.balance ?? 0), raw: data };
  }

  async createTransfer({
    amountCents,
    pixKey,
    pixKeyType,
    holderName,
    holderDocument,
    description,
    externalReference,
  }) {
    const payload = {
      value: centsToReais(amountCents),
      pixAddressKey: pixKey,
      description: description || undefined,
      externalReference: externalReference || undefined,
    };
    const mappedType = PIX_KEY_TYPES[String(pixKeyType || '').toLowerCase()];
    if (mappedType) payload.pixAddressKeyType = mappedType;
    if (holderName) payload.name = holderName;
    if (holderDocument) payload.cpfCnpj = holderDocument.replace(/\D/g, '');

    const transfer = await this.request('POST', '/transfers', { body: payload });
    return {
      providerTransferId: transfer.id,
      status: this.mapTransferStatus(transfer.status),
      raw: transfer,
    };
  }

  mapTransferStatus(status) {
    switch (status) {
      case 'DONE':
        return 'completed';
      case 'FAILED':
      case 'CANCELLED':
        return 'failed';
      case 'PENDING':
      case 'BANK_PROCESSING':
      case 'AWAITING_CRITICAL_ACTION_AUTHORIZATION':
      default:
        return 'processing';
    }
  }

  async getTransfer(providerTransferId) {
    const transfer = await this.request('GET', `/transfers/${providerTransferId}`);
    return { status: this.mapTransferStatus(transfer.status), raw: transfer };
  }

  /**
   * Valida e normaliza o webhook recebido do provedor.
   * O token é enviado pelo Asaas no header `asaas-access-token`.
   */
  verifyAndParseWebhook({ headers, body }) {
    const token = headers?.['asaas-access-token'];
    if (!this.webhookToken) {
      throw new ProviderError('Token de webhook do provedor não configurado.', {
        code: 'provider_webhook_unconfigured',
        provider: this.name,
      });
    }
    if (!timingSafeEqualStr(token, this.webhookToken)) {
      throw new ProviderError('Assinatura de webhook do provedor inválida.', {
        code: 'invalid_provider_signature',
        provider: this.name,
        status: 401,
      });
    }

    const eventType = body?.event || 'unknown';
    const eventId = body?.id ? String(body.id) : sha256Hex(JSON.stringify(body ?? {}));
    const parsed = { eventId, eventType, type: 'ignored', providerPaymentId: null, providerTransferId: null };

    if (['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(eventType)) {
      parsed.type = 'payment.paid';
      parsed.providerPaymentId = body?.payment?.id || null;
    } else if (['PAYMENT_OVERDUE', 'PAYMENT_EXPIRED'].includes(eventType)) {
      parsed.type = 'payment.expired';
      parsed.providerPaymentId = body?.payment?.id || null;
    } else if (eventType === 'TRANSFER_DONE') {
      parsed.type = 'transfer.completed';
      parsed.providerTransferId = body?.transfer?.id || null;
    } else if (['TRANSFER_FAILED', 'TRANSFER_CANCELLED'].includes(eventType)) {
      parsed.type = 'transfer.failed';
      parsed.providerTransferId = body?.transfer?.id || null;
    }
    return parsed;
  }
}
