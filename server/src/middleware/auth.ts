import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppEnv } from '../config/env.js';
import { verifyJwt, type AccessTokenPayload, type UserRole } from '../lib/crypto.js';
import { forbidden, unauthorized } from '../lib/errors.js';

export interface AuthenticatedUser {
  id: string;
  orgId: string;
  email: string;
  fullName: string;
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthenticatedUser;
  }
}

export function extractBearerOrCookie(req: FastifyRequest): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookieToken = req.cookies?.ss_access;
  if (cookieToken) return cookieToken;
  return null;
}

export function createAuthenticateHook(env: AppEnv) {
  return async function authenticate(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    const token = extractBearerOrCookie(req);
    if (!token) {
      throw unauthorized('Missing authentication token.');
    }
    const payload: AccessTokenPayload | null = verifyJwt(token, env.JWT_ACCESS_SECRET);
    if (!payload) {
      throw unauthorized('Invalid or expired authentication token.');
    }
    req.authUser = {
      id: payload.sub,
      orgId: payload.orgId,
      email: payload.email,
      fullName: payload.fullName,
      role: payload.role,
    };
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return async function roleGuard(req: FastifyRequest, _reply: FastifyReply): Promise<void> {
    if (!req.authUser) {
      throw unauthorized();
    }
    if (!allowedRoles.includes(req.authUser.role)) {
      throw forbidden(`Action requires one of roles: ${allowedRoles.join(', ')}.`);
    }
  };
}
