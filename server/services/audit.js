import { query } from '../db/index.js';
import { randomId } from '../lib/crypto.js';

export async function logAudit({ userId = null, actor = 'system', action, entity = null, entityId = null, ip = null, meta = null, client = null }) {
  const run = client ? client.query : query;
  await run(
    `INSERT INTO audit_logs (id, user_id, actor, action, entity, entity_id, ip, meta)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomId(), userId, actor, action, entity, entityId, ip, meta ? JSON.stringify(meta) : null],
  );
}

export async function listAuditLogs(userId, limit = 100) {
  const res = await query(
    'SELECT * FROM audit_logs WHERE user_id = $1 OR user_id IS NULL ORDER BY created_at DESC LIMIT $2',
    [userId, limit],
  );
  return res.rows;
}
