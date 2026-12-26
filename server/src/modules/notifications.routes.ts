import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import { notFound } from '../lib/errors.js';
import { createAuthenticateHook } from '../middleware/auth.js';

export function registerNotificationRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv
): void {
  const authenticate = createAuthenticateHook(env);

  app.get('/api/v1/notifications', { preHandler: [authenticate] }, async (req) => {
    const q = z.object({ unreadOnly: z.coerce.boolean().default(false) }).parse(req.query);
    const orgId = req.authUser!.orgId;
    const userId = req.authUser!.id;

    const rows = db.raw
      .prepare(
        `SELECT n.id, n.title, n.description, n.type, n.link_to, n.created_at,
                CASE WHEN nr.user_id IS NOT NULL THEN 1 ELSE 0 END AS is_read
         FROM notifications n
         LEFT JOIN notification_reads nr ON nr.notification_id = n.id AND nr.user_id = ?
         WHERE n.organization_id = ?
         ORDER BY n.created_at DESC
         LIMIT 50`
      )
      .all(userId, orgId) as Array<Record<string, unknown>>;

    const data = rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      type: r.type,
      read: r.is_read === 1,
      linkTo: r.link_to ?? undefined,
      timestamp: r.created_at,
    }));

    const unreadCount = data.filter((n) => !n.read).length;
    return {
      data: q.unreadOnly ? data.filter((n) => !n.read) : data,
      meta: { unreadCount, total: data.length },
    };
  });

  app.patch('/api/v1/notifications/:id/read', { preHandler: [authenticate] }, async (req) => {
    const { id } = req.params as { id: string };
    const exists = db.raw
      .prepare('SELECT id FROM notifications WHERE id = ? AND organization_id = ?')
      .get(id, req.authUser!.orgId);
    if (!exists) throw notFound('Notification not found.');

    db.raw
      .prepare('INSERT OR IGNORE INTO notification_reads (notification_id, user_id) VALUES (?, ?)')
      .run(id, req.authUser!.id);

    return { ok: true, id, read: true };
  });

  app.post('/api/v1/notifications/read-all', { preHandler: [authenticate] }, async (req) => {
    db.raw
      .prepare(
        `INSERT OR IGNORE INTO notification_reads (notification_id, user_id)
         SELECT id, ? FROM notifications WHERE organization_id = ?`
      )
      .run(req.authUser!.id, req.authUser!.orgId);

    return { ok: true };
  });
}
