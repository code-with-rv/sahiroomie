import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
  isAdminEmail,
  issueSessionToken,
  revokeSessionToken,
  verifyFirebaseIdToken,
  type AuthenticatedRequest,
  type AuthSessionClaims,
  type FirebaseIdTokenVerifier,
} from '../utils/accessControl.js';
import { validateEmail } from '../utils/compatibility.js';
import {
  FixedWindowRateLimiter,
  buildInstagramAuthUrl,
  escapeHtmlAttr,
  getClientIp,
  isSafeHttpsImageUrl,
  isTrustedFirebaseAuthDomain,
  resolveClientAuthDomain,
  resolveInstagramAppId,
  resolveOAuthOrigin,
  safeSerializeJsonLd,
  sanitizeFirebaseAuthProxyPath,
  sanitizeInstagramHandle,
  stripControlChars,
} from '../utils/serverSecurity.js';

export const DEFAULT_INSTAGRAM_APP_ID = '1147441484700518';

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

function pruneExpiringMap<T extends { expiresAt: number }>(map: Map<string, T>, maxEntries = 500) {
  const now = Date.now();
  if (map.size < maxEntries) return;
  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt <= now) map.delete(key);
  }
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey) map.delete(oldestKey);
  }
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

function renderInstagramCallbackHtml(
  payload: {
    type: 'SAHIROOMIE_INSTAGRAM_AUTH';
    status: 'success' | 'error';
    ticket?: string;
    error?: string;
  },
  targetOrigin: string
): string {
  const serializedPayload = safeSerializeJsonLd(payload);
  const serializedOrigin = safeSerializeJsonLd(targetOrigin);
  const title =
    payload.status === 'success'
      ? 'Instagram connected'
      : escapeHtmlAttr(payload.error || 'Instagram sign-in could not be completed.');
  const subtitle =
    payload.status === 'success'
      ? 'Returning you to Sahiroomie...'
      : 'You can close this window and try again in Sahiroomie.';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sahiroomie — Instagram Sign-In</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #0b0f19; color: #f8fafc; padding: 24px; text-align: center; }
      .box { max-width: 360px; background: #131826; border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 24px; }
      h1 { font-size: 16px; margin: 0 0 8px; }
      p { font-size: 13px; color: #94a3b8; margin: 0; line-height: 1.5; }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>${title}</h1>
      <p>${subtitle}</p>
    </div>
    <script>
      (function () {
        var payload = ${serializedPayload};
        var targetOrigin = ${serializedOrigin};
        var delivered = false;
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var ch = new BroadcastChannel('sahiroomie_instagram_auth');
            ch.postMessage(payload);
            setTimeout(function () { ch.close(); }, 100);
            delivered = true;
          }
        } catch (err) {}
        try {
          if (window.opener && !window.opener.closed && targetOrigin) {
            window.opener.postMessage(payload, targetOrigin);
            delivered = true;
          }
        } catch (err) {}
        if (delivered) {
          setTimeout(function () { window.close(); }, 180);
          return;
        }
        if (payload.status === 'success') {
          setTimeout(function () { window.location.href = '/'; }, 700);
        }
      })();
    </script>
  </body>
</html>`;
}

export function registerAuthRoutes(
  app: express.Express,
  options: RegisterAuthRoutesOptions
): void {
  const { env } = options;
  const firebaseTokenVerifier = options.firebaseTokenVerifier || verifyFirebaseIdToken;

  const authRateLimiter = new FixedWindowRateLimiter(30, 10 * 60 * 1000);
  const configRateLimiter = new FixedWindowRateLimiter(60, 5 * 60 * 1000);
  const oauthRateLimiter = new FixedWindowRateLimiter(20, 10 * 60 * 1000);

  const instagramStates = new Map<
    string,
    { redirectUri: string; origin: string; expiresAt: number }
  >();
  const instagramTickets = new Map<
    string,
    {
      user: {
        instagramId: string;
        username: string;
        name: string;
        photoUrl: string;
      };
      expiresAt: number;
    }
  >();

  // --- Session Exchange (Google ID Token & Email) ---

  app.post('/api/auth/session', createRateLimitMiddleware(authRateLimiter), async (req, res) => {
    if (!isSameSiteBrowserRequest(req)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');

    const provider = String(req.body?.provider || '').trim().toLowerCase();

    if (provider === 'google') {
      const firebaseIdToken = String(req.body?.firebaseIdToken || '').trim();
      const cfg = loadFirebaseRuntimeConfig(env);
      const projectId = cfg?.projectId || String(env.FIREBASE_PROJECT_ID || '').trim();
      if (!firebaseIdToken || !projectId) {
        res.status(401).json({ error: 'Valid Google sign-in credential is required.' });
        return;
      }

      const verified = await firebaseTokenVerifier(firebaseIdToken, projectId);
      if (!verified) {
        res.status(401).json({ error: 'Could not verify Google sign-in token.' });
        return;
      }

      const role = isAdminEmail(verified.email, verified.emailVerified, env) ? 'admin' : 'user';
      const { token, claims } = issueSessionToken(
        {
          sub: verified.uid,
          role,
          provider: 'google',
          email: verified.email,
          emailVerified: verified.emailVerified,
          name: verified.name || verified.email?.split('@')[0] || 'Google Member',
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

  // --- Firebase Web Runtime Config & Optional Same-Origin Auth Proxy ---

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

  // --- Instagram OAuth 2.0 (Meta Instagram Login — Popup Flow) ---

  app.get('/api/auth/instagram/url', createRateLimitMiddleware(oauthRateLimiter), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const origin = resolveOAuthOrigin(req, env);
    const redirectUri = `${origin}/auth/instagram/callback`;
    const clientId = resolveInstagramAppId(env.INSTAGRAM_APP_ID, DEFAULT_INSTAGRAM_APP_ID);
    const clientSecret = String(env.INSTAGRAM_APP_SECRET || '').trim();

    if (!clientId || !clientSecret) {
      res.status(200).json({
        configured: false,
        callbackUrl: redirectUri,
        error:
          'Instagram Sign-In needs INSTAGRAM_APP_SECRET in AI Studio Secrets (Meta for Developers).',
      });
      return;
    }

    const state = crypto.randomBytes(24).toString('hex');
    pruneExpiringMap(instagramStates);
    instagramStates.set(state, {
      redirectUri,
      origin,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    const url = buildInstagramAuthUrl({ clientId, redirectUri, state });
    res.json({
      configured: true,
      url,
      callbackUrl: redirectUri,
    });
  });

  app.get(
    ['/auth/instagram/callback', '/auth/instagram/callback/'],
    createRateLimitMiddleware(oauthRateLimiter),
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const fallbackOrigin = resolveOAuthOrigin(req, env);

      const errorParam = String(req.query.error || '').trim();
      if (errorParam) {
        res.status(200).type('text/html').send(
          renderInstagramCallbackHtml(
            {
              type: 'SAHIROOMIE_INSTAGRAM_AUTH',
              status: 'error',
              error:
                errorParam === 'access_denied'
                  ? 'Instagram sign-in was cancelled.'
                  : 'Instagram sign-in could not be completed.',
            },
            fallbackOrigin
          )
        );
        return;
      }

      const code = String(req.query.code || '').trim();
      const state = String(req.query.state || '').trim();
      const storedState = state ? instagramStates.get(state) : undefined;
      if (state) instagramStates.delete(state);
      const targetOrigin = storedState?.origin || fallbackOrigin;

      if (!code || !storedState || storedState.expiresAt < Date.now()) {
        res.status(400).type('text/html').send(
          renderInstagramCallbackHtml(
            {
              type: 'SAHIROOMIE_INSTAGRAM_AUTH',
              status: 'error',
              error: 'Instagram login session expired or invalid. Please try again.',
            },
            targetOrigin
          )
        );
        return;
      }

      const clientId = resolveInstagramAppId(env.INSTAGRAM_APP_ID, DEFAULT_INSTAGRAM_APP_ID);
      const clientSecret = String(env.INSTAGRAM_APP_SECRET || '').trim();
      if (!clientId || !clientSecret) {
        res.status(503).type('text/html').send(
          renderInstagramCallbackHtml(
            {
              type: 'SAHIROOMIE_INSTAGRAM_AUTH',
              status: 'error',
              error: 'Instagram Sign-In is not configured on the server.',
            },
            targetOrigin
          )
        );
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const tokenBody = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          redirect_uri: storedState.redirectUri,
          code,
        });

        const tokenRes = await fetch('https://api.instagram.com/oauth/access_token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenBody.toString(),
          signal: controller.signal,
        });

        if (!tokenRes.ok) {
          throw new Error('TOKEN_EXCHANGE_FAILED');
        }

        const tokenJson = (await tokenRes.json()) as {
          access_token?: string;
          user_id?: string | number;
          data?: Array<{ access_token?: string; user_id?: string | number }>;
        };
        const accessToken = tokenJson.access_token || tokenJson.data?.[0]?.access_token || '';
        const fallbackId = String(tokenJson.user_id || tokenJson.data?.[0]?.user_id || '');
        if (!accessToken) {
          throw new Error('MISSING_ACCESS_TOKEN');
        }

        const profileRes = await fetch(
          'https://graph.instagram.com/v21.0/me?fields=user_id,username,name,profile_picture_url',
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: controller.signal,
          }
        );

        let profileData: Record<string, unknown> = {};
        if (profileRes.ok) {
          const parsedProfile = (await profileRes.json()) as Record<string, unknown>;
          if (Array.isArray(parsedProfile.data) && parsedProfile.data[0]) {
            profileData = parsedProfile.data[0] as Record<string, unknown>;
          } else {
            profileData = parsedProfile;
          }
        }

        const rawId = stripControlChars(profileData.user_id || profileData.id || fallbackId, 48);
        const username = sanitizeInstagramHandle(profileData.username);
        const displayName =
          stripControlChars(profileData.name, 80) ||
          (username ? username.replace(/[._]+/g, ' ') : 'Instagram Member');
        const photoUrl = isSafeHttpsImageUrl(profileData.profile_picture_url);

        const ticket = crypto.randomBytes(24).toString('hex');
        pruneExpiringMap(instagramTickets);
        instagramTickets.set(ticket, {
          user: {
            instagramId: rawId || crypto.randomBytes(8).toString('hex'),
            username,
            name: displayName,
            photoUrl,
          },
          expiresAt: Date.now() + 2 * 60 * 1000,
        });

        res.status(200).type('text/html').send(
          renderInstagramCallbackHtml(
            {
              type: 'SAHIROOMIE_INSTAGRAM_AUTH',
              status: 'success',
              ticket,
            },
            targetOrigin
          )
        );
      } catch {
        res.status(502).type('text/html').send(
          renderInstagramCallbackHtml(
            {
              type: 'SAHIROOMIE_INSTAGRAM_AUTH',
              status: 'error',
              error: 'Could not verify your Instagram account. Please try again.',
            },
            targetOrigin
          )
        );
      } finally {
        clearTimeout(timeout);
      }
    }
  );

  app.post('/api/auth/instagram/claim', createRateLimitMiddleware(oauthRateLimiter), (req, res) => {
    if (!isSameSiteBrowserRequest(req)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    const ticket = String(req.body?.ticket || '').trim();
    const record = ticket ? instagramTickets.get(ticket) : undefined;
    if (ticket) instagramTickets.delete(ticket);

    if (!record || record.expiresAt < Date.now()) {
      res.status(400).json({ error: 'Instagram login ticket expired. Please sign in again.' });
      return;
    }

    const { token, claims } = issueSessionToken(
      {
        sub: `IG-${record.user.instagramId}`,
        role: 'user',
        provider: 'instagram',
        emailVerified: false,
        name: record.user.name,
      },
      env
    );

    res.json({
      success: true,
      user: record.user,
      token,
      session: serializeSessionUser(claims),
    });
  });
}
