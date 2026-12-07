import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { attachLiveVoiceBridge } from '../liveVoiceBridge.js';
import { createSahiroomieApp } from '../serverApp.js';
import {
  AdminCredentialStore,
  issueSessionToken,
  verifySessionToken,
} from './accessControl.js';

interface TestServerHandle {
  baseUrl: string;
  port: number;
  server: http.Server;
  dataDir: string;
  close: () => Promise<void>;
}

async function startTestServer(options?: {
  env?: Record<string, string | undefined>;
  firebaseUsersByToken?: Record<
    string,
    { uid: string; email?: string; emailVerified: boolean; name?: string }
  >;
  attachVoice?: boolean;
}): Promise<TestServerHandle> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sahiroomie-acl-test-'));
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'test',
    SESSION_SECRET: 'test-session-secret-for-unit-tests-only-32bytes',
    FIREBASE_PROJECT_ID: 'sahiroomie-test-proj',
    ...options?.env,
  };
  const adminStore = new AdminCredentialStore(path.join(dataDir, 'admin-auth.json'));
  const app = createSahiroomieApp({
    dataDir,
    env,
    adminCredentialStore: adminStore,
    firebaseTokenVerifier: async (idToken, expectedProjectId) => {
      assert.equal(expectedProjectId, 'sahiroomie-test-proj');
      return options?.firebaseUsersByToken?.[idToken] ?? null;
    },
  });

  const server = http.createServer(app);
  if (options?.attachVoice) {
    attachLiveVoiceBridge(server, env);
  }

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    server,
    dataDir,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function createEmailSession(baseUrl: string, email: string, name: string) {
  const res = await fetch(`${baseUrl}/api/auth/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'email', email, name, role: 'admin' }),
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('deny-by-default blocks unauthenticated requests to all protected and unknown /api/* routes', async () => {
  const srv = await startTestServer();
  try {
    // Public allowlisted endpoints remain reachable
    const publicListings = await fetch(`${srv.baseUrl}/api/listings`);
    assert.equal(publicListings.status, 200);

    const authMe = await fetch(`${srv.baseUrl}/api/auth/me`);
    assert.equal(authMe.status, 200);
    assert.deepEqual(await authMe.json(), { authenticated: false, user: null });

    // Every protected route AND unlisted /api/* route MUST return 401 when unauthenticated
    const protectedRequests: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'POST', path: '/api/listings', body: { title: 'Unauth Room' } },
      { method: 'DELETE', path: '/api/listings/lst-u-nonexistent' },
      { method: 'GET', path: '/api/messages' },
      { method: 'GET', path: '/api/messages?sessionId=guest' },
      { method: 'POST', path: '/api/messages', body: { chatId: 'c1', listingId: 'l1', text: 'hi' } },
      { method: 'POST', path: '/api/vibe-analysis', body: {} },
      { method: 'POST', path: '/api/kyc/initiate', body: { idType: 'PAN', idNumber: 'ABCDE1234F' } },
      { method: 'POST', path: '/api/kyc/verify', body: { transactionId: 'KYC-1', otp: '123456' } },
      { method: 'POST', path: '/api/reports', body: { targetType: 'Listing', targetName: 'X', reason: 'Spam' } },
      { method: 'GET', path: '/api/admin/moderation' },
      { method: 'PATCH', path: '/api/admin/moderation/rep-1', body: { status: 'Banned & Removed' } },
      { method: 'GET', path: '/api/unlisted-internal-endpoint' },
      { method: 'POST', path: '/api/unlisted-mutation', body: {} },
    ];

    for (const reqSpec of protectedRequests) {
      const res = await fetch(`${srv.baseUrl}${reqSpec.path}`, {
        method: reqSpec.method,
        headers: reqSpec.body ? { 'Content-Type': 'application/json' } : undefined,
        body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
      });
      assert.equal(
        res.status,
        401,
        `Expected 401 for unauthenticated ${reqSpec.method} ${reqSpec.path}, got ${res.status}`
      );
    }

    // Tampered Bearer token must also be rejected with 401
    const tampered = await fetch(`${srv.baseUrl}/api/messages`, {
      headers: { Authorization: 'Bearer invalid.tampered.token' },
    });
    assert.equal(tampered.status, 401);
  } finally {
    await srv.close();
  }
});

test('prevents privilege escalation and enforces server-side RBAC on admin endpoints', async () => {
  const srv = await startTestServer({
    firebaseUsersByToken: {
      'valid-regular-token': {
        uid: 'uid-regular-1',
        email: 'regular@example.com',
        emailVerified: true,
        name: 'Regular Seeker',
      },
      'valid-admin-token': {
        uid: 'uid-admin-1',
        email: 'ravikumar2012002@gmail.com',
        emailVerified: true,
        name: 'Primary Admin',
      },
      'unverified-admin-email-token': {
        uid: 'uid-unverified-1',
        email: 'ravikumar2012002@gmail.com',
        emailVerified: false,
        name: 'Unverified Email',
      },
    },
  });

  try {
    // 1. Self-service email sign-in CANNOT claim admin role even with admin email or role:'admin'
    const emailSess = await createEmailSession(srv.baseUrl, 'ravikumar2012002@gmail.com', 'Attempted Admin');
    assert.equal(emailSess.status, 200);
    assert.equal(emailSess.json.user.role, 'user');

    // 2. Regular email user is forbidden (403) from admin moderation endpoints
    const emailAdminGet = await fetch(`${srv.baseUrl}/api/admin/moderation`, {
      headers: { Authorization: `Bearer ${emailSess.json.token}` },
    });
    assert.equal(emailAdminGet.status, 403);

    const emailAdminPatch = await fetch(`${srv.baseUrl}/api/admin/moderation/rep-123`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emailSess.json.token}`,
      },
      body: JSON.stringify({ status: 'Banned & Removed' }),
    });
    assert.equal(emailAdminPatch.status, 403);

    // 3. Unverified Firebase email cannot receive admin role
    const unverifiedRes = await fetch(`${srv.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'google', firebaseIdToken: 'unverified-admin-email-token' }),
    });
    const unverifiedJson = await unverifiedRes.json();
    assert.equal(unverifiedRes.status, 200);
    assert.equal(unverifiedJson.user.role, 'user');

    // 4. Forged Firebase token is rejected with 401
    const forgedRes = await fetch(`${srv.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'google', firebaseIdToken: 'forged-jwt' }),
    });
    assert.equal(forgedRes.status, 401);

    // 5. Regular user submits a safety report (201)
    const reportRes = await fetch(`${srv.baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${emailSess.json.token}`,
      },
      body: JSON.stringify({
        targetType: 'Listing',
        targetName: 'Suspicious Listing',
        reason: 'Asked for advance deposit before visit',
      }),
    });
    assert.equal(reportRes.status, 201);
    const reportJson = await reportRes.json();
    assert.equal(reportJson.report.status, 'Pending');
    assert.equal(reportJson.report.reporterId, emailSess.json.user.userId);

    // 6. Verified Google primary admin receives admin role and can view & moderate reports
    const adminRes = await fetch(`${srv.baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'google', firebaseIdToken: 'valid-admin-token' }),
    });
    const adminJson = await adminRes.json();
    assert.equal(adminRes.status, 200);
    assert.equal(adminJson.user.role, 'admin');

    const queueRes = await fetch(`${srv.baseUrl}/api/admin/moderation`, {
      headers: { Authorization: `Bearer ${adminJson.token}` },
    });
    assert.equal(queueRes.status, 200);
    const queueJson = await queueRes.json();
    assert.equal(queueJson.items.length, 1);

    const patchRes = await fetch(`${srv.baseUrl}/api/admin/moderation/${reportJson.report.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminJson.token}`,
      },
      body: JSON.stringify({ status: 'Banned & Removed' }),
    });
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.item.status, 'Banned & Removed');
    assert.equal(patchJson.item.reviewedBy, 'uid-admin-1');

    // 7. Logout revokes Bearer token immediately server-side
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminJson.token}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/admin/moderation`, {
      headers: { Authorization: `Bearer ${adminJson.token}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await srv.close();
  }
});

test('enforces cross-user resource ownership on messages, listings, and KYC verification', async () => {
  const srv = await startTestServer();
  try {
    const userA = await createEmailSession(srv.baseUrl, 'alice@example.com', 'Alice');
    const userB = await createEmailSession(srv.baseUrl, 'bob@example.com', 'Bob');
    assert.equal(userA.status, 200);
    assert.equal(userB.status, 200);

    // 1. Message ownership & anti-spoofing
    const msgPost = await fetch(`${srv.baseUrl}/api/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.json.token}`,
      },
      body: JSON.stringify({
        chatId: 'chat-a1',
        listingId: 'lst-1',
        peerName: 'Host One',
        senderName: 'Alice',
        clientSessionId: userB.json.user.userId, // attempt to spoof Bob's session ID
        text: 'Private message from Alice',
      }),
    });
    assert.equal(msgPost.status, 201);
    const msgJson = await msgPost.json();
    // Server must bind clientSessionId to Alice, ignoring spoofed Bob ID
    assert.equal(msgJson.message.clientSessionId, userA.json.user.userId);

    // Bob trying to read Alice's messages by query param is rejected with 403
    const crossRead = await fetch(
      `${srv.baseUrl}/api/messages?sessionId=${encodeURIComponent(userA.json.user.userId)}`,
      { headers: { Authorization: `Bearer ${userB.json.token}` } }
    );
    assert.equal(crossRead.status, 403);

    // Bob's own message list does NOT leak Alice's message
    const bobRead = await fetch(`${srv.baseUrl}/api/messages`, {
      headers: { Authorization: `Bearer ${userB.json.token}` },
    });
    assert.equal(bobRead.status, 200);
    assert.equal((await bobRead.json()).messages.length, 0);

    // Alice can read her own message
    const aliceRead = await fetch(`${srv.baseUrl}/api/messages`, {
      headers: { Authorization: `Bearer ${userA.json.token}` },
    });
    assert.equal(aliceRead.status, 200);
    assert.equal((await aliceRead.json()).messages.length, 1);

    // 2. Listing ownership & anti-spoofing
    const createListingRes = await fetch(`${srv.baseUrl}/api/listings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.json.token}`,
      },
      body: JSON.stringify({
        title: 'Clean Sunny Room in Indiranagar',
        type: 'Room in a flat',
        city: 'Bengaluru',
        area: 'Indiranagar',
        rent: 12000,
        deposit: 24000,
        sizeSqFt: 160,
        lat: 12.9784,
        lng: 77.6408,
        host: { userId: userB.json.user.userId, name: 'Alice' }, // attempt to spoof owner
        photos: ['/src/assets/images/bangalore_pg_budget_room.jpg'],
      }),
    });
    assert.equal(createListingRes.status, 201);
    const createdListing = (await createListingRes.json()).listing;
    assert.equal(createdListing.host.userId, userA.json.user.userId);

    // Bob cannot delete Alice's listing (403)
    const bobDelete = await fetch(`${srv.baseUrl}/api/listings/${createdListing.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.json.token}` },
    });
    assert.equal(bobDelete.status, 403);

    // Alice can delete her own listing (200)
    const aliceDelete = await fetch(`${srv.baseUrl}/api/listings/${createdListing.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.json.token}` },
    });
    assert.equal(aliceDelete.status, 200);

    // 3. KYC transaction ownership enforcement
    const kycInit = await fetch(`${srv.baseUrl}/api/kyc/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.json.token}`,
      },
      body: JSON.stringify({
        userId: userB.json.user.userId, // spoof attempt ignored
        idType: 'PAN',
        idNumber: 'ABCDE1234F',
        dob: '1999-04-10',
      }),
    });
    assert.equal(kycInit.status, 200);
    const kycInitJson = await kycInit.json();
    assert.ok(kycInitJson.transactionId);
    assert.ok(kycInitJson.devPreviewKycOtp); // allowed in non-production test env

    // Bob trying to verify Alice's KYC transaction MUST get 403 Forbidden
    const bobKycVerify = await fetch(`${srv.baseUrl}/api/kyc/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userB.json.token}`,
      },
      body: JSON.stringify({
        transactionId: kycInitJson.transactionId,
        otp: kycInitJson.devPreviewKycOtp,
      }),
    });
    assert.equal(bobKycVerify.status, 403);

    // Alice completes her own KYC verification (200)
    const aliceKycVerify = await fetch(`${srv.baseUrl}/api/kyc/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userA.json.token}`,
      },
      body: JSON.stringify({
        transactionId: kycInitJson.transactionId,
        otp: kycInitJson.devPreviewKycOtp,
      }),
    });
    assert.equal(aliceKycVerify.status, 200);
  } finally {
    await srv.close();
  }
});

test('hides devPreviewKycOtp in production mode and enforces first-run admin claim + env override', async () => {
  const srvProd = await startTestServer({ env: { NODE_ENV: 'production' } });
  try {
    const user = await createEmailSession(srvProd.baseUrl, 'produser@example.com', 'Prod User');
    const kycInit = await fetch(`${srvProd.baseUrl}/api/kyc/initiate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${user.json.token}`,
      },
      body: JSON.stringify({ idType: 'PAN', idNumber: 'ABCDE1234F', dob: '1998-01-01' }),
    });
    assert.equal(kycInit.status, 200);
    const body = await kycInit.json();
    assert.equal(body.devPreviewKycOtp, undefined);

    // First-run admin claim succeeds once, then locks permanently
    const claim1 = await fetch(`${srvProd.baseUrl}/api/admin/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'SuperStrongPass123!' }),
    });
    assert.equal(claim1.status, 201);
    const claim1Json = await claim1.json();
    assert.equal(claim1Json.user.role, 'admin');

    const claim2 = await fetch(`${srvProd.baseUrl}/api/admin/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'AttackerTakeover123!' }),
    });
    assert.equal(claim2.status, 409);

    // Wrong passcode rejected (401), right passcode accepted (200)
    const badLogin = await fetch(`${srvProd.baseUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'WrongPasscode999' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${srvProd.baseUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'SuperStrongPass123!' }),
    });
    assert.equal(goodLogin.status, 200);
    assert.equal((await goodLogin.json()).user.role, 'admin');
  } finally {
    await srvProd.close();
  }

  // Env ADMIN_PASSCODE overrides claim flow
  const srvEnvAdmin = await startTestServer({
    env: { ADMIN_PASSCODE: 'EnvConfiguredSecret#99' },
  });
  try {
    const statusRes = await fetch(`${srvEnvAdmin.baseUrl}/api/admin/auth/status`);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.mode, 'env');

    const claimBlocked = await fetch(`${srvEnvAdmin.baseUrl}/api/admin/auth/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'OverrideAttempt123' }),
    });
    assert.equal(claimBlocked.status, 409);

    const envLogin = await fetch(`${srvEnvAdmin.baseUrl}/api/admin/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'EnvConfiguredSecret#99' }),
    });
    assert.equal(envLogin.status, 200);
  } finally {
    await srvEnvAdmin.close();
  }
});

test('WebSocket /api/live-voice rejects unauthenticated and invalid-token upgrade requests with 401', async () => {
  const srv = await startTestServer({ attachVoice: true });
  try {
    const attemptWs = (wsUrl: string): Promise<number> =>
      new Promise((resolve) => {
        const ws = new WebSocket(wsUrl, {
          headers: { Origin: `http://127.0.0.1:${srv.port}` },
        });
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode || 0);
        });
        ws.on('open', () => {
          ws.close();
          resolve(101);
        });
        ws.on('error', () => {
          // Handled by unexpected-response
        });
      });

    const unauthStatus = await attemptWs(`ws://127.0.0.1:${srv.port}/api/live-voice?city=Bengaluru&lang=en`);
    assert.equal(unauthStatus, 401);

    const invalidTokenStatus = await attemptWs(
      `ws://127.0.0.1:${srv.port}/api/live-voice?city=Bengaluru&lang=en&token=bad.token.value`
    );
    assert.equal(invalidTokenStatus, 401);

    // Valid token passes upgrade check (101)
    const { token } = issueSessionToken(
      {
        sub: 'USR-WS-TEST',
        role: 'user',
        provider: 'email',
        emailVerified: false,
        name: 'WS Tester',
      },
      { SESSION_SECRET: 'test-session-secret-for-unit-tests-only-32bytes' }
    );
    assert.ok(
      verifySessionToken(token, { SESSION_SECRET: 'test-session-secret-for-unit-tests-only-32bytes' })
    );
    const validStatus = await attemptWs(
      `ws://127.0.0.1:${srv.port}/api/live-voice?city=Bengaluru&lang=en&token=${encodeURIComponent(token)}`
    );
    assert.equal(validStatus, 101);
  } finally {
    await srv.close();
  }
});

test('Instagram OAuth URL uses numeric App ID 1147441484700518 and active APP_URL even if handle or separate PUBLIC_APP_URL are set', async () => {
  const srv = await startTestServer({
    env: {
      INSTAGRAM_APP_ID: 'imrv_ig',
      INSTAGRAM_APP_SECRET: 'test-only-instagram-secret-placeholder',
      APP_URL: 'https://ais-dev-test.run.app',
      PUBLIC_APP_URL: 'https://sahiroomie.vercel.app',
    },
  });
  try {
    const res = await fetch(`${srv.baseUrl}/api/auth/instagram/url`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.configured, true);
    assert.equal(data.callbackUrl, 'https://ais-dev-test.run.app/auth/instagram/callback');
    const authUrl = new URL(data.url);
    assert.equal(authUrl.searchParams.get('client_id'), '1147441484700518');
    assert.equal(
      authUrl.searchParams.get('redirect_uri'),
      'https://ais-dev-test.run.app/auth/instagram/callback'
    );
  } finally {
    await srv.close();
  }
});


