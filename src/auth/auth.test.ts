import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createSahiroomieApp } from '../serverApp';

async function withAuthTestServer(
  options: {
    env?: Record<string, string | undefined>;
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
      ADMIN_PASSCODE: 'super-secret-admin-passcode',
      APP_URL: 'https://ais-dev-example.run.app',
      ...options.env,
    },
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

test('Email session exchange validates email, issues Bearer token, supports /api/auth/me and logout revocation, and never elevates to admin', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    const invalidEmail = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'email', email: 'not-an-email' }),
    });
    assert.equal(invalidEmail.status, 400);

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
      user: { userId: string; role: string; emailVerified: boolean; provider: string };
    };
    assert.ok(emailJson.token);
    assert.equal(emailJson.user.role, 'user');
    assert.equal(emailJson.user.emailVerified, false);
    assert.equal(emailJson.user.provider, 'email');

    // /api/auth/me confirms active session
    const meBefore = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${emailJson.token}` },
    });
    assert.equal(meBefore.status, 200);
    const meBeforeJson = (await meBefore.json()) as {
      authenticated: boolean;
      user: { userId: string };
    };
    assert.equal(meBeforeJson.authenticated, true);
    assert.equal(meBeforeJson.user.userId, emailJson.user.userId);

    // Logout revokes token immediately
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${emailJson.token}` },
    });
    assert.equal(logoutRes.status, 200);

    const meAfter = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${emailJson.token}` },
    });
    const meAfterJson = (await meAfter.json()) as { authenticated: boolean; user: unknown };
    assert.equal(meAfterJson.authenticated, false);
    assert.equal(meAfterJson.user, null);
  });
});

test('Removed Google and Instagram login providers and endpoints are rejected', async () => {
  await withAuthTestServer({}, async (baseUrl) => {
    for (const provider of ['google', 'instagram', 'facebook']) {
      const res = await fetch(`${baseUrl}/api/auth/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider }),
      });
      assert.equal(res.status, 400);
    }

    // Removed OAuth API endpoints are denied by default (401)
    assert.equal((await fetch(`${baseUrl}/api/auth/google/url`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/auth/instagram/url`)).status, 401);
    assert.equal(
      (
        await fetch(`${baseUrl}/api/auth/google/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: 'abc' }),
        })
      ).status,
      401
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/auth/instagram/claim`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket: 'abc' }),
        })
      ).status,
      401
    );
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
