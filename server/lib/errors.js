// Buffer em memória dos últimos erros internos (consumido apenas pelo Super Admin).
const MAX = 80;
const ring = [];

export function recordServerError({ method, path, code, status, message, stack }) {
  ring.push({
    at: new Date().toISOString(),
    method: method || null,
    path: path || null,
    code: code || 'internal_error',
    status: status || 500,
    message: message || 'Erro interno',
    stack: stack ? String(stack).split('\n').slice(0, 6).join('\n') : null,
  });
  if (ring.length > MAX) ring.splice(0, ring.length - MAX);
}

export function listServerErrors(limit = 50) {
  return ring.slice(-limit).reverse();
}
