import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DATA_DIR = process.env.VSCPAY_DATA_DIR
  ? path.resolve(process.env.VSCPAY_DATA_DIR)
  : path.resolve('.data');

fs.mkdirSync(DATA_DIR, { recursive: true });

const DEV_SECRETS_FILE = path.join(DATA_DIR, 'dev-secrets.json');

function readDevSecrets() {
  try {
    return JSON.parse(fs.readFileSync(DEV_SECRETS_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function devSecret(name) {
  const secrets = readDevSecrets();
  if (!secrets[name]) {
    secrets[name] = crypto.randomBytes(32).toString('base64');
    fs.writeFileSync(DEV_SECRETS_FILE, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  }
  return secrets[name];
}

export const config = {
  dataDir: DATA_DIR,
  port: Number(process.env.PORT || 3000),
  host: '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',

  // Chaves de aplicação: sempre vindas de env em produção; em dev ficam em .data/dev-secrets.json.
  appSecret: process.env.APP_SECRET || devSecret('appSecret'),
  encryptionKey: process.env.APP_ENCRYPTION_KEY || devSecret('encryptionKey'),

  // Banco: PostgreSQL gerenciado via DATABASE_URL ou PGlite (Postgres em processo).
  databaseUrl: process.env.DATABASE_URL || null,
  pgCaCert: process.env.SUPABASE_DB_CA_CERT || null,
  pgliteDir: process.env.PGLITE_DIR
    ? process.env.PGLITE_DIR
    : path.join(DATA_DIR, 'pglite'),

  // Supabase Auth (opcional): valida JWTs emitidos pelo Supabase.
  supabaseUrl: process.env.SUPABASE_URL || null,
  supabaseJwtSecret: process.env.SUPABASE_JWT_SECRET || null,

  // Gateway privado: somente o primeiro usuário (owner) é criado por padrão.
  allowRegistration: process.env.ALLOW_REGISTRATION === 'true' || process.env.ALLOW_REGISTRATION === '1',
  registrationToken: process.env.REGISTRATION_TOKEN || null,

  publicUrl: process.env.PUBLIC_URL || null,
  webhookWorkerIntervalMs: Number(process.env.WEBHOOK_WORKER_INTERVAL_MS || 15000),
};

export function encryptionKeyBuffer() {
  return crypto.createHash('sha256').update(String(config.encryptionKey)).digest();
}
