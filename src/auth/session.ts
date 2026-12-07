import type { User } from 'firebase/auth';

export interface ServerSessionUser {
  userId: string;
  role: 'user' | 'admin';
  provider: 'google' | 'instagram' | 'email' | 'admin-passcode';
  email?: string;
  emailVerified: boolean;
  name: string;
}

type SessionListener = (user: ServerSessionUser | null) => void;

// Keep Bearer tokens strictly in memory (never in localStorage or sessionStorage)
let currentToken: string | null = null;
let currentSessionUser: ServerSessionUser | null = null;
const listeners = new Set<SessionListener>();

function emitSessionChange() {
  for (const listener of listeners) {
    try {
      listener(currentSessionUser);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getAuthToken(): string | null {
  return currentToken;
}

export function getServerSessionUser(): ServerSessionUser | null {
  return currentSessionUser;
}

export function getAuthHeaders(): Record<string, string> {
  return currentToken ? { Authorization: `Bearer ${currentToken}` } : {};
}

export function setAuthSession(token: string, user: ServerSessionUser): void {
  currentToken = token;
  currentSessionUser = user;
  emitSessionChange();
}

export function clearAuthSession(): void {
  currentToken = null;
  currentSessionUser = null;
  emitSessionChange();
}

export function subscribeServerSession(listener: SessionListener): () => void {
  listeners.add(listener);
  listener(currentSessionUser);
  return () => {
    listeners.delete(listener);
  };
}

export async function establishGoogleServerSession(
  firebaseUser: User
): Promise<ServerSessionUser | null> {
  try {
    const firebaseIdToken = await firebaseUser.getIdToken();
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        provider: 'google',
        firebaseIdToken,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      user?: ServerSessionUser;
    };
    if (!res.ok || !data.token || !data.user) {
      return null;
    }
    setAuthSession(data.token, data.user);
    return data.user;
  } catch {
    return null;
  }
}

export async function establishEmailServerSession(payload: {
  email: string;
  name?: string;
}): Promise<ServerSessionUser | null> {
  try {
    const res = await fetch('/api/auth/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        provider: 'email',
        email: payload.email,
        name: payload.name || '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      user?: ServerSessionUser;
    };
    if (!res.ok || !data.token || !data.user) {
      return null;
    }
    setAuthSession(data.token, data.user);
    return data.user;
  } catch {
    return null;
  }
}

export async function logoutServerSession(): Promise<void> {
  const token = currentToken;
  clearAuthSession();
  if (!token) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Session already cleared locally
  }
}
