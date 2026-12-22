import { Router } from 'express';
import { createRequire } from 'node:module';
import { buildOpenApi } from '../lib/openapi.js';
import { publicBaseUrl } from '../services/settings.js';

const require = createRequire(import.meta.url);

export const docsRouter = Router();

docsRouter.get('/api/openapi.json', (req, res) => {
  res.json(buildOpenApi(publicBaseUrl(req)));
});

docsRouter.get('/docs', (req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>VSCPAY — Documentação da API</title>
  <link rel="stylesheet" href="/docs-assets/swagger-ui.css" />
  <style>
    body { margin: 0; background: #08060f; }
    .swagger-ui .topbar { background: #0d0a1a; border-bottom: 1px solid #241a45; }
    .swagger-ui .topbar .download-url-wrapper { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/docs-assets/swagger-ui-bundle.js"></script>
  <script src="/docs-assets/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({
        url: '/api/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: 'StandaloneLayout',
      });
    };
  </script>
</body>
</html>`);
});

docsRouter.get('/docs-assets/:file', (req, res, next) => {
  const allowed = new Set([
    'swagger-ui.css',
    'swagger-ui-bundle.js',
    'swagger-ui-standalone-preset.js',
    'swagger-ui.css.map',
    'swagger-ui-bundle.js.map',
    'favicon-32x32.png',
    'favicon-16x16.png',
  ]);
  const file = String(req.params.file);
  if (!allowed.has(file)) return res.status(404).end();
  try {
    const base = require.resolve('swagger-ui-dist/package.json');
    const dir = base.slice(0, base.lastIndexOf('/'));
    res.sendFile(`${dir}/${file}`);
  } catch (err) {
    next(err);
  }
});
