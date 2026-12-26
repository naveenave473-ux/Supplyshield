import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { AppEnv } from './config/env.js';
import type { DatabaseClient } from './db/database.js';
import { RealtimeEventHub } from './lib/events.js';
import { AppError } from './lib/errors.js';
import { registerAuthRoutes } from './modules/auth.routes.js';
import { registerOverviewRoutes } from './modules/overview.routes.js';
import { registerNetworkRoutes } from './modules/network.routes.js';
import { registerPurchaseOrderRoutes } from './modules/purchaseOrders.routes.js';
import { registerMaterialRoutes } from './modules/materials.routes.js';
import { registerSupplierRoutes } from './modules/suppliers.routes.js';
import { registerRecommendationRoutes } from './modules/recommendations.routes.js';
import { registerImportRoutes } from './modules/imports.routes.js';
import { registerCommunicationRoutes } from './modules/communications.routes.js';
import { registerNotificationRoutes } from './modules/notifications.routes.js';
import { registerSearchRoutes } from './modules/search.routes.js';
import { registerSettingsRoutes } from './modules/settings.routes.js';
import { registerEventRoutes } from './modules/events.routes.js';

export interface BuildAppResult {
  app: FastifyInstance;
  events: RealtimeEventHub;
}

export async function buildApp(env: AppEnv, db: DatabaseClient): Promise<BuildAppResult> {
  const events = new RealtimeEventHub();

  const app = Fastify({
    logger: env.NODE_ENV === 'test' ? false : { level: env.NODE_ENV === 'production' ? 'info' : 'debug' },
    trustProxy: true,
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: env.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  await app.register(cookie);

  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: env.MAX_UPLOAD_BYTES,
    },
  });

  if (env.NODE_ENV !== 'test') {
    await app.register(rateLimit, {
      max: 240,
      timeWindow: '1 minute',
    });
  }

  // Baseline security headers
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  // Standard error envelope
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: err.message,
          details: err.details,
          requestId: req.id,
        },
      });
      return;
    }
    if (err instanceof ZodError) {
      reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request payload or query parameters failed validation.',
          details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          requestId: req.id,
        },
      });
      return;
    }
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    const statusCode = fastifyErr.statusCode ?? 500;
    if (statusCode >= 500) {
      req.log.error({ err }, 'Unhandled server error');
    }
    reply.code(statusCode).send({
      error: {
        code: fastifyErr.code ?? (statusCode === 413 ? 'PAYLOAD_TOO_LARGE' : 'INTERNAL_ERROR'),
        message:
          statusCode >= 500 && env.NODE_ENV === 'production'
            ? 'An unexpected internal error occurred.'
            : (fastifyErr.message ?? 'Internal server error'),
        requestId: req.id,
      },
    });
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: `No handler for ${req.method} ${req.url}`,
        requestId: req.id,
      },
    });
  });

  // Health & readiness probes
  app.get('/health', async () => ({
    status: 'ok',
    service: 'supplyshield-api',
    timestamp: new Date().toISOString(),
  }));

  app.get('/ready', async (_req, reply) => {
    const dbOk = db.ping();
    if (!dbOk) {
      reply.code(503).send({ status: 'degraded', db: false });
      return;
    }
    return { status: 'ready', db: true, engine: 'node:sqlite' };
  });

  // Register domain modules
  registerAuthRoutes(app, db, env);
  registerOverviewRoutes(app, db, env, events);
  registerNetworkRoutes(app, db, env);
  registerPurchaseOrderRoutes(app, db, env, events);
  registerMaterialRoutes(app, db, env, events);
  registerSupplierRoutes(app, db, env, events);
  registerRecommendationRoutes(app, db, env, events);
  registerImportRoutes(app, db, env, events);
  registerCommunicationRoutes(app, db, env, events);
  registerNotificationRoutes(app, db, env);
  registerSearchRoutes(app, db, env);
  registerSettingsRoutes(app, db, env, events);
  registerEventRoutes(app, env, events);

  return { app, events };
}
