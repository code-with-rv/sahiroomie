import React, { useCallback, useEffect, useState } from 'react';
import { getAuthHeaders, setAuthSession, type ServerSessionUser } from '../auth/session';
import type { ModerationItem } from '../types/sahiroomie';
import { Icon } from './Icon';

interface AdminModerationModalProps {
  title: string;
  isAdmin: boolean;
  moderationQueue: ModerationItem[];
  onQueueLoaded: (items: ModerationItem[]) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export const AdminModerationModal: React.FC<AdminModerationModalProps> = ({
  title,
  isAdmin,
  moderationQueue,
  onQueueLoaded,
  onClose,
  onToast,
}) => {
  const [adminMode, setAdminMode] = useState<'loading' | 'env' | 'claimed' | 'unclaimed'>('loading');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const fetchQueue = useCallback(async () => {
    setLoadingQueue(true);
    setErrorMsg('');
    try {
      const res = await fetch('/api/admin/moderation', {
        method: 'GET',
        headers: { Accept: 'application/json', ...getAuthHeaders() },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(data?.error || 'Admin access required.');
        return;
      }
      if (Array.isArray(data?.items)) {
        onQueueLoaded(data.items as ModerationItem[]);
      }
    } catch {
      setErrorMsg('Could not load moderation queue.');
    } finally {
      setLoadingQueue(false);
    }
  }, [onQueueLoaded]);

  useEffect(() => {
    let active = true;
    fetch('/api/admin/auth/status', {
      method: 'GET',
      headers: { Accept: 'application/json', ...getAuthHeaders() },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setAdminMode(data.mode === 'env' || data.mode === 'claimed' ? data.mode : 'unclaimed');
      })
      .catch(() => {
        if (active) setAdminMode('claimed');
      });
    return () => {
      active = false;
    };
  }, [isAdmin]);

  useEffect(() => {
    if (isAdmin) {
      void fetchQueue();
    }
  }, [isAdmin, fetchQueue]);

  const handleClaimOrLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (adminMode === 'unclaimed' && passcode !== confirmPasscode) {
      setErrorMsg('Passcodes do not match.');
      return;
    }

    setBusy(true);
    try {
      const endpoint = adminMode === 'unclaimed' ? '/api/admin/auth/claim' : '/api/admin/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token || !data?.user) {
        setErrorMsg(data?.error || 'Admin verification failed.');
        return;
      }
      setAuthSession(String(data.token), data.user as ServerSessionUser);
      setPasscode('');
      setConfirmPasscode('');
      onToast(
        adminMode === 'unclaimed'
          ? 'Admin passcode set & verified!'
          : 'Admin session verified!'
      );
    } catch {
      setErrorMsg('Could not verify admin credentials.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateStatus = async (id: string, status: ModerationItem['status']) => {
    setErrorMsg('');
    try {
      const res = await fetch(`/api/admin/moderation/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorMsg(data?.error || 'Could not record moderation action.');
        return;
      }
      onQueueLoaded(
        moderationQueue.map((item) => (item.id === id ? { ...item, status } : item))
      );
      onToast(status === 'Banned & Removed' ? 'Listing/User banned' : 'Action recorded');
    } catch {
      setErrorMsg('Could not reach moderation server.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3">
      <div
        className="w-full max-w-md p-4 rounded-2xl space-y-3 modal-slide-up max-h-[85dvh] overflow-y-auto"
        style={{ backgroundColor: 'var(--bg)' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-base font-extrabold">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close admin panel"
            className="w-10 h-10 flex items-center justify-center"
          >
            <Icon name="close" />
          </button>
        </div>

        {!isAdmin ? (
          <form onSubmit={handleClaimOrLogin} className="space-y-3">
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {adminMode === 'unclaimed'
                ? 'First-run admin setup: choose a strong admin passcode (8+ characters) to lock moderation access on this server, or configure ADMIN_PASSCODE in Settings -> Secrets.'
                : 'Moderation actions are restricted to authorized admins. Sign in with the primary admin Google account or enter your server admin passcode.'}
            </p>
            <div className="space-y-2">
              <label htmlFor="admin-passcode-input" className="text-xs font-bold block">
                {adminMode === 'unclaimed' ? 'Create Admin Passcode' : 'Admin Passcode'}
              </label>
              <input
                id="admin-passcode-input"
                type="password"
                autoComplete="current-password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter passcode (min 8 chars)"
                className="w-full h-11 px-3.5 rounded-xl border text-xs font-bold outline-none"
                style={{
                  backgroundColor: 'var(--surface)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            {adminMode === 'unclaimed' && (
              <div className="space-y-2">
                <label htmlFor="admin-passcode-confirm" className="text-xs font-bold block">
                  Confirm Admin Passcode
                </label>
                <input
                  id="admin-passcode-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPasscode}
                  onChange={(e) => setConfirmPasscode(e.target.value)}
                  placeholder="Re-enter admin passcode"
                  className="w-full h-11 px-3.5 rounded-xl border text-xs font-bold outline-none"
                  style={{
                    backgroundColor: 'var(--surface)',
                    borderColor: 'var(--border)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            )}

            {errorMsg && <p className="text-xs font-bold text-[#DC2626]">{errorMsg}</p>}

            <button
              type="submit"
              disabled={busy || adminMode === 'loading' || passcode.trim().length < 8}
              className="w-full h-11 rounded-full btn-trust-3d text-xs font-bold disabled:opacity-50"
            >
              {busy
                ? 'Verifying...'
                : adminMode === 'unclaimed'
                  ? 'Set Admin Passcode & Unlock Queue'
                  : 'Verify Admin Access'}
            </button>
          </form>
        ) : (
          <div className="space-y-2.5">
            {errorMsg && <p className="text-xs font-bold text-[#DC2626]">{errorMsg}</p>}
            {loadingQueue ? (
              <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                Loading moderation queue...
              </p>
            ) : moderationQueue.length === 0 ? (
              <p className="text-xs py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                No safety reports in the moderation queue yet.
              </p>
            ) : (
              moderationQueue.map((item) => (
                <div
                  key={item.id}
                  className="p-3 rounded-xl border space-y-2"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-extrabold">{item.target}</span>
                    <span className="text-[11px] font-bold text-[#2563EB] shrink-0">{item.status}</span>
                  </div>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {item.reason}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus(item.id, 'Approved / Verified')}
                      className="px-3 py-1.5 rounded-full bg-[#059669] text-white text-[11px] font-bold"
                    >
                      Approve / Verify
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateStatus(item.id, 'Banned & Removed')}
                      className="px-3 py-1.5 rounded-full bg-[#DC2626] text-white text-[11px] font-bold"
                    >
                      Ban & Remove
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
