import { config } from '../config.js';

let backend = null; // { kind, query, exec, withTransaction, close }

function normalizeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = typeof v === 'bigint' ? Number(v) : v;
  }
  return out;
}

function normalizeResult(res) {
  const rows = Array.isArray(res?.rows) ? res.rows.map(normalizeRow) : [];
  return {
    rows,
    rowCount: res?.rowCount ?? res?.affectedRows ?? rows.length,
  };
}

function cleanDatabaseUrl(url) {
  // ssl é configurado via objeto `ssl` explícito; remove o parâmetro da URL.
  return url.replace(/([?&])sslmode=[^&]*/g, '$1').replace(/[?&](?=$)/, '');
}

function pgSslOptions() {
  if (config.pgCaCert) {
    return { ca: config.pgCaCert.replace(/\\n/g, '\n'), rejectUnauthorized: true };
  }
  if (config.databaseUrl && config.databaseUrl.includes('sslmode=require')) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

async function createPgBackend() {
  const pgMod = await import('pg');
  const pg = pgMod.default ?? pgMod;
  // int8/numeric -> Number (centavos e somas contábeis)
  pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
  pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

  const pool = new pg.Pool({
    connectionString: cleanDatabaseUrl(config.databaseUrl),
    ssl: pgSslOptions(),
    max: 10,
  });

  return {
    kind: 'pg',
    async query(text, params = []) {
      return normalizeResult(await pool.query(text, params));
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async withTransaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx = {
          query: async (text, params = []) => normalizeResult(await client.query(text, params)),
        };
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* ignore */
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

// Fila para serializar transações no PGlite (uma única conexão subjacente).
let pgliteQueue = Promise.resolve();
function enqueue(task) {
  const next = pgliteQueue.then(task, task);
  pgliteQueue = next.catch(() => {});
  return next;
}

async function createPgliteBackend() {
  const mod = await import('@electric-sql/pglite');
  const PGlite = mod.PGlite ?? mod.default?.PGlite;
  const target = /^memory:/.test(config.pgliteDir) ? 'memory://' : config.pgliteDir;
  const db = new PGlite(target);
  await db.waitReady;

  const wrap = (executor) => async (text, params = []) =>
    normalizeResult(await executor.query(text, params));

  return {
    kind: 'pglite',
    query: wrap(db),
    async exec(sql) {
      await db.exec(sql);
    },
    async withTransaction(fn) {
      return enqueue(async () => {
        let result;
        await db.transaction(async (tx) => {
          const client = { query: wrap(tx) };
          result = await fn(client);
        });
        return result;
      });
    },
    async close() {
      await db.close();
    },
  };
}

export async function initDb() {
  if (backend) return backend;
  backend = config.databaseUrl ? await createPgBackend() : await createPgliteBackend();
  const { SCHEMA_SQL } = await import('./schema.js');
  await backend.exec(SCHEMA_SQL);
  return backend;
}

export function getDb() {
  if (!backend) throw new Error('database_not_initialized');
  return backend;
}

export async function closeDb() {
  if (backend) {
    try {
      await backend.close();
    } catch {
      /* ignore */
    }
    backend = null;
  }
}

export const query = (text, params) => getDb().query(text, params);
export const withTransaction = (fn) => getDb().withTransaction(fn);
