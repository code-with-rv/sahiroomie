import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createSahiroomieApp } from '../serverApp';
import { DEFAULT_INSTAGRAM_APP_ID } from './serverAuthRoutes';

async function withAuthTestServer(
  options: {
    env?: Record<string, string | undefined>;
    firebaseTokenVerifier?: (
      idToken: string,
      projectId: string
    ) => Promise<{
      uid: string;
      email?: string;
      emailVerified: boolean;
      name?: string;
    } | null>;
  },
  fn: (baseUrl: string) => Promise<void>
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sahiroomie-auth-test-'));
  const app = createSahiroomieApp({
    dataDir: tmpDir,
    env: {
      NODE_ENV: 'test',
      SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      FIREBASE_API_KEY: 'test-firebase-api-key',
      FIREBASE_APP_ID: '1:594437954912:web:testappid',
      FIREBASE_AUTH_DOMAIN: 'gen-lang-client-0263525654.firebaseapp.com',
      FIREBASE_PROJECT_ID: 'gen-lang-client-0263525654',
      ADMIN_EMAILS: 'ravikumar2012002@gmail.com',
      INSTAGRAM_APP_ID: 'imrv_ig',
      INSTAGRAM_APP_SECRET: 'test-instagram-secret',
      APP_URL: 'https://ais-dev-example.run.app',
      PUBLIC_APP_URL: 'https://stale-domain.vercel.app',
      ...options.env,
    },
    firebaseTokenVerifier: options.firebaseTokenVerifier,
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('Google session exchange issues Bearer token, grants admin only to verified admin email, and supports logout revocation', async () => {
  await withAuthTestServer(
    {
      firebaseTokenVerifier: async (token) => {
        if (token === 'valid-user-token') {
          return {
            uid: 'uid-user-1',
            email: 'aarav@example.com',
            emailVerified: true,
            name: 'Aarav Sharma',
          };
        }
        if (token === 'valid-admin-token') {
          return {
            uid: 'uid-admin-1',
            email: 'ravikumar2012002@gmail.com',
            emailVerified: true,
            name: 'Ravi Kumar',
          };
        }
        return null;
      },
    },
    async (baseUrl) => {
      // 1. Invalid token -> 401
      const invalidRes = await fetch(`${baseUrl}/api/auth/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', firebaseIdToken: 'bad-token' }),
      });
      assert.equal(invalidRes.status, 401);

      // 2. Valid regular Google user -> role: user
      const userRes = await fetch(`${baseUrl}/api/auth/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', firebaseIdToken: 'valid-user-token' }),
      });
      assert.equal(userRes.status, 200);
      const userData = (await userRes.json()) as {
        token: string;
        user: { userId: string; role: string; provider: string; email: string };
      };
      assert.ok(userData.token);
      assert.equal(userData.user.userId, 'uid-user-1');
      assert.equal(userData.user.role, 'user');
      assert.equal(userData.user.provider, 'google');

      // 3. /api/auth/me confirms active session
      const meBefore = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${userData.token}` },
      });
      assert.equal(meBefore.status, 200);
      const meBeforeJson = (await meBefore.json()) as {
        authenticated: boolean;
        user: { userId: string };
      };
      assert.equal(meBeforeJson.authenticated, true);
      assert.equal(meBeforeJson.user.userId, 'uid-user-1');

      // 4. Logout revokes token
      const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${userData.token}` },
      });
      assert.equal(logoutRes.status, 200);

      const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${userData.token}` },
      });
      const meAfterJson = (await meAfter.json()) as { authenticated: boolean; user: unknown };
      assert.equal(meAfterJson.authenticated, false);
      assert.equal(meAfterJson.user, null);

      // 5. Verified admin email receives admin role
      const adminRes = await fetch(`${baseUrl}/api/auth/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', firebaseIdToken: 'valid-admin-token' }),
      });
      assert.equal(adminRes.status, 200);
      const adminData = (await adminRes.json()) as { user: { role: string } };
      assert.equal(adminData.user.role, 'admin');
    }
  );
});

test('Email session exchange validates email, never elevates to admin, and rejects unsupported providers', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    const invalidEmail = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'email', email: 'not-an-email' }),
    });
    assert.equal(invalidEmail.status, 400);

    // Even using the admin email via unverified email provider MUST stay role: user
    const emailRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'email',
        email: 'ravikumar2012002@gmail.com',
        name: 'Ravi',
      }),
    });
    assert.equal(emailRes.status, 200);
    const emailJson = (await emailRes.json()) as {
      token: string;
      user: { role: string; emailVerified: boolean; provider: string };
    };
    assert.ok(emailJson.token);
    assert.equal(emailJson.user.role, 'user');
    assert.equal(emailJson.user.emailVerified, false);
    assert.equal(emailJson.user.provider, 'email');

    const unsupported = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'facebook' }),
    });
    assert.equal(unsupported.status, 400);
  });
});

test('Instagram OAuth URL resolves numeric App ID fallback and APP_URL priority', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/auth/instagram/url`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      configured: boolean;
      url: string;
      callbackUrl: string;
    };
    assert.equal(data.configured, true);
    assert.equal(data.callbackUrl, 'https://ais-dev-example.run.app/auth/instagram/callback');

    const parsed = new URL(data.url);
    assert.equal(parsed.origin, 'https://www.instagram.com');
    assert.equal(parsed.pathname, '/oauth/authorize');
    assert.equal(parsed.searchParams.get('client_id'), DEFAULT_INSTAGRAM_APP_ID);
    assert.equal(
      parsed.searchParams.get('redirect_uri'),
      'https://ais-dev-example.run.app/auth/instagram/callback'
    );
    assert.ok((parsed.searchParams.get('state') || '').length >= 32);
  });
});

test('Instagram OAuth reports unconfigured cleanly when secret is absent', async () => {
  await withAuthTestServer({ env: { INSTAGRAM_APP_SECRET: '' } }, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/auth/instagram/url`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as { configured: boolean; callbackUrl: string; error?: string };
    assert.equal(data.configured, false);
    assert.equal(data.callbackUrl, 'https://ais-dev-example.run.app/auth/instagram/callback');
    assert.ok(data.error);
  });
});

test('Instagram callback validates state/error with BroadcastChannel handoff and claim rejects invalid tickets', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    // User denied consent
    const deniedRes = await fetch(`${baseUrl}/auth/instagram/callback?error=access_denied`);
    assert.equal(deniedRes.status, 200);
    const deniedHtml = await deniedRes.text();
    assert.match(deniedHtml, /SAHIROOMIE_INSTAGRAM_AUTH/);
    assert.match(deniedHtml, /BroadcastChannel/);
    assert.match(deniedHtml, /Instagram sign-in was cancelled/i);

    // Invalid state (also verify trailing slash route)
    const invalidStateRes = await fetch(
      `${baseUrl}/auth/instagram/callback/?code=abc123&state=forged-state`
    );
    assert.equal(invalidStateRes.status, 400);
    const invalidStateHtml = await invalidStateRes.text();
    assert.match(invalidStateHtml, /expired or invalid/i);

    // Invalid claim ticket -> 400
    const badClaim = await fetch(`${baseUrl}/api/auth/instagram/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: 'nonexistent-ticket' }),
    });
    assert.equal(badClaim.status, 400);
  });
});

test('Firebase runtime config defaults to real authDomain and exposes init.json cleanly', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    const cfgRes = await fetch(`${baseUrl}/api/firebase-config`);
    assert.equal(cfgRes.status, 200);
    const cfgData = (await cfgRes.json()) as {
      configured: boolean;
      sameOriginAuthProxy: boolean;
      config: { authDomain: string; projectId: string };
    };
    assert.equal(cfgData.configured, true);
    assert.equal(cfgData.sameOriginAuthProxy, false);
    assert.equal(cfgData.config.projectId, 'gen-lang-client-0263525654');
    assert.equal(cfgData.config.authDomain, 'gen-lang-client-0263525654.firebaseapp.com');

    const initRes = await fetch(`${baseUrl}/__/firebase/init.json`);
    assert.equal(initRes.status, 200);
    const initData = (await initRes.json()) as { authDomain: string; projectId: string };
    assert.equal(initData.authDomain, 'gen-lang-client-0263525654.firebaseapp.com');
    assert.equal(initData.projectId, 'gen-lang-client-0263525654');
  });
});
