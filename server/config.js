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

  // Supabase Auth (opcional): cadastro/login/recuperação de senha via Supabase.
  supabaseUrl: process.env.SUPABASE_URL || null,
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY || null,
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || null,
  supabaseJwtSecret: process.env.SUPABASE_JWT_SECRET || null,

  // Supabase Auth configurado para cadastro/login (URL + anon key).
  supabaseAuthEnabled: Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY),

  // Cadastro de usuários: aberto por padrão; ALLOW_REGISTRATION=false fecha o cadastro público.
  allowRegistration: !(
    process.env.ALLOW_REGISTRATION === 'false' || process.env.ALLOW_REGISTRATION === '0' || process.env.ALLOW_REGISTRATION === 'off'
  ),
  registrationToken: process.env.REGISTRATION_TOKEN || null,

  // Super Administrador: credencial exclusivamente via variável de ambiente.
  // VSCPAY_ADMIN_PASSWORD_HASH (bcrypt) tem prioridade sobre VSCPAY_ADMIN_PASSWORD.
  adminPassword: process.env.VSCPAY_ADMIN_PASSWORD || null,
  adminPasswordHash: process.env.VSCPAY_ADMIN_PASSWORD_HASH || null,
  adminEmail: String(process.env.VSCPAY_ADMIN_EMAIL || 'furyvsc@gmail.com').trim().toLowerCase(),
  admin2faTtlSeconds: Number(process.env.VSCPAY_ADMIN_2FA_TTL_SECONDS || 300),
  admin2faResendSeconds: Number(process.env.VSCPAY_ADMIN_2FA_RESEND_SECONDS || 60),
  admin2faMaxAttempts: Number(process.env.VSCPAY_ADMIN_2FA_MAX_ATTEMPTS || 5),
  adminSessionHours: Number(process.env.VSCPAY_ADMIN_SESSION_HOURS || 2),
  userSessionHours: Number(process.env.VSCPAY_USER_SESSION_HOURS || 12),

  // Envio de e-mail (2FA administrativo, verificação de cadastro, recuperação de senha).
  smtp: {
    host: process.env.SMTP_HOST || null,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || null,
    pass: process.env.SMTP_PASS || null,
    from: process.env.SMTP_FROM || process.env.SMTP_USER || 'VSCPAY <no-reply@vscpay.local>',
  },
  resendApiKey: process.env.RESEND_API_KEY || null,

  publicUrl: process.env.PUBLIC_URL || null,
  webhookWorkerIntervalMs: Number(process.env.WEBHOOK_WORKER_INTERVAL_MS || 15000),
};

export function smtpConfigured() {
  return Boolean(config.smtp.host);
}

export function emailConfigured() {
  return Boolean(config.resendApiKey || config.smtp.host);
}

export function adminPasswordConfigured() {
  return Boolean(config.adminPassword || config.adminPasswordHash);
}

export function encryptionKeyBuffer() {
  return crypto.createHash('sha256').update(String(config.encryptionKey)).digest();
}
