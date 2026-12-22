import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { config } from './config.js';
import { errorHandler, notFound } from './lib/http.js';
import { authRouter } from './routes/auth.js';
import { adminRouter } from './routes/admin.js';
import { appRouter } from './routes/app.js';
import { apiV1 } from './routes/apiV1.js';
import { inboundRouter } from './routes/webhooksInbound.js';
import { docsRouter } from './routes/docs.js';

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Captura o corpo bruto para validação de assinaturas HMAC (API v1 e webhooks).
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
  );
  app.use((req, _res, next) => {
    req.cookies = parseCookies(req.headers.cookie);
    next();
  });

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  const healthHandler = (_req, res) => {
    res.json({ ok: true, service: 'vscpay', env: config.nodeEnv, time: new Date().toISOString() });
  };
  app.get('/healthz', healthHandler);
  // Caminho público de healthcheck: a borda de hospedagem serve /healthz como SPA.
  app.get('/api/health', healthHandler);

  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/app', appRouter);
  app.use('/api/v1', apiV1);
  app.use('/webhooks', inboundRouter);
  app.use('/', docsRouter);

  // CORS apenas para leitura pública da especificação
  app.options('/api/openapi.json', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(204).end();
  });

  // Frontend compilado (Vite) — dist/
  const distDir = path.resolve('dist');
  const indexHtml = path.join(distDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/|webhooks\/|docs|healthz|docs-assets).*/, (_req, res) => {
      res.sendFile(indexHtml);
    });
  }

  app.use((req, _res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/webhooks/')) {
      return next(notFound('not_found', 'Endpoint não encontrado.'));
    }
    return next();
  });

  app.use(errorHandler);
  return app;
}
