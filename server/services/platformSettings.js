import { config } from '../config.js';
import { query } from '../db/index.js';
import { badRequest } from '../lib/http.js';
import { setSetting } from './settings.js';

const DEFAULTS = {
  registration_open: true,
  maintenance_mode: false,
  platform_name: 'VSCPAY',
};

export async function getPlatformSettings() {
  const res = await query("SELECT key, value FROM settings WHERE key LIKE 'platform.%'");
  const out = { ...DEFAULTS };
  for (const row of res.rows) {
    const name = row.key.slice('platform.'.length);
    if (!(name in DEFAULTS)) continue;
    try {
      out[name] = JSON.parse(row.value);
    } catch {
      out[name] = row.value;
    }
  }
  return out;
}

export async function updatePlatformSettings(patch = {}) {
  const updated = {};
  if (patch.registration_open !== undefined) {
    if (typeof patch.registration_open !== 'boolean') throw badRequest('invalid_setting', 'registration_open deve ser booleano.');
    await setSetting('platform.registration_open', JSON.stringify(patch.registration_open));
    updated.registration_open = patch.registration_open;
  }
  if (patch.maintenance_mode !== undefined) {
    if (typeof patch.maintenance_mode !== 'boolean') throw badRequest('invalid_setting', 'maintenance_mode deve ser booleano.');
    await setSetting('platform.maintenance_mode', JSON.stringify(patch.maintenance_mode));
    updated.maintenance_mode = patch.maintenance_mode;
  }
  if (patch.platform_name !== undefined) {
    const name = String(patch.platform_name).trim().slice(0, 40);
    if (name.length < 2) throw badRequest('invalid_setting', 'platform_name inválido.');
    await setSetting('platform.platform_name', JSON.stringify(name));
    updated.platform_name = name;
  }
  return updated;
}

/** Cadastro efetivamente aberto: env ALLOW_REGISTRATION=false sempre fecha; senão vale o painel. */
export async function registrationOpen() {
  if (!config.allowRegistration) return false;
  const s = await getPlatformSettings();
  return s.registration_open !== false;
}
