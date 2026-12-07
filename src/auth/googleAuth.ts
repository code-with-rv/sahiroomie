import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { resolveClientAuthDomain } from '../utils/serverSecurity';
import { establishGoogleServerSession } from './session';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
  messagingSenderId: string;
}

export interface GoogleAuthRuntime {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  provider: GoogleAuthProvider;
  config: FirebaseWebConfig;
}

let cachedRuntime: GoogleAuthRuntime | null = null;
let runtimePromise: Promise<GoogleAuthRuntime | null> | null = null;

async function fetchFirebaseConfig(): Promise<{
  config: FirebaseWebConfig;
  sameOriginAuthProxy: boolean;
} | null> {
  try {
    const res = await fetch('/api/firebase-config', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      configured?: boolean;
      sameOriginAuthProxy?: boolean;
      config?: FirebaseWebConfig;
    };
    if (!data.configured || !data.config?.apiKey || !data.config?.projectId || !data.config?.appId) {
      return null;
    }
    return {
      config: data.config,
      sameOriginAuthProxy: Boolean(data.sameOriginAuthProxy),
    };
  } catch {
    return null;
  }
}

export async function getGoogleAuthRuntime(): Promise<GoogleAuthRuntime | null> {
  if (cachedRuntime) return cachedRuntime;
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const payload = await fetchFirebaseConfig();
      if (!payload) return null;

      const { config, sameOriginAuthProxy } = payload;
      const effectiveAuthDomain =
        typeof window !== 'undefined'
          ? resolveClientAuthDomain(
              config.authDomain,
              window.location.protocol,
              window.location.host,
              sameOriginAuthProxy
            )
          : config.authDomain;

      const app = initializeApp({
        apiKey: config.apiKey,
        authDomain: effectiveAuthDomain,
        projectId: config.projectId,
        appId: config.appId,
        storageBucket: config.storageBucket || undefined,
        messagingSenderId: config.messagingSenderId || undefined,
      });

      const auth = getAuth(app);
      const db =
        config.firestoreDatabaseId && config.firestoreDatabaseId !== '(default)'
          ? getFirestore(app, config.firestoreDatabaseId)
          : getFirestore(app);

      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });

      cachedRuntime = { app, auth, db, provider, config };
      return cachedRuntime;
    })();
  }
  const result = await runtimePromise;
  if (!result) runtimePromise = null;
  return result;
}

export function preloadGoogleAuth(): void {
  void getGoogleAuthRuntime();
}

export function getCurrentGoogleUser(): User | null {
  return cachedRuntime?.auth.currentUser || null;
}

export function subscribeGoogleAuth(callback: (user: User | null) => void): () => void {
  let unsubscribeInner: (() => void) | null = null;
  let cancelled = false;

  void getGoogleAuthRuntime().then((runtime) => {
    if (cancelled || !runtime) return;
    unsubscribeInner = onAuthStateChanged(runtime.auth, callback);
  });

  return () => {
    cancelled = true;
    if (unsubscribeInner) unsubscribeInner();
  };
}

/**
 * Triggers Google Sign-In via Firebase popup, then exchanges the verified ID token
 * for an authenticated server session.
 */
export async function signInWithGoogle(): Promise<User> {
  const runtime = cachedRuntime || (await getGoogleAuthRuntime());
  if (!runtime) {
    throw new Error('Google Sign-In is not configured on this server yet.');
  }

  const result = await signInWithPopup(runtime.auth, runtime.provider);
  const user = result.user;
  await establishGoogleServerSession(user);
  return user;
}

export async function signOutGoogle(): Promise<void> {
  const runtime = cachedRuntime;
  if (!runtime) return;
  try {
    await signOut(runtime.auth);
  } catch {
    // Ignore sign-out errors when offline
  }
}

export function formatGoogleAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const message =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message || '')
      : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in window was closed before completing. Try again or continue with email.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google sign-in popup. Allow popups for this site and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.host : 'this domain';
    return `Domain "${host}" is not authorized in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (
    code === 'auth/requests-from-referer-are-blocked' ||
    code === 'auth/api-key-not-valid' ||
    /referer.*blocked|API_KEY_HTTP_REFERRER_BLOCKED|403/i.test(message)
  ) {
    const host = typeof window !== 'undefined' ? window.location.host : 'this app URL';
    return `Google Sign-In is blocked by your Google Cloud API key HTTP referrer restriction. Add "${host}/*" and "gen-lang-client-0263525654.firebaseapp.com/*" in Google Cloud Console → APIs & Services → Credentials.`;
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while reaching Google Sign-In. Check your connection or continue with email.';
  }
  if (message && !message.startsWith('Firebase:')) {
    return message;
  }
  return 'Could not complete Google Sign-In. Please try again or continue with email.';
}
