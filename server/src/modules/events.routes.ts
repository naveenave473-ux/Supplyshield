import type { FastifyInstance } from 'fastify';
import type { AppEnv } from '../config/env.js';
import type { RealtimeEventHub } from '../lib/events.js';
import { unauthorized } from '../lib/errors.js';
import { createAuthenticateHook, extractBearerOrCookie } from '../middleware/auth.js';
import { verifyJwt } from '../lib/crypto.js';

export function registerEventRoutes(
  app: FastifyInstance,
  env: AppEnv,
  events: RealtimeEventHub
): void {
  const authenticate = createAuthenticateHook(env);

  app.post('/api/v1/events/ticket', { preHandler: [authenticate] }, async (req) => {
    const ticket = events.issueTicket(req.authUser!.id, req.authUser!.orgId, 30_000);
    return { ticket, expiresInSeconds: 30 };
  });

  app.get('/api/v1/events/stream', async (req, reply) => {
    const query = req.query as { ticket?: string };
    let orgId: string | null = null;

    if (query.ticket) {
      const consumed = events.consumeTicket(query.ticket);
      if (consumed) orgId = consumed.orgId;
    } else {
      const token = extractBearerOrCookie(req);
      const payload = token ? verifyJwt(token, env.JWT_ACCESS_SECRET) : null;
      if (payload) orgId = payload.orgId;
    }

    if (!orgId) {
      throw unauthorized('Valid SSE ticket or authentication token required.');
    }

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

    const unsubscribe = events.subscribe(orgId, (evt) => {
      reply.raw.write(`event: ${evt.event}\ndata: ${JSON.stringify({ ...evt.data, timestamp: evt.timestamp })}\n\n`);
    });

    const keepalive = setInterval(() => {
      reply.raw.write(': keepalive\n\n');
    }, 25_000);

    req.raw.on('close', () => {
      clearInterval(keepalive);
      unsubscribe();
    });

    return reply.hijack();
  });
}
