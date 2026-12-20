import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users } from '../db/schema.js';

export const DEFAULT_JWT_SECRET = 'dev-jwt-secret-key-change-in-production';

const LEGACY_PLACEHOLDERS = [
  DEFAULT_JWT_SECRET,
  'dev-secret-key-change-in-production',
  'docker-jwt-secret-key-change-in-production',
];

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;

  if (process.env.NODE_ENV === 'production') {
    if (
      typeof secret !== 'string' ||
      secret.trim() === '' ||
      LEGACY_PLACEHOLDERS.includes(secret.trim())
    ) {
      throw new Error('JWT_SECRET must be explicitly configured in production');
    }
    return secret;
  }

  return typeof secret === 'string' && secret.trim() !== ''
    ? secret
    : DEFAULT_JWT_SECRET;
}

/**
 * Generate a signed JWT token
 */
export function generateToken(payload, options = {}) {
  return jwt.sign(payload, getJwtSecret(), {
    expiresIn: '24h',
    ...options,
  });
}

const SUSPENDED_GET_ALLOWLIST = new Set([
  '/api/customer/balance',
  '/api/customer/transactions',
  '/api/customer/profile',
  '/api/customer/kyc/passport',
  '/api/customer/top-ups',
  '/api/customer/refunds',
  '/api/customer/notifications',
]);

function normalizePathname(originalUrl) {
  let pathname = String(originalUrl || '').split('?')[0].split('#')[0];
  while (pathname.length > 1 && pathname.endsWith('/')) {
    pathname = pathname.slice(0, -1);
  }
  return pathname;
}

/**
 * Middleware: Verifies JWT token, then checks live users.status in PostgreSQL.
 * Suspended accounts (O-03) are limited to the read-only GET allowlist.
 * Outer function stays synchronous so getJwtSecret()/jwt.verify errors propagate synchronously.
 */
export function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || req.headers.Authorization;

  if (!authHeader) {
    return res.status(401).json({ error: 'Authentication token required' });
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer' || !parts[1].trim()) {
    return res.status(401).json({ error: 'Invalid authorization header format' });
  }

  const token = parts[1].trim();
  const secret = getJwtSecret();

  let decoded;
  try {
    decoded = jwt.verify(token, secret);
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token has expired' });
    }
    return res.status(401).json({ error: 'Invalid authentication token' });
  }

  (async () => {
    let dbRow = null;
    const numericId = Number(decoded?.id);
    if (Number.isSafeInteger(numericId) && numericId > 0) {
      [dbRow] = await db
        .select({
          status: users.status,
          suspendedAt: users.suspendedAt,
          suspendedReason: users.suspendedReason,
        })
        .from(users)
        .where(eq(users.id, numericId))
        .limit(1);
    }

    const suspended = dbRow?.status === 'suspended' || decoded?.status === 'suspended';
    const status = suspended ? 'suspended' : 'active';
    req.user = {
      ...decoded,
      status,
      readOnly: suspended,
      suspendedAt: suspended ? (dbRow?.suspendedAt ?? null) : null,
      suspendedReason: suspended ? (dbRow?.suspendedReason ?? null) : null,
    };

    if (suspended) {
      const allowed =
        req.method === 'GET' && SUSPENDED_GET_ALLOWLIST.has(normalizePathname(req.originalUrl));
      if (!allowed) {
        return res.status(403).json({
          error: 'Account suspended',
          status: 'suspended',
          suspendedReason: req.user.suspendedReason,
          suspendedAt: req.user.suspendedAt,
        });
      }
    }
    return next();
  })().catch(next);
}
/**
 * Middleware factory: Enforces user role(s)
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    return next();
  };
}

/**
 * Middleware / helper: Resource isolation allowing user themselves or admin
 */
export function requireSelfOrAdmin(reqOrParam = 'userId', res, next) {
  if (typeof reqOrParam === 'string' && (!res || typeof res.status !== 'function')) {
    const paramName = reqOrParam;
    return (req, res, next) => checkSelfOrAdmin(req, res, next, paramName);
  }
  return checkSelfOrAdmin(reqOrParam, res, next, 'userId');
}

function checkSelfOrAdmin(req, res, next, paramName = 'userId') {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication token required' });
  }
  if (req.user.role === 'admin') {
    return next();
  }
  const targetUserId = req.params[paramName];
  if (targetUserId === undefined || String(targetUserId) !== String(req.user.id)) {
    return res.status(403).json({ error: 'Access denied: You can only access your own resources' });
  }
  return next();
}
