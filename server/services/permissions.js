import { forbidden } from '../lib/http.js';

export const PERMISSION_KEYS = [
  'can_create_payments',
  'can_request_withdrawals',
  'can_manage_api_keys',
  'can_manage_webhooks',
];

const DEFAULTS = Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true]));

export function serializePermissions(user) {
  const raw = user?.permissions && typeof user.permissions === 'object' ? user.permissions : {};
  const out = {};
  for (const k of PERMISSION_KEYS) out[k] = typeof raw[k] === 'boolean' ? raw[k] : DEFAULTS[k];
  return out;
}

export function hasPermission(user, key) {
  return serializePermissions(user)[key] !== false;
}

export function assertPermission(user, key) {
  if (!hasPermission(user, key)) {
    throw forbidden('permission_denied', 'Esta ação não está habilitada para a sua conta pelo administrador.');
  }
}

export function sanitizePermissionPatch(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = {};
  for (const k of PERMISSION_KEYS) {
    if (typeof patch[k] === 'boolean') out[k] = patch[k];
  }
  return out;
}
