import React, { useEffect, useState } from 'react';
import { loadUserProfileFromFirestore } from '../auth/firestoreStore';
import {
  formatGoogleAuthError,
  preloadGoogleAuth,
  signInWithGoogle,
} from '../auth/googleAuth';
import { preloadInstagramAuth, signInWithInstagram } from '../auth/instagramAuth';
import { CITIES_DATA, GENZ_VIBE_TAGS, INDIAN_STATES_UTS } from '../data/seedData';
import type {
  FinderGenZ,
  GenderPref,
  ListingType,
  RoomRequirement,
  UserProfile,
} from '../types/sahiroomie';
import { formatINR, validateEmail } from '../utils/compatibility';
import { resizeImageFileToDataUrl } from '../utils/imageResize';
import { Icon } from './Icon';
import { SahiroomieLogo } from './SahiroomieLogo';
import showcaseRoomPhoto from '../assets/images/blr_whitefield_balcony_room_1795673866577.jpg';

export interface LoginCompletePayload {
  profileUpdates: Partial<UserProfile>;
  finderUpdates: Partial<FinderGenZ>;
  firebaseUid?: string;
}

interface LoginPageProps {
  initialProfile: UserProfile;
  initialFinder: FinderGenZ;
  onComplete: (payload: LoginCompletePayload) => void;
  onBrowseAsGuest: () => void;
}

const LISTING_TYPES: ListingType[] = ['Room in a flat', 'PG', 'Roommate', 'Flat'];
const TIMELINES: RoomRequirement['moveInTimeline'][] = [
  'Within 7 days',
  'This month',
  'Next month',
  'Flexible',
];
const GENDER_PREFS: GenderPref[] = ['Any', 'Male', 'Female'];
const SLEEP_VIBES: FinderGenZ['sleepVibe'][] = ['Early Bird', 'Flexible', 'Night Owl'];
const CLEANLINESS_VIBES: FinderGenZ['cleanlinessVibe'][] = ['Pinterest Clean', 'Organized Chaos'];

export const LoginPage: React.FC<LoginPageProps> = ({
  initialProfile,
  initialFinder,
  onComplete,
  onBrowseAsGuest,
}) => {
  const [step, setStep] = useState<'auth' | 'profile' | 'requirement'>('auth');
  const [busy, setBusy] = useState<false | 'google' | 'instagram' | 'finish'>(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [photoLoadFailed, setPhotoLoadFailed] = useState(false);

  // Auth identity state
  const [authProvider, setAuthProvider] = useState<'google' | 'instagram' | 'email' | 'guest'>(
    initialProfile.authProvider || 'guest'
  );
  const [firebaseUid, setFirebaseUid] = useState<string | undefined>(undefined);
  const [instagramId, setInstagramId] = useState<string | undefined>(undefined);
  const [instagramHandle, setInstagramHandle] = useState(initialProfile.instagramHandle || '');
  const [emailInput, setEmailInput] = useState(initialProfile.email || '');
  const [verifiedEmail, setVerifiedEmail] = useState(initialProfile.email || '');
  const [emailVerified, setEmailVerified] = useState(Boolean(initialProfile.emailVerified));

  // Step 2: Profile details
  const [photoUrl, setPhotoUrl] = useState(initialProfile.photoUrl || '');
  const [name, setName] = useState(initialProfile.onboardingCompleted ? initialProfile.name : '');
  const [age, setAge] = useState(initialProfile.onboardingCompleted ? String(initialProfile.age) : '22');
  const [gender, setGender] = useState<'Male' | 'Female' | 'Other'>(initialProfile.gender || 'Male');
  const [occupation, setOccupation] = useState(initialProfile.occupation || '');
  const [bio, setBio] = useState(initialProfile.bio || '');
  const [city, setCity] = useState(initialProfile.city || 'Bengaluru');
  const [stateUt, setStateUt] = useState(initialProfile.state || 'Karnataka');

  // Step 3: Stay requirements & vibe
  const [reqCity, setReqCity] = useState(
    initialProfile.roomRequirement?.targetCity || city || 'Bengaluru'
  );
  const [reqArea, setReqArea] = useState(initialProfile.roomRequirement?.preferredArea || '');
  const [reqType, setReqType] = useState<ListingType>(
    initialProfile.roomRequirement?.listingType || 'Room in a flat'
  );
  const [reqMaxRent, setReqMaxRent] = useState<number>(
    initialProfile.roomRequirement?.maxRent || 15000
  );
  const [reqTimeline, setReqTimeline] = useState<RoomRequirement['moveInTimeline']>(
    initialProfile.roomRequirement?.moveInTimeline || 'This month'
  );
  const [reqGender, setReqGender] = useState<GenderPref>(
    initialProfile.roomRequirement?.preferredGender || 'Any'
  );
  const [sleepVibe, setSleepVibe] = useState<FinderGenZ['sleepVibe']>(
    initialFinder.sleepVibe || 'Early Bird'
  );
  const [cleanlinessVibe, setCleanlinessVibe] = useState<FinderGenZ['cleanlinessVibe']>(
    initialFinder.cleanlinessVibe || 'Pinterest Clean'
  );
  const [vibeTags, setVibeTags] = useState<string[]>(
    initialFinder.vibeTags?.length
      ? initialFinder.vibeTags
      : ['Splitwise 50-50', 'WFH Zoom Quiet Hours']
  );

  // Warm both OAuth providers on mount so popups open synchronously on click
  useEffect(() => {
    preloadGoogleAuth();
    preloadInstagramAuth();
  }, []);

  const handleGoogleLogin = async () => {
    setErrorMsg('');
    setBusy('google');
    try {
      const user = await signInWithGoogle();
      setAuthProvider('google');
      setFirebaseUid(user.uid);
      setVerifiedEmail(user.email || '');
      setEmailVerified(Boolean(user.emailVerified));

      // Returning Google user with a completed cloud profile skips setup straight into the app
      try {
        const remote = await loadUserProfileFromFirestore(user.uid);
        if (remote?.profileUpdates?.onboardingCompleted) {
          onComplete({
            profileUpdates: {
              ...remote.profileUpdates,
              userId: user.uid,
              authProvider: 'google',
              email: user.email || remote.profileUpdates.email || '',
              emailVerified: Boolean(user.emailVerified),
              onboardingCompleted: true,
            },
            finderUpdates: remote.finderUpdates || {},
            firebaseUid: user.uid,
          });
          return;
        }
      } catch {
        // Proceed smoothly to fresh profile setup if no cloud profile exists yet
      }

      if (user.displayName && !name) setName(user.displayName);
      if (user.photoURL && !photoUrl) setPhotoUrl(user.photoURL);
      setStep('profile');
    } catch (err: unknown) {
      setErrorMsg(formatGoogleAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInstagramLogin = async () => {
    setErrorMsg('');
    setBusy('instagram');
    try {
      const igUser = await signInWithInstagram();
      setAuthProvider('instagram');
      setInstagramId(igUser.instagramId);
      setInstagramHandle(igUser.username);
      if (igUser.name && !name) setName(igUser.name);
      if (igUser.photoUrl && !photoUrl) setPhotoUrl(igUser.photoUrl);
      setStep('profile');
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Instagram sign-in could not be completed. Continue with email below.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = validateEmail(emailInput);
    if (!cleaned) {
      setErrorMsg('Enter a valid email address (for example, name@gmail.com).');
      return;
    }
    setErrorMsg('');
    setVerifiedEmail(cleaned);
    setEmailVerified(false);
    setAuthProvider('email');
    setStep('profile');
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg('');
    try {
      const compressed = await resizeImageFileToDataUrl(file, 220);
      setPhotoUrl(compressed);
    } catch (uploadErr: unknown) {
      setErrorMsg(
        uploadErr instanceof Error ? uploadErr.message : 'Could not process that photo.'
      );
    }
  };

  const handleProfileNext = (e: React.FormEvent) => {
    e.preventDefault();
    const numericAge = Number(age);
    if (!name.trim() || name.trim().length < 2) {
      setErrorMsg('Please enter your full name (at least 2 characters).');
      return;
    }
    if (Number.isNaN(numericAge) || numericAge < 18 || numericAge > 99) {
      setErrorMsg('You must be at least 18 years old to join Sahiroomie.');
      return;
    }
    setErrorMsg('');
    if (!reqCity.trim()) setReqCity(city || 'Bengaluru');
    setStep('requirement');
  };

  const toggleVibeTag = (tag: string) => {
    setVibeTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= 5) return prev;
      return [...prev, tag];
    });
  };

  const handleFinish = () => {
    setBusy('finish');
    const numericAge = Math.max(18, Math.min(99, Number(age) || 22));
    const roomRequirement: RoomRequirement = {
      targetCity: reqCity.trim() || city.trim() || 'Bengaluru',
      preferredArea: reqArea.trim(),
      listingType: reqType,
      maxRent: reqMaxRent,
      moveInTimeline: reqTimeline,
      preferredGender: reqGender,
    };

    const resolvedUserId =
      firebaseUid ||
      (instagramId ? `IG-${instagramId}` : undefined) ||
      (initialProfile.userId !== 'USR-GUEST' ? initialProfile.userId : `USR-${Date.now().toString(36)}`);

    onComplete({
      firebaseUid,
      profileUpdates: {
        userId: resolvedUserId,
        authProvider: authProvider === 'guest' ? 'email' : authProvider,
        email: verifiedEmail,
        emailVerified,
        instagramHandle: instagramHandle || undefined,
        name: name.trim(),
        age: numericAge,
        gender,
        occupation: occupation.trim(),
        bio: bio.trim(),
        photoUrl,
        city: city.trim() || 'Bengaluru',
        state: stateUt,
        onboardingCompleted: true,
        roomRequirement,
      },
      finderUpdates: {
        sleepVibe,
        cleanlinessVibe,
        vibeTags,
        customExpectation: bio.trim(),
      },
    });
    setBusy(false);
  };

  const stepIndex = step === 'auth' ? 1 : step === 'profile' ? 2 : 3;
  const stepLabel =
    step === 'auth' ? 'Sign In' : step === 'profile' ? 'Your Profile' : 'Room Preferences';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="login-page-heading"
      className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center p-0 sm:p-6 bg-slate-950/60 backdrop-blur-sm"
    >
      <div
        className="w-full min-h-screen sm:min-h-0 sm:max-w-[960px] sm:rounded-[28px] overflow-hidden shadow-2xl border sm:grid sm:grid-cols-1 lg:grid-cols-12"
        style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
      >
        {/* Left Editorial Room Showcase (Desktop Split) */}
        <aside className="hidden lg:flex lg:col-span-5 relative flex-col justify-between p-8 bg-slate-900 text-white overflow-hidden">
          {!photoLoadFailed && (
            <img
              src={showcaseRoomPhoto}
              alt="Sunlit private bedroom with balcony in Bengaluru"
              referrerPolicy="no-referrer"
              onError={() => setPhotoLoadFailed(true)}
              className="absolute inset-0 w-full h-full object-cover"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/92 via-slate-950/55 to-slate-950/35" />

          <div className="relative z-10 flex items-center justify-between">
            <div className="inline-flex items-center gap-2.5">
              <SahiroomieLogo size="md" showWordmark={false} />
              <span className="text-lg font-extrabold tracking-tight leading-none text-white">
                Sahi<span className="text-emerald-400">roomie</span>
              </span>
            </div>
          </div>

          <div className="relative z-10 space-y-5">
            <p className="text-xs font-medium tracking-wide text-slate-200">
              Bengaluru · Mumbai · Delhi NCR · Pune · Hyderabad
            </p>
            <h2
              className="text-3xl font-bold leading-tight tracking-tight text-white"
              style={{ textWrap: 'balance' }}
            >
              Find a verified room and a roommate who matches your rhythm.
            </h2>
            <p className="text-sm text-slate-200 leading-relaxed">
              Direct owner and flatmate listings with real room photos, zero brokerage, and exact
              1 km location privacy until you connect.
            </p>
            <div className="pt-4 border-t border-white/15 flex items-center gap-3 text-xs text-slate-200">
              <span>Zero brokerage</span>
              <span aria-hidden="true">·</span>
              <span>Verified hosts</span>
              <span aria-hidden="true">·</span>
              <span>No fake messages</span>
            </div>
          </div>
        </aside>

        {/* Right Interactive Column */}
        <section className="lg:col-span-7 flex flex-col justify-between p-6 sm:p-8 lg:p-10">
          <div>
            {/* Top Header Row */}
            <div
              className="flex items-center justify-between gap-4 pb-6 border-b"
              style={{ borderColor: 'var(--border)' }}
            >
              <div className="flex items-center gap-3">
                <div className="lg:hidden">
                  <SahiroomieLogo size="sm" showWordmark />
                </div>
                <div
                  className="hidden lg:flex items-center gap-2 text-xs font-medium"
                  style={{ color: 'var(--text-muted)' }}
                >
                  <span
                    className="font-mono-num font-semibold"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Step {stepIndex} of 3
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{stepLabel}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={onBrowseAsGuest}
                className="min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
              >
                Browse stays first
              </button>
            </div>

            {/* Compact Progress Bar */}
            <div className="mt-4 flex items-center gap-2" aria-hidden="true">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="h-1 flex-1 rounded-full transition-colors"
                  style={{
                    backgroundColor: idx <= stepIndex ? 'var(--accent)' : 'var(--border)',
                  }}
                />
              ))}
            </div>
            <p className="mt-2 text-xs lg:hidden" style={{ color: 'var(--text-muted)' }}>
              Step {stepIndex} of 3 · {stepLabel}
            </p>

            {/* STEP 1: SIGN IN */}
            {step === 'auth' && (
              <div className="mt-6 space-y-6 animate-fade-in">
                <div className="space-y-1.5">
                  <h1
                    id="login-page-heading"
                    className="text-2xl sm:text-3xl font-bold tracking-tight"
                    style={{ color: 'var(--text-primary)', textWrap: 'balance' }}
                  >
                    Sign in to Sahiroomie
                  </h1>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    Connect with Google or Instagram for a verified profile, or continue with your
                    email address.
                  </p>
                </div>

                {/* Primary Social Auth Buttons */}
                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={busy !== false}
                    onClick={handleGoogleLogin}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm flex items-center justify-center gap-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/80 disabled:opacity-60 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg)',
                      borderColor: 'var(--border)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                      />
                    </svg>
                    <span className="whitespace-nowrap">
                      {busy === 'google' ? 'Opening Google Sign-In...' : 'Continue with Google'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={busy !== false}
                    onClick={handleInstagramLogin}
                    className="w-full min-h-[48px] px-4 py-3 rounded-xl border font-semibold text-sm flex items-center justify-center gap-3 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/80 disabled:opacity-60 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--bg)',
                      borderColor: 'var(--border)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <defs>
                        <linearGradient id="igBrandGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                          <stop offset="0%" stopColor="#FD5949" />
                          <stop offset="50%" stopColor="#D6249F" />
                          <stop offset="100%" stopColor="#285AEB" />
                        </linearGradient>
                      </defs>
                      <rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#igBrandGrad)" />
                      <circle
                        cx="12"
                        cy="12"
                        r="4.2"
                        fill="none"
                        stroke="#FFFFFF"
                        strokeWidth="1.9"
                      />
                      <circle cx="17.3" cy="6.7" r="1.2" fill="#FFFFFF" />
                    </svg>
                    <span className="whitespace-nowrap">
                      {busy === 'instagram'
                        ? 'Opening Instagram Sign-In...'
                        : 'Continue with Instagram'}
                    </span>
                  </button>
                </div>

                {/* Hairline Divider */}
                <div className="flex items-center gap-3">
                  <div className="h-px flex-1" style={{ backgroundColor: 'var(--border)' }} />
                  <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    or continue with email
                  </span>
                  <div className="h-px flex-1" style={{ backgroundColor: 'var(--border)' }} />
                </div>

                {/* Email Sign-In Form */}
                <form onSubmit={handleEmailSubmit} className="space-y-3" noValidate>
                  <div>
                    <label
                      htmlFor="login-email-input"
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Email address
                    </label>
                    <input
                      id="login-email-input"
                      type="email"
                      autoComplete="email"
                      value={emailInput}
                      onChange={(e) => {
                        setEmailInput(e.target.value);
                        if (errorMsg) setErrorMsg('');
                      }}
                      placeholder="yourname@gmail.com"
                      className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border text-sm outline-none transition-colors"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={busy !== false}
                    className="btn-trust-3d w-full min-h-[48px] px-4 py-3 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span>Continue with Email</span>
                    <Icon name="chevronRight" className="w-4 h-4" />
                  </button>
                </form>

                {errorMsg && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-medium leading-relaxed"
                  >
                    {errorMsg}
                  </div>
                )}
              </div>
            )}

            {/* STEP 2: PROFILE SETUP */}
            {step === 'profile' && (
              <form onSubmit={handleProfileNext} className="mt-6 space-y-4 animate-fade-in">
                <div className="space-y-1">
                  <h1
                    id="login-page-heading"
                    className="text-2xl font-bold tracking-tight"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Complete your profile
                  </h1>
                  <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                    {authProvider === 'google' && verifiedEmail
                      ? `Signed in with Google (${verifiedEmail}).`
                      : authProvider === 'instagram' && instagramHandle
                        ? `Signed in with Instagram (@${instagramHandle}).`
                        : verifiedEmail
                          ? `Continuing with ${verifiedEmail}.`
                          : 'Tell hosts a little about yourself.'}
                  </p>
                </div>

                {/* Photo Upload Row */}
                <div className="flex items-center gap-4">
                  <div
                    className="w-16 h-16 rounded-2xl overflow-hidden flex items-center justify-center border shrink-0"
                    style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
                  >
                    {photoUrl ? (
                      <img
                        src={photoUrl}
                        alt="Profile preview"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-lg font-bold" style={{ color: 'var(--text-muted)' }}>
                        {(name.trim().slice(0, 2) || 'SR').toUpperCase()}
                      </span>
                    )}
                  </div>
                  <div className="space-y-1">
                    <label
                      className="inline-flex items-center gap-2 min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-semibold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                      style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                    >
                      <span>Upload photo</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handlePhotoUpload}
                        className="sr-only"
                      />
                    </label>
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      Optional · JPG, PNG, or WebP
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="login-name-input"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Full name
                    </label>
                    <input
                      id="login-name-input"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Aarav Sharma"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="login-age-input"
                        className="block text-xs font-semibold mb-1"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Age (18+)
                      </label>
                      <input
                        id="login-age-input"
                        type="number"
                        min={18}
                        max={99}
                        value={age}
                        onChange={(e) => setAge(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm outline-none font-mono-num"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-primary)',
                        }}
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="login-gender-select"
                        className="block text-xs font-semibold mb-1"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Gender
                      </label>
                      <select
                        id="login-gender-select"
                        value={gender}
                        onChange={(e) => setGender(e.target.value as 'Male' | 'Female' | 'Other')}
                        className="w-full min-h-[44px] px-2.5 py-2 rounded-xl border text-sm outline-none"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="login-occupation-input"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Work or college
                    </label>
                    <input
                      id="login-occupation-input"
                      type="text"
                      value={occupation}
                      onChange={(e) => setOccupation(e.target.value)}
                      placeholder="e.g. Software Engineer, MBA Student"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="login-city-select"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      City
                    </label>
                    <select
                      id="login-city-select"
                      value={city}
                      onChange={(e) => {
                        const nextCity = e.target.value;
                        setCity(nextCity);
                        const match = CITIES_DATA.find((c) => c.id === nextCity);
                        if (match) setStateUt(match.state);
                      }}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {CITIES_DATA.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="login-state-select"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      State / UT
                    </label>
                    <select
                      id="login-state-select"
                      value={stateUt}
                      onChange={(e) => setStateUt(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {INDIAN_STATES_UTS.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="login-bio-input"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Short roommate note
                    </label>
                    <input
                      id="login-bio-input"
                      type="text"
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      placeholder="Quiet WFH weekdays, clean kitchen"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>

                {errorMsg && (
                  <div
                    role="alert"
                    className="p-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-xs font-medium"
                  >
                    {errorMsg}
                  </div>
                )}

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg('');
                      setStep('auth');
                    }}
                    className="min-h-[46px] px-4 py-2.5 rounded-xl border text-sm font-semibold cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    className="btn-trust-3d flex-1 min-h-[46px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>Next: Room Preferences</span>
                    <Icon name="chevronRight" className="w-4 h-4" />
                  </button>
                </div>
              </form>
            )}

            {/* STEP 3: ROOM PREFERENCES & VIBE */}
            {step === 'requirement' && (
              <div className="mt-6 space-y-4 animate-fade-in">
                <div className="space-y-1">
                  <h1
                    id="login-page-heading"
                    className="text-2xl font-bold tracking-tight"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    What kind of stay are you looking for?
                  </h1>
                  <p className="text-sm" style={{ color: 'var(--text-muted)' }}>
                    We use this to personalize your Bengaluru and pan-India room feed.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="req-city-select"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Target city
                    </label>
                    <select
                      id="req-city-select"
                      value={reqCity}
                      onChange={(e) => setReqCity(e.target.value)}
                      className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {CITIES_DATA.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="req-area-input"
                      className="block text-xs font-semibold mb-1"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Preferred neighborhood
                    </label>
                    <input
                      id="req-area-input"
                      type="text"
                      value={reqArea}
                      onChange={(e) => setReqArea(e.target.value)}
                      placeholder="e.g. Koramangala, HSR, Indiranagar"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        borderColor: 'var(--border)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <span
                    className="block text-xs font-semibold mb-1.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    Stay type
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {LISTING_TYPES.map((typeOption) => {
                      const active = reqType === typeOption;
                      return (
                        <button
                          key={typeOption}
                          type="button"
                          onClick={() => setReqType(typeOption)}
                          className="min-h-[40px] px-3 py-2 rounded-xl border text-xs font-semibold transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                            borderColor: active ? 'var(--accent)' : 'var(--border)',
                            color: active ? '#FFFFFF' : 'var(--text-primary)',
                          }}
                        >
                          {typeOption}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <div className="flex items-center justify-between text-xs font-semibold mb-1.5">
                      <label htmlFor="req-budget-range" style={{ color: 'var(--text-primary)' }}>
                        Max monthly rent
                      </label>
                      <span className="font-mono-num" style={{ color: 'var(--accent)' }}>
                        {formatINR(reqMaxRent)}/mo
                      </span>
                    </div>
                    <input
                      id="req-budget-range"
                      type="range"
                      min={4000}
                      max={35000}
                      step={500}
                      value={reqMaxRent}
                      onChange={(e) => setReqMaxRent(Number(e.target.value))}
                      className="w-full accent-[#2563EB]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="req-timeline-select"
                        className="block text-xs font-semibold mb-1"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Move-in
                      </label>
                      <select
                        id="req-timeline-select"
                        value={reqTimeline}
                        onChange={(e) =>
                          setReqTimeline(e.target.value as RoomRequirement['moveInTimeline'])
                        }
                        className="w-full min-h-[44px] px-2.5 py-2 rounded-xl border text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {TIMELINES.map((tl) => (
                          <option key={tl} value={tl}>
                            {tl}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label
                        htmlFor="req-gender-select"
                        className="block text-xs font-semibold mb-1"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        Flatmate pref
                      </label>
                      <select
                        id="req-gender-select"
                        value={reqGender}
                        onChange={(e) => setReqGender(e.target.value as GenderPref)}
                        className="w-full min-h-[44px] px-2.5 py-2 rounded-xl border text-xs outline-none"
                        style={{
                          backgroundColor: 'var(--surface)',
                          borderColor: 'var(--border)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {GENDER_PREFS.map((gp) => (
                          <option key={gp} value={gp}>
                            {gp}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Compact Roommate Rhythm */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <span
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Sleep schedule
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {SLEEP_VIBES.map((sv) => {
                        const active = sleepVibe === sv;
                        return (
                          <button
                            key={sv}
                            type="button"
                            onClick={() => setSleepVibe(sv)}
                            className="min-h-[38px] px-2 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer"
                            style={{
                              backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                              borderColor: active ? 'var(--accent)' : 'var(--border)',
                              color: active ? '#FFFFFF' : 'var(--text-primary)',
                            }}
                          >
                            {sv}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <span
                      className="block text-xs font-semibold mb-1.5"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      Cleanliness
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {CLEANLINESS_VIBES.map((cv) => {
                        const active = cleanlinessVibe === cv;
                        return (
                          <button
                            key={cv}
                            type="button"
                            onClick={() => setCleanlinessVibe(cv)}
                            className="min-h-[38px] px-2 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer"
                            style={{
                              backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                              borderColor: active ? 'var(--accent)' : 'var(--border)',
                              color: active ? '#FFFFFF' : 'var(--text-primary)',
                            }}
                          >
                            {cv}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div>
                  <span
                    className="block text-xs font-semibold mb-1.5"
                    style={{ color: 'var(--text-primary)' }}
                  >
                    House habits (pick up to 5)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {GENZ_VIBE_TAGS.slice(0, 8).map((tag) => {
                      const active = vibeTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => toggleVibeTag(tag)}
                          className="min-h-[34px] px-3 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer"
                          style={{
                            backgroundColor: active ? 'var(--accent)' : 'var(--surface)',
                            borderColor: active ? 'var(--accent)' : 'var(--border)',
                            color: active ? '#FFFFFF' : 'var(--text-primary)',
                          }}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setStep('profile')}
                    className="min-h-[46px] px-4 py-2.5 rounded-xl border text-sm font-semibold cursor-pointer"
                    style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    disabled={busy === 'finish'}
                    onClick={handleFinish}
                    className="btn-trust-3d flex-1 min-h-[46px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                  >
                    <span>{busy === 'finish' ? 'Saving...' : 'Finish & Explore Rooms'}</span>
                    <Icon name="check" className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quiet Privacy Footer */}
          <div
            className="mt-8 pt-4 border-t flex flex-wrap items-center justify-between gap-2 text-xs"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
          >
            <span>DPDP compliant · Your exact address stays private</span>
            <span>No spam or broker calls</span>
          </div>
        </section>
      </div>
    </div>
  );
};
