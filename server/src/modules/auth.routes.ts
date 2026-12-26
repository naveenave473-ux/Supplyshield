import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppEnv } from '../config/env.js';
import type { DatabaseClient } from '../db/database.js';
import { randomToken, sha256Hex, signJwt, verifyPassword, type UserRole } from '../lib/crypto.js';
import { unauthorized } from '../lib/errors.js';
import { createAuthenticateHook } from '../middleware/auth.js';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

interface UserRow {
  id: string;
  organization_id: string;
  email: string;
  full_name: string;
  title: string | null;
  role: UserRole;
  password_hash: string | null;
  is_active: number;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  db: DatabaseClient,
  env: AppEnv
): void {
  const authenticate = createAuthenticateHook(env);

  app.post('/api/v1/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = loginSchema.parse(req.body);
    const user = db.raw
      .prepare(
        `SELECT id, organization_id, email, full_name, title, role, password_hash, is_active
         FROM users WHERE lower(email) = lower(?)`
      )
      .get(body.email) as UserRow | undefined;

    if (!user || !user.is_active || !user.password_hash || !verifyPassword(body.password, user.password_hash)) {
      throw unauthorized('Invalid email or password.');
    }

    const accessToken = signJwt(
      {
        sub: user.id,
        orgId: user.organization_id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
      },
      env.JWT_ACCESS_SECRET,
      env.ACCESS_TOKEN_TTL_SECONDS
    );

    const refreshToken = randomToken(32);
    const refreshExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();
    db.raw
      .prepare(
        'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)'
      )
      .run(crypto.randomUUID(), user.id, sha256Hex(refreshToken), refreshExpiresAt);

    reply.setCookie('ss_access', accessToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/',
      maxAge: env.ACCESS_TOKEN_TTL_SECONDS,
    });
    reply.setCookie('ss_refresh', refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: env.REFRESH_TOKEN_TTL_SECONDS,
    });

    return {
      accessToken,
      expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
      user: {
        id: user.id,
        organizationId: user.organization_id,
        email: user.email,
        fullName: user.full_name,
        title: user.title,
        role: user.role,
      },
    };
  });

  app.post('/api/v1/auth/refresh', async (req, reply) => {
    const rawRefresh = req.cookies?.ss_refresh;
    if (!rawRefresh) {
      throw unauthorized('Missing refresh token.');
    }
    const tokenHash = sha256Hex(rawRefresh);
    const row = db.raw
      .prepare(
        `SELECT rt.id AS token_id, rt.expires_at, rt.revoked_at,
                u.id, u.organization_id, u.email, u.full_name, u.title, u.role, u.is_active
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
         WHERE rt.token_hash = ?`
      )
      .get(tokenHash) as
      | (UserRow & { token_id: string; expires_at: string; revoked_at: string | null })
      | undefined;

    if (!row || row.revoked_at || !row.is_active || Date.parse(row.expires_at) <= Date.now()) {
      throw unauthorized('Invalid or expired refresh token.');
    }

    const newRefresh = randomToken(32);
    const newExpiresAt = new Date(Date.now() + env.REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

    db.transaction(() => {
      db.raw
        .prepare("UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE id = ?")
        .run(row.token_id);
      db.raw
        .prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)')
        .run(crypto.randomUUID(), row.id, sha256Hex(newRefresh), newExpiresAt);
    });

    const accessToken = signJwt(
      {
        sub: row.id,
        orgId: row.organization_id,
        email: row.email,
        fullName: row.full_name,
        role: row.role,
      },
      env.JWT_ACCESS_SECRET,
      env.ACCESS_TOKEN_TTL_SECONDS
    );

    reply.setCookie('ss_access', accessToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/',
      maxAge: env.ACCESS_TOKEN_TTL_SECONDS,
    });
    reply.setCookie('ss_refresh', newRefresh, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: env.REFRESH_TOKEN_TTL_SECONDS,
    });

    return { accessToken, expiresIn: env.ACCESS_TOKEN_TTL_SECONDS };
  });

  app.post('/api/v1/auth/logout', async (req, reply) => {
    const rawRefresh = req.cookies?.ss_refresh;
    if (rawRefresh) {
      db.raw
        .prepare("UPDATE refresh_tokens SET revoked_at = datetime('now') WHERE token_hash = ?")
        .run(sha256Hex(rawRefresh));
    }
    reply.clearCookie('ss_access', { path: '/' });
    reply.clearCookie('ss_refresh', { path: '/api/v1/auth' });
    return { ok: true };
  });

  app.get('/api/v1/auth/me', { preHandler: [authenticate] }, async (req) => {
    const user = db.raw
      .prepare(
        `SELECT u.id, u.organization_id, u.email, u.full_name, u.title, u.role,
                o.name AS organization_name,
                ws.primary_facility_name
         FROM users u
         JOIN organizations o ON o.id = u.organization_id
         LEFT JOIN workspace_settings ws ON ws.organization_id = u.organization_id
         WHERE u.id = ?`
      )
      .get(req.authUser!.id) as {
      id: string;
      organization_id: string;
      email: string;
      full_name: string;
      title: string | null;
      role: UserRole;
      organization_name: string;
      primary_facility_name: string | null;
    };

    return {
      id: user.id,
      organizationId: user.organization_id,
      organizationName: user.organization_name,
      primaryFacilityName: user.primary_facility_name ?? 'Detroit Assembly Plant Alpha',
      email: user.email,
      fullName: user.full_name,
      title: user.title,
      role: user.role,
    };
  });
}
