import { isAllowedOAuthPopupOrigin } from '../utils/serverSecurity';
import { setAuthSession, type ServerSessionUser } from './session';

export interface InstagramAuthProfile {
  instagramId: string;
  username: string;
  name: string;
  photoUrl: string;
}

interface InstagramAuthorizeResponse {
  configured: boolean;
  url?: string;
  callbackUrl?: string;
  error?: string;
}

let cachedAuthResponse: InstagramAuthorizeResponse | null = null;

async function requestInstagramAuthUrl(): Promise<InstagramAuthorizeResponse> {
  const res = await fetch('/api/auth/instagram/url', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  const data = (await res.json().catch(() => ({}))) as InstagramAuthorizeResponse;
  if (!res.ok || !data.configured || !data.url) {
    return {
      configured: false,
      callbackUrl: data.callbackUrl,
      error:
        data.error ||
        'Instagram Sign-In needs INSTAGRAM_APP_SECRET in AI Studio Secrets (Meta for Developers).',
    };
  }
  return data;
}

export function preloadInstagramAuth(): void {
  void requestInstagramAuthUrl()
    .then((resp) => {
      cachedAuthResponse = resp;
    })
    .catch(() => {
      cachedAuthResponse = null;
    });
}

function buildPopupFeatures(): string {
  const width = 520;
  const height = 680;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  return `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`;
}

/**
 * Starts Instagram OAuth 2.0 in a centered popup window directly on the user's click gesture.
 * Listens on both postMessage and same-origin BroadcastChannel so COOP headers never break handoff.
 */
export async function signInWithInstagram(): Promise<InstagramAuthProfile> {
  const features = buildPopupFeatures();
  let popup: Window | null = null;

  if (cachedAuthResponse?.configured && cachedAuthResponse.url) {
    const authUrl = cachedAuthResponse.url;
    cachedAuthResponse = null;
    popup = window.open(authUrl, 'sahiroomie_instagram_oauth', features);
    preloadInstagramAuth();
  } else {
    // Open popup synchronously inside click gesture before awaiting network response
    popup = window.open('about:blank', 'sahiroomie_instagram_oauth', features);
    const resp = await requestInstagramAuthUrl();
    if (!resp.configured || !resp.url) {
      try {
        if (popup && !popup.closed) popup.close();
      } catch {
        // Ignore cross-window close errors
      }
      throw new Error(
        resp.error ||
          'Instagram Sign-In needs INSTAGRAM_APP_SECRET in AI Studio Secrets (Meta for Developers).'
      );
    }
    if (popup && !popup.closed) {
      popup.location.href = resp.url;
    }
  }

  if (!popup) {
    throw new Error(
      'Instagram sign-in popup was blocked by your browser. Allow popups for this site and try again.'
    );
  }

  const ticket = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let channel: BroadcastChannel | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onPopupMessage);
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore BroadcastChannel close errors
        }
        channel = null;
      }
      window.clearInterval(closedPoll);
      window.clearTimeout(timeoutId);
    };

    const doneResolve = (val: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const doneReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const handleAuthPayload = (
      msg: {
        type?: string;
        status?: string;
        ticket?: string;
        error?: string;
      } | null
    ) => {
      if (!msg || msg.type !== 'SAHIROOMIE_INSTAGRAM_AUTH') return;
      if (msg.status === 'success' && msg.ticket) {
        doneResolve(String(msg.ticket));
      } else {
        doneReject(
          new Error(msg.error || 'Instagram sign-in was cancelled or could not be completed.')
        );
      }
    };

    const onPopupMessage = (event: MessageEvent) => {
      if (!isAllowedOAuthPopupOrigin(event.origin, window.location.origin)) return;
      handleAuthPayload(
        event.data as {
          type?: string;
          status?: string;
          ticket?: string;
          error?: string;
        } | null
      );
    };

    window.addEventListener('message', onPopupMessage);

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('sahiroomie_instagram_auth');
        channel.onmessage = (event: MessageEvent) => {
          handleAuthPayload(
            event.data as {
              type?: string;
              status?: string;
              ticket?: string;
              error?: string;
            } | null
          );
        };
      } catch {
        channel = null;
      }
    }

    const closedPoll = window.setInterval(() => {
      try {
        if (popup.closed) {
          doneReject(
            new Error('Instagram sign-in window was closed. Try again or continue with email.')
          );
        }
      } catch {
        // Ignore cross-origin window access while navigating on instagram.com
      }
    }, 300);

    const timeoutId = window.setTimeout(() => {
      try {
        if (!popup.closed) popup.close();
      } catch {
        // Ignore close errors
      }
      doneReject(new Error('Instagram sign-in timed out. Please try again.'));
    }, 180_000);
  });

  const claimRes = await fetch('/api/auth/instagram/claim', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ ticket }),
  });

  const claimPayload = (await claimRes.json().catch(() => ({}))) as {
    success?: boolean;
    user?: InstagramAuthProfile;
    token?: string;
    session?: ServerSessionUser;
    error?: string;
  };

  if (!claimRes.ok || !claimPayload.success || !claimPayload.user) {
    throw new Error(claimPayload.error || 'Could not complete Instagram Sign-In.');
  }

  if (claimPayload.token && claimPayload.session) {
    setAuthSession(claimPayload.token, claimPayload.session);
  }

  return claimPayload.user;
}
