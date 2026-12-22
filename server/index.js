import { config } from './config.js';
import { initDb, closeDb } from './db/index.js';
import { createApp } from './app.js';
import { deliverPending } from './services/webhooks.js';

async function main() {
  await initDb();
  const app = createApp();

  // Worker de webhooks de saída: entrega pendências e faz retries com backoff.
  const interval = Math.max(5000, Number(config.webhookWorkerIntervalMs) || 15000);
  const timer = setInterval(() => {
    deliverPending({ limit: 20 }).catch((err) => {
      console.error('[vscpay:worker] erro ao entregar webhooks:', err.message);
    });
  }, interval);
  timer.unref?.();

  const server = app.listen(config.port, config.host, () => {
    console.log(`[vscpay] servidor ativo em http://${config.host}:${config.port} (env=${config.nodeEnv})`);
  });

  const shutdown = async () => {
    clearInterval(timer);
    server.close(async () => {
      await closeDb().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('[vscpay:fatal]', err);
  process.exit(1);
});
