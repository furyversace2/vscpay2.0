import { config } from '../config.js';
import { serviceUnavailable } from '../lib/http.js';

let customTransport = null;

/** Permite injetar um transporte de e-mail (usado pelos testes automatizados). */
export function setEmailTransport(fn) {
  customTransport = typeof fn === 'function' ? fn : null;
}

export function emailProviderStatus() {
  return {
    configured: Boolean(customTransport || config.resendApiKey || config.smtp.host),
    transport: customTransport ? 'custom' : config.resendApiKey ? 'resend' : config.smtp.host ? 'smtp' : 'none',
  };
}

async function sendViaResend({ to, subject, text, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.smtp.from || 'VSCPAY <onboarding@resend.dev>',
      to: [to],
      subject,
      text,
      html,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    console.error('[vscpay:email] resend falhou', res.status, data?.message || '');
    throw serviceUnavailable('email_send_failed', 'Não foi possível enviar o e-mail. Tente novamente em instantes.');
  }
  return { delivered: true, transport: 'resend', id: data?.id || null };
}

async function sendViaSmtp({ to, subject, text, html }) {
  const mod = await import('nodemailer');
  const nodemailer = mod.default ?? mod;
  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure || config.smtp.port === 465,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  try {
    const info = await transport.sendMail({ from: config.smtp.from, to, subject, text, html });
    return { delivered: true, transport: 'smtp', id: info?.messageId || null };
  } catch (err) {
    console.error('[vscpay:email] smtp falhou', err?.message || err);
    throw serviceUnavailable('email_send_failed', 'Não foi possível enviar o e-mail. Tente novamente em instantes.');
  } finally {
    transport.close?.();
  }
}

/**
 * Envia e-mail real (Resend ou SMTP). Sem provedor configurado responde 503 honesto;
 * em ambiente de desenvolvimento (`NODE_ENV=development`) registra o conteúdo no console.
 */
export async function sendEmail({ to, subject, text, html }) {
  if (typeof to !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
    throw serviceUnavailable('email_recipient_invalid', 'Destinatário de e-mail inválido.');
  }
  if (customTransport) return customTransport({ to, subject, text, html });
  if (config.resendApiKey) return sendViaResend({ to, subject, text, html });
  if (config.smtp.host) return sendViaSmtp({ to, subject, text, html });
  if (config.nodeEnv === 'development' && process.env.VSCPAY_EMAIL_CONSOLE !== 'false') {
    console.log(`[vscpay:email:console] to=${to} subject=${subject}\n${text}`);
    return { delivered: true, transport: 'console', id: null };
  }
  throw serviceUnavailable(
    'email_not_configured',
    'O envio de e-mails ainda não está configurado. Configure SMTP_HOST/SMTP_PASS ou RESEND_API_KEY.',
    { required_env: ['SMTP_HOST', 'SMTP_PASS', 'SMTP_FROM'] },
  );
}
