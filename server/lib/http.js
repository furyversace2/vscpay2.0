export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, message, details) => new HttpError(400, code, message, details);
export const unauthorized = (code = 'unauthorized', message = 'Autenticação necessária.') =>
  new HttpError(401, code, message);
export const forbidden = (code = 'forbidden', message = 'Acesso negado.') =>
  new HttpError(403, code, message);
export const notFound = (code = 'not_found', message = 'Recurso não encontrado.') =>
  new HttpError(404, code, message);
export const conflict = (code, message, details) => new HttpError(409, code, message, details);
export const tooMany = (code = 'rate_limited', message = 'Muitas requisições.') =>
  new HttpError(429, code, message);
export const serviceUnavailable = (code, message, details) =>
  new HttpError(503, code, message, details);
export const unprocessable = (code, message, details) => new HttpError(422, code, message, details);

// Erro propagado pelo provedor financeiro (HTTP real, não simulado).
export class ProviderError extends Error {
  constructor(message, { status, code, provider, raw } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider || 'provider';
    this.status = status || 502;
    this.code = code || 'provider_error';
    this.raw = raw;
  }
}

export function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details ?? null },
    });
  }
  if (err instanceof ProviderError) {
    return res.status(502).json({
      error: {
        code: err.code,
        message: err.message,
        provider: err.provider,
        provider_status: err.status ?? null,
      },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'invalid_json', message: 'JSON inválido no corpo da requisição.' } });
  }
  console.error('[vscpay:error]', err?.stack || err);
  try {
    const { recordServerError } = await import('./errors.js');
    recordServerError({
      method: req.method,
      path: req.originalUrl,
      status: 500,
      message: err?.message || String(err),
      stack: err?.stack,
    });
  } catch {
    /* ring buffer é opcional */
  }
  return res.status(500).json({
    error: { code: 'internal_error', message: 'Erro interno inesperado.' },
  });
}

export function toJsonSafe(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = toJsonSafe(v);
    return out;
  }
  return value;
}
