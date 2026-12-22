import crypto from 'node:crypto';
import { config, encryptionKeyBuffer } from '../config.js';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function hmacHex(secret, data) {
  const h = crypto.createHmac('sha256', String(secret));
  h.update(typeof data === 'string' || Buffer.isBuffer(data) ? data : String(data));
  return h.digest('hex');
}

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a ?? ''));
  const bufB = Buffer.from(String(b ?? ''));
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// AES-256-GCM para credenciais de provedor, secrets de webhook e API secrets.
export function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKeyBuffer(), iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${b64url(iv)}.${b64url(tag)}.${b64url(enc)}`;
}

export function decrypt(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('v1.')) {
    throw new Error('encrypted_payload_invalid');
  }
  const [, ivB64, tagB64, dataB64] = payload.split('.');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    encryptionKeyBuffer(),
    Buffer.from(ivB64, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function randomId() {
  return crypto.randomUUID();
}

export function signJwt(payload, { expiresInSeconds = 60 * 60 * 12 } = {}) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSeconds }));
  const sig = crypto
    .createHmac('sha256', String(config.appSecret))
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyJwt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', String(config.appSecret))
    .update(`${header}.${body}`)
    .digest('base64url');
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function hashPassword(password) {
  const bcrypt = (await import('bcryptjs')).default;
  return bcrypt.hash(String(password), 10);
}

export async function verifyPassword(password, hash) {
  const bcrypt = (await import('bcryptjs')).default;
  try {
    return await bcrypt.compare(String(password), String(hash));
  } catch {
    return false;
  }
}

export function randomNumericCode(length = 6) {
  const n = Math.max(4, Math.min(10, Number(length) || 6));
  let out = '';
  while (out.length < n) {
    for (const b of crypto.randomBytes(n * 2)) {
      if (b < 250) {
        out += String(b % 10);
        if (out.length === n) break;
      }
    }
  }
  return out;
}
