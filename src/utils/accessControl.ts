import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { stripControlChars } from './serverSecurity.js';

export type UserRole = 'user' | 'admin';
export type AuthProviderType = 'google' | 'instagram' | 'email' | 'admin-passcode';

export interface AuthSessionClaims {
  jti: string;
  sub: string;
  role: UserRole;
  provider: AuthProviderType;
  email?: string;
  emailVerified: boolean;
  name: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends express.Request {
  auth?: AuthSessionClaims;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
}

export type FirebaseIdTokenVerifier = (
  idToken: string,
  expectedProjectId: string
) => Promise<VerifiedFirebaseToken | null>;

const SESSION_TTL_SEC = 12 * 60 * 60; // 12 hours
const DEFAULT_ADMIN_EMAILS = ['ravikumar2012002@gmail.com'];
const FALLBACK_EPHEMERAL_SECRET = crypto.randomBytes(32);

// Revoked session token IDs (jti -> expSec)
const revokedTokenIds = new Map<string, number>();

// Cached Google public x509 certificates for Firebase ID token RS256 verification
let cachedGoogleCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

function getSessionSigningKey(env: Record<string, string | undefined> = process.env): Buffer {
  const configured = String(env.SESSION_SECRET || '').trim();
  if (configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  return FALLBACK_EPHEMERAL_SECRET;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

export function getAllowedAdminEmails(env: Record<string, string | undefined> = process.env): Set<string> {
  const emails = new Set(DEFAULT_ADMIN_EMAILS.map((e) => e.toLowerCase()));
  const extra = String(env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const email of extra) {
    emails.add(email);
  }
  return emails;
}

export function isAdminEmail(
  email: string | undefined,
  emailVerified: boolean,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (!email || !emailVerified) return false;
  return getAllowedAdminEmails(env).has(email.trim().toLowerCase());
}

export function issueSessionToken(
  params: {
    sub: string;
    role: UserRole;
    provider: AuthProviderType;
    email?: string;
    emailVerified: boolean;
    name: string;
    ttlSec?: number;
  },
  env: Record<string, string | undefined> = process.env
): { token: string; claims: AuthSessionClaims } {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: AuthSessionClaims = {
    jti: crypto.randomBytes(16).toString('hex'),
    sub: stripControlChars(params.sub, 96) || `USR-${crypto.randomBytes(6).toString('hex')}`,
    role: params.role === 'admin' ? 'admin' : 'user',
    provider: params.provider,
    email: params.email ? stripControlChars(params.email, 120).toLowerCase() : undefined,
    emailVerified: Boolean(params.emailVerified),
    name: stripControlChars(params.name, 80) || 'Sahiroomie Member',
    iat: nowSec,
    exp: nowSec + Math.max(60, params.ttlSec ?? SESSION_TTL_SEC),
  };

  const headerPart = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadPart = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${headerPart}.${payloadPart}`;
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey(env))
    .update(signingInput)
    .digest();
  const sigPart = base64UrlEncode(sig);

  return {
    token: `${signingInput}.${sigPart}`,
    claims,
  };
}

export function verifySessionToken(
  token: string | undefined | null,
  env: Record<string, string | undefined> = process.env
): AuthSessionClaims | null {
  const raw = String(token || '').trim();
  if (!raw || raw.length > 4096) return null;

  const parts = raw.split('.');
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, sigPart] = parts;
  if (!headerPart || !payloadPart || !sigPart) return null;

  try {
    const header = JSON.parse(base64UrlDecode(headerPart).toString('utf8')) as {
      alg?: string;
      typ?: string;
    };
    if (header.alg !== 'HS256') return null;

    const expectedSig = crypto
      .createHmac('sha256', getSessionSigningKey(env))
      .update(`${headerPart}.${payloadPart}`)
      .digest();
    const providedSig = base64UrlDecode(sigPart);
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const claims = JSON.parse(base64UrlDecode(payloadPart).toString('utf8')) as Partial<AuthSessionClaims>;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof claims.jti !== 'string' ||
      typeof claims.sub !== 'string' ||
      !claims.sub.trim() ||
      (claims.role !== 'user' && claims.role !== 'admin') ||
      typeof claims.exp !== 'number' ||
      claims.exp <= nowSec
    ) {
      return null;
    }

    if (isTokenRevoked(claims.jti, nowSec)) {
      return null;
    }

    return {
      jti: claims.jti,
      sub: claims.sub,
      role: claims.role,
      provider: (claims.provider as AuthProviderType) || 'email',
      email: typeof claims.email === 'string' ? claims.email : undefined,
      emailVerified: Boolean(claims.emailVerified),
      name: typeof claims.name === 'string' ? claims.name : 'Sahiroomie Member',
      iat: typeof claims.iat === 'number' ? claims.iat : nowSec,
      exp: claims.exp,
    };
  } catch {
    return null;
  }
}

export function revokeSessionToken(claims: Pick<AuthSessionClaims, 'jti' | 'exp'>): void {
  const nowSec = Math.floor(Date.now() / 1000);
  if (revokedTokenIds.size > 2000) {
    for (const [jti, exp] of revokedTokenIds.entries()) {
      if (exp <= nowSec) revokedTokenIds.delete(jti);
    }
  }
  revokedTokenIds.set(claims.jti, claims.exp);
}

export function isTokenRevoked(jti: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const exp = revokedTokenIds.get(jti);
  if (exp === undefined) return false;
  if (exp <= nowSec) {
    revokedTokenIds.delete(jti);
    return false;
  }
  return true;
}

export function extractBearerToken(authHeader: string | string[] | undefined): string | null {
  const headerVal = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const raw = String(headerVal || '').trim();
  if (!raw) return null;
  const match = /^Bearer\s+([A-Za-z0-9._-]+)$/i.exec(raw);
  return match ? match[1] : null;
}

async function fetchGooglePublicCerts(): Promise<Record<string, string>> {
  if (cachedGoogleCerts && cachedGoogleCerts.expiresAt > Date.now()) {
    return cachedGoogleCerts.certs;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(
      'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: controller.signal }
    );
    if (!res.ok) return {};
    const certs = (await res.json()) as Record<string, string>;
    const cacheControl = res.headers.get('cache-control') || '';
    const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
    const maxAgeSec = maxAgeMatch ? Math.min(3600, Math.max(60, Number(maxAgeMatch[1]))) : 600;
    cachedGoogleCerts = { certs, expiresAt: Date.now() + maxAgeSec * 1000 };
    return certs;
  } catch {
    return {};
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Verifies a Firebase Auth ID token (RS256) cryptographically using Google's official x509 keys.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  expectedProjectId: string
): Promise<VerifiedFirebaseToken | null> {
  const raw = String(idToken || '').trim();
  const projectId = String(expectedProjectId || '').trim();
  if (!raw || !projectId) return null;

  const parts = raw.split('.');
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, sigPart] = parts;
  try {
    const header = JSON.parse(base64UrlDecode(headerPart).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== 'RS256' || !header.kid) return null;

    const certs = await fetchGooglePublicCerts();
    const certPem = certs[header.kid];
    if (!certPem) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerPart}.${payloadPart}`);
    verifier.end();

    const sigBuf = base64UrlDecode(sigPart);
    const publicKey = crypto.createPublicKey(certPem);
    if (!verifier.verify(publicKey, sigBuf)) {
      return null;
    }

    const payload = JSON.parse(base64UrlDecode(payloadPart).toString('utf8')) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof payload.sub !== 'string' ||
      !payload.sub.trim() ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSec + 300
    ) {
      return null;
    }

    return {
      uid: payload.sub.trim(),
      email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : undefined,
      emailVerified: Boolean(payload.email_verified),
      name: typeof payload.name === 'string' ? stripControlChars(payload.name, 80) : undefined,
    };
  } catch {
    return null;
  }
}

// --- Server-Side Admin Credential Management (Env Override + First-Run Claim Fallback) ---

interface StoredAdminCredential {
  salt: string;
  hash: string;
  claimedAt: string;
}

export class AdminCredentialStore {
  private cached: StoredAdminCredential | null | undefined = undefined;

  constructor(private readonly filePath: string = path.resolve(process.cwd(), 'data', 'admin-auth.json')) {}

  private loadClaimed(): StoredAdminCredential | null {
    if (this.cached !== undefined) return this.cached;
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredAdminCredential>;
        if (typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
          this.cached = {
            salt: parsed.salt,
            hash: parsed.hash,
            claimedAt: typeof parsed.claimedAt === 'string' ? parsed.claimedAt : new Date().toISOString(),
          };
          return this.cached;
        }
      }
    } catch {
      // Fallback cleanly
    }
    this.cached = null;
    return null;
  }

  private getEnvPasscode(env: Record<string, string | undefined> = process.env): string {
    const raw = String(env.ADMIN_PASSCODE || '').trim();
    if (!raw || raw === 'MY_ADMIN_PASSCODE') return '';
    return raw;
  }

  getStatus(env: Record<string, string | undefined> = process.env): {
    configured: boolean;
    mode: 'env' | 'claimed' | 'unclaimed';
  } {
    if (this.getEnvPasscode(env)) {
      return { configured: true, mode: 'env' };
    }
    if (this.loadClaimed()) {
      return { configured: true, mode: 'claimed' };
    }
    return { configured: false, mode: 'unclaimed' };
  }

  claimInitialPasscode(
    passcode: string,
    env: Record<string, string | undefined> = process.env
  ): { ok: true } | { ok: false; status: number; error: string } {
    if (this.getEnvPasscode(env) || this.loadClaimed()) {
      return {
        ok: false,
        status: 409,
        error: 'Admin access has already been configured. Sign in with your admin passcode.',
      };
    }

    const cleaned = String(passcode || '').trim();
    if (cleaned.length < 8 || cleaned.length > 128) {
      return {
        ok: false,
        status: 400,
        error: 'Choose an admin passcode between 8 and 128 characters.',
      };
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(cleaned, salt, 64).toString('hex');
    const record: StoredAdminCredential = {
      salt,
      hash,
      claimedAt: new Date().toISOString(),
    };
    this.cached = record;

    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(record, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // Retain in-memory hash on read-only serverless filesystems
    }

    return { ok: true };
  }

  verifyPasscode(
    passcode: string,
    env: Record<string, string | undefined> = process.env
  ): boolean {
    const candidate = String(passcode || '').trim();
    if (!candidate || candidate.length > 128) return false;

    // A configured process.env passcode always overrides any claimed fallback hash
    const envPasscode = this.getEnvPasscode(env);
    if (envPasscode) {
      const expectedDigest = crypto.createHash('sha256').update(envPasscode).digest();
      const candidateDigest = crypto.createHash('sha256').update(candidate).digest();
      return crypto.timingSafeEqual(expectedDigest, candidateDigest);
    }

    const claimed = this.loadClaimed();
    if (!claimed) return false;

    try {
      const derived = crypto.scryptSync(candidate, claimed.salt, 64);
      const stored = Buffer.from(claimed.hash, 'hex');
      if (derived.length !== stored.length) return false;
      return crypto.timingSafeEqual(derived, stored);
    } catch {
      return false;
    }
  }
}

// --- Deny-by-Default Central API Access Control Policy ---

export interface PublicRouteRule {
  method: 'GET' | 'POST';
  path: string;
}

/**
 * Explicit allowlist of public / auth-bootstrap endpoints under /api/*.
 * Every other /api/* route (including unknown routes) is DENIED BY DEFAULT (401 Unauthorized).
 */
export const PUBLIC_API_ROUTES: readonly PublicRouteRule[] = [
  { method: 'GET', path: '/api/listings' },
  { method: 'GET', path: '/api/firebase-config' },
  { method: 'GET', path: '/api/auth/instagram/url' },
  { method: 'POST', path: '/api/auth/instagram/claim' },
  { method: 'POST', path: '/api/auth/session' },
  { method: 'GET', path: '/api/auth/me' },
  { method: 'POST', path: '/api/auth/logout' },
  { method: 'GET', path: '/api/admin/auth/status' },
  { method: 'POST', path: '/api/admin/auth/claim' },
  { method: 'POST', path: '/api/admin/auth/login' },
] as const;

export function isPublicApiRoute(method: string, reqPath: string): boolean {
  const normalizedMethod = String(method || '').toUpperCase();
  const normalizedPath = reqPath.length > 1 && reqPath.endsWith('/') ? reqPath.slice(0, -1) : reqPath;
  return PUBLIC_API_ROUTES.some(
    (rule) => rule.method === normalizedMethod && rule.path === normalizedPath
  );
}

export function isProtectedAdminPath(reqPath: string): boolean {
  const normalizedPath = reqPath.length > 1 && reqPath.endsWith('/') ? reqPath.slice(0, -1) : reqPath;
  if (!normalizedPath.startsWith('/api/admin/')) return false;
  if (
    normalizedPath === '/api/admin/auth/status' ||
    normalizedPath === '/api/admin/auth/claim' ||
    normalizedPath === '/api/admin/auth/login'
  ) {
    return false;
  }
  return true;
}

/**
 * Global deny-by-default access control middleware for /api/*.
 * - Attaches verified req.auth if a valid Bearer session token is present.
 * - Allows only explicitly listed PUBLIC_API_ROUTES without authentication.
 * - Rejects all other /api/* requests without valid auth with 401 Unauthorized.
 * - Rejects non-admin callers on /api/admin/* with 403 Forbidden.
 */
export function createDenyByDefaultApiMiddleware(
  env: Record<string, string | undefined> = process.env
): express.RequestHandler {
  return (req, res, next) => {
    const fullPath = req.baseUrl ? `${req.baseUrl}${req.path}` : req.path;
    const token = extractBearerToken(req.headers.authorization);
    const claims = token ? verifySessionToken(token, env) : null;

    if (claims) {
      (req as AuthenticatedRequest).auth = claims;
    }

    if (isPublicApiRoute(req.method, fullPath)) {
      next();
      return;
    }

    if (!claims) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="Sahiroomie API"');
      res.status(401).json({
        error: 'Authentication required. Please sign in to continue.',
      });
      return;
    }

    if (isProtectedAdminPath(fullPath) && claims.role !== 'admin') {
      res.status(403).json({
        error: 'Admin authorization required for this action.',
      });
      return;
    }

    next();
  };
}

export function requireAuthenticated(req: express.Request, res: express.Response): AuthSessionClaims | null {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth) {
    res.status(401).json({ error: 'Authentication required. Please sign in to continue.' });
    return null;
  }
  return auth;
}

export function requireAdmin(req: express.Request, res: express.Response): AuthSessionClaims | null {
  const auth = requireAuthenticated(req, res);
  if (!auth) return null;
  if (auth.role !== 'admin') {
    res.status(403).json({ error: 'Admin authorization required for this action.' });
    return null;
  }
  return auth;
}

export function canAccessUserResource(
  auth: AuthSessionClaims,
  resourceOwnerId: string | undefined
): boolean {
  if (auth.role === 'admin') return true;
  if (!resourceOwnerId) return false;
  return auth.sub === resourceOwnerId;
}
