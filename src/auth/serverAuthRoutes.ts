import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  issueSessionToken,
  revokeSessionToken,
  type AuthenticatedRequest,
  type AuthSessionClaims,
  type FirebaseIdTokenVerifier,
} from '../utils/accessControl.js';
import { validateEmail } from '../utils/compatibility.js';
import {
  FixedWindowRateLimiter,
  getClientIp,
  isTrustedFirebaseAuthDomain,
  resolveClientAuthDomain,
  sanitizeFirebaseAuthProxyPath,
  stripControlChars,
} from '../utils/serverSecurity.js';

export interface RuntimeFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
}

export interface RegisterAuthRoutesOptions {
  env: Record<string, string | undefined>;
  firebaseTokenVerifier?: FirebaseIdTokenVerifier;
}

function serializeSessionUser(claims: AuthSessionClaims) {
  return {
    userId: claims.sub,
    role: claims.role,
    provider: claims.provider,
    email: claims.email,
    emailVerified: claims.emailVerified,
    name: claims.name,
  };
}

function isSameSiteBrowserRequest(req: express.Request): boolean {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (!fetchSite) return true;
  return fetchSite === 'same-origin' || fetchSite === 'same-site' || fetchSite === 'none';
}

function createRateLimitMiddleware(limiter: FixedWindowRateLimiter): express.RequestHandler {
  return (req, res, next) => {
    const ip = getClientIp(req);
    const result = limiter.consume(ip);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
      return;
    }
    next();
  };
}

export function loadFirebaseRuntimeConfig(
  env: Record<string, string | undefined> = process.env
): RuntimeFirebaseConfig | null {
  let fileConfig: Record<string, string> = {};
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      fileConfig = {};
    }
  }

  const apiKey = fileConfig.apiKey || env.FIREBASE_API_KEY || '';
  const projectId = fileConfig.projectId || env.FIREBASE_PROJECT_ID || '';
  const appId = fileConfig.appId || env.FIREBASE_APP_ID || '';
  const authDomain = fileConfig.authDomain || env.FIREBASE_AUTH_DOMAIN || '';
  const firestoreDatabaseId =
    fileConfig.firestoreDatabaseId || env.FIREBASE_DATABASE_ID || '(default)';
  const storageBucket = fileConfig.storageBucket || env.FIREBASE_STORAGE_BUCKET || '';
  const messagingSenderId =
    fileConfig.messagingSenderId || env.FIREBASE_MESSAGING_SENDER_ID || '';

  if (!apiKey || !projectId || !appId) {
    return null;
  }

  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    firestoreDatabaseId,
    storageBucket,
    messagingSenderId,
  };
}

export function registerAuthRoutes(
  app: express.Express,
  options: RegisterAuthRoutesOptions
): void {
  const { env } = options;

  const authRateLimiter = new FixedWindowRateLimiter(30, 10 * 60 * 1000);
  const configRateLimiter = new FixedWindowRateLimiter(60, 5 * 60 * 1000);

  // --- Email Session Sign-In ---

  app.post('/api/auth/session', createRateLimitMiddleware(authRateLimiter), async (req, res) => {
    if (!isSameSiteBrowserRequest(req)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');

    const provider = String(req.body?.provider || '').trim().toLowerCase();

    if (provider === 'email') {
      const cleanedEmail = validateEmail(String(req.body?.email || ''));
      if (!cleanedEmail) {
        res.status(400).json({ error: 'Enter a valid email address.' });
        return;
      }
      const displayName =
        stripControlChars(req.body?.name, 80) || cleanedEmail.split('@')[0] || 'Sahiroomie Member';
      const userHash = crypto.createHash('sha256').update(cleanedEmail).digest('hex').slice(0, 12);
      const { token, claims } = issueSessionToken(
        {
          sub: `USR-${userHash}`,
          role: 'user',
          provider: 'email',
          email: cleanedEmail,
          emailVerified: false,
          name: displayName,
        },
        env
      );

      res.json({
        success: true,
        token,
        user: serializeSessionUser(claims),
      });
      return;
    }

    res.status(400).json({ error: 'Unsupported sign-in provider.' });
  });

  app.get('/api/auth/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = (req as AuthenticatedRequest).auth;
    if (!auth) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({
      authenticated: true,
      user: serializeSessionUser(auth),
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const auth = (req as AuthenticatedRequest).auth;
    if (auth) {
      revokeSessionToken(auth);
    }
    res.json({ success: true });
  });

  // --- Optional Firebase Web Runtime Config ---

  app.get('/api/firebase-config', createRateLimitMiddleware(configRateLimiter), (req, res) => {
    if (!isSameSiteBrowserRequest(req)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    const cfg = loadFirebaseRuntimeConfig(env);
    if (!cfg) {
      res.status(404).json({ configured: false });
      return;
    }

    res.json({
      configured: true,
      sameOriginAuthProxy: env.FIREBASE_AUTH_PROXY_ENABLED === 'true',
      config: cfg,
    });
  });

  app.get('/__/firebase/init.json', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const cfg = loadFirebaseRuntimeConfig(env);
    if (!cfg) {
      res.status(404).json({ error: 'Firebase not configured.' });
      return;
    }

    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim();
    const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const proto = rawProto === 'https' ? 'https:' : 'http:';
    const effectiveAuthDomain = resolveClientAuthDomain(
      cfg.authDomain,
      proto,
      rawHost,
      env.FIREBASE_AUTH_PROXY_ENABLED === 'true'
    );

    res.json({
      apiKey: cfg.apiKey,
      authDomain: effectiveAuthDomain,
      projectId: cfg.projectId,
      appId: cfg.appId,
      storageBucket: cfg.storageBucket,
      messagingSenderId: cfg.messagingSenderId,
    });
  });

  app.use('/__/auth', express.raw({ type: '*/*', limit: '64kb' }), async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
      res.status(405).type('text/plain').send('Method Not Allowed');
      return;
    }

    const cfg = loadFirebaseRuntimeConfig(env);
    if (!cfg || !isTrustedFirebaseAuthDomain(cfg.authDomain)) {
      res.status(404).type('text/plain').send('Firebase Auth proxy unavailable.');
      return;
    }

    const fullPath = req.baseUrl + req.path;
    const safePath = sanitizeFirebaseAuthProxyPath(fullPath);
    if (!safePath) {
      res.status(400).type('text/plain').send('Invalid auth helper path.');
      return;
    }

    const queryIdx = req.originalUrl.indexOf('?');
    const querySuffix = queryIdx >= 0 ? req.originalUrl.slice(queryIdx) : '';
    const upstreamUrl = `https://${cfg.authDomain}${safePath}${querySuffix}`;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const upstreamHeaders: Record<string, string> = {};
      if (req.headers['accept']) upstreamHeaders['accept'] = String(req.headers['accept']);
      if (req.headers['accept-language']) {
        upstreamHeaders['accept-language'] = String(req.headers['accept-language']);
      }
      if (req.method === 'POST' && req.headers['content-type']) {
        upstreamHeaders['content-type'] = String(req.headers['content-type']);
      }

      const upstreamRes = await fetch(upstreamUrl, {
        method: req.method,
        headers: upstreamHeaders,
        body:
          req.method === 'POST' && Buffer.isBuffer(req.body) && req.body.length > 0
            ? new Uint8Array(req.body)
            : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });

      const contentType = upstreamRes.headers.get('content-type');
      const cacheControl = upstreamRes.headers.get('cache-control');
      const location = upstreamRes.headers.get('location');

      if (contentType) res.setHeader('Content-Type', contentType);
      if (cacheControl) res.setHeader('Cache-Control', cacheControl);
      if (location) res.setHeader('Location', location);

      const bodyBuffer = Buffer.from(await upstreamRes.arrayBuffer());
      res.status(upstreamRes.status).send(bodyBuffer);
    } catch {
      res.status(502).type('text/plain').send('Unable to reach Firebase Auth helper.');
    } finally {
      clearTimeout(timeout);
    }
  });
}
