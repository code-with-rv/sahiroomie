import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import type { FinderGenZ, Listing, UserProfile } from '../types/sahiroomie';

interface OptionalFirestoreRuntime {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

let cachedFirestoreRuntime: OptionalFirestoreRuntime | null | undefined = undefined;
let firestoreInitPromise: Promise<OptionalFirestoreRuntime | null> | null = null;

async function getOptionalFirestoreRuntime(): Promise<OptionalFirestoreRuntime | null> {
  if (cachedFirestoreRuntime !== undefined) return cachedFirestoreRuntime;
  if (!firestoreInitPromise) {
    firestoreInitPromise = (async () => {
      try {
        const res = await fetch('/api/firebase-config', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          cachedFirestoreRuntime = null;
          return null;
        }
        const data = (await res.json()) as {
          configured?: boolean;
          config?: {
            apiKey?: string;
            authDomain?: string;
            projectId?: string;
            appId?: string;
            firestoreDatabaseId?: string;
            storageBucket?: string;
            messagingSenderId?: string;
          };
        };
        const cfg = data.config;
        if (!data.configured || !cfg?.apiKey || !cfg?.projectId || !cfg?.appId) {
          cachedFirestoreRuntime = null;
          return null;
        }
        const existing = getApps()[0];
        const app =
          existing ||
          initializeApp({
            apiKey: cfg.apiKey,
            authDomain: cfg.authDomain || undefined,
            projectId: cfg.projectId,
            appId: cfg.appId,
            storageBucket: cfg.storageBucket || undefined,
            messagingSenderId: cfg.messagingSenderId || undefined,
          });
        const auth = getAuth(app);
        const db =
          cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
            ? getFirestore(app, cfg.firestoreDatabaseId)
            : getFirestore(app);
        cachedFirestoreRuntime = { app, auth, db };
        return cachedFirestoreRuntime;
      } catch {
        cachedFirestoreRuntime = null;
        return null;
      }
    })();
  }
  return firestoreInitPromise;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  auth?: Auth
): never {
  const user = auth?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid,
      email: user?.email,
      emailVerified: user?.emailVerified,
      isAnonymous: user?.isAnonymous,
      tenantId: user?.tenantId,
      providerInfo:
        user?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function clampString(val: unknown, maxLen: number): string {
  return String(val ?? '')
    .trim()
    .slice(0, maxLen);
}

export async function testFirestoreConnection(): Promise<boolean> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime) return false;
  try {
    await getDocFromServer(doc(runtime.db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

export async function loadUserProfileFromFirestore(uid: string): Promise<{
  profileUpdates?: Partial<UserProfile>;
  finderUpdates?: Partial<FinderGenZ>;
  savedIds?: string[];
} | null> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime || !runtime.auth.currentUser) return null;
  const { db, auth } = runtime;

  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;

  let pubData: Record<string, unknown> | null = null;
  let privData: Record<string, unknown> | null = null;

  try {
    const pubSnap = await getDoc(doc(db, 'users', uid));
    if (pubSnap.exists()) pubData = pubSnap.data() as Record<string, unknown>;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, publicPath, auth);
  }

  try {
    const privSnap = await getDoc(doc(db, 'users', uid, 'private', 'info'));
    if (privSnap.exists()) privData = privSnap.data() as Record<string, unknown>;
  } catch {
    // Private profile may not exist yet for first-time users
  }

  if (!pubData && !privData) return null;

  const profileUpdates: Partial<UserProfile> = {
    userId: uid,
    ...(pubData?.name ? { name: String(pubData.name) } : {}),
    ...(pubData?.gender ? { gender: pubData.gender as UserProfile['gender'] } : {}),
    ...(pubData?.occupation ? { occupation: String(pubData.occupation) } : {}),
    ...(pubData?.photoUrl ? { photoUrl: String(pubData.photoUrl) } : {}),
    ...(pubData?.city ? { city: String(pubData.city) } : {}),
    ...(pubData?.state ? { state: String(pubData.state) } : {}),
    ...(pubData?.bio ? { bio: String(pubData.bio) } : {}),
    ...(pubData?.roomRequirement
      ? { roomRequirement: pubData.roomRequirement as UserProfile['roomRequirement'] }
      : {}),
    ...(typeof pubData?.onboardingCompleted === 'boolean'
      ? { onboardingCompleted: pubData.onboardingCompleted }
      : {}),
    ...(privData?.email ? { email: String(privData.email) } : {}),
    ...(privData?.phone ? { phone: String(privData.phone) } : {}),
    ...(typeof privData?.age === 'number' ? { age: privData.age } : {}),
    ...(typeof privData?.phoneVerified === 'boolean'
      ? { phoneVerified: privData.phoneVerified }
      : {}),
    ...(typeof privData?.emailVerified === 'boolean'
      ? { emailVerified: privData.emailVerified }
      : {}),
    ...(typeof privData?.idVerified === 'boolean' ? { idVerified: privData.idVerified } : {}),
    ...(privData?.kycBadgeToken ? { kycBadgeToken: String(privData.kycBadgeToken) } : {}),
    ...(typeof privData?.privacyExactArea === 'boolean'
      ? { privacyExactArea: privData.privacyExactArea }
      : {}),
    ...(typeof privData?.privacyShowAge === 'boolean'
      ? { privacyShowAge: privData.privacyShowAge }
      : {}),
  };

  const finderUpdates: Partial<FinderGenZ> = {
    ...(pubData?.sleepVibe ? { sleepVibe: pubData.sleepVibe as FinderGenZ['sleepVibe'] } : {}),
    ...(pubData?.socialBattery
      ? { socialBattery: pubData.socialBattery as FinderGenZ['socialBattery'] }
      : {}),
    ...(pubData?.cleanlinessVibe
      ? { cleanlinessVibe: pubData.cleanlinessVibe as FinderGenZ['cleanlinessVibe'] }
      : {}),
    ...(Array.isArray(pubData?.vibeTags)
      ? { vibeTags: pubData.vibeTags.map(String) }
      : {}),
    ...(pubData?.bio ? { customExpectation: String(pubData.bio) } : {}),
  };

  const savedIds = Array.isArray(privData?.savedListingIds)
    ? privData.savedListingIds.map(String)
    : undefined;

  return { profileUpdates, finderUpdates, savedIds };
}

export async function saveUserProfileToFirestore(
  uid: string,
  profile: UserProfile,
  finderGenZ: FinderGenZ,
  savedListingIds: string[]
): Promise<void> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime || !runtime.auth.currentUser) return;
  const { db, auth } = runtime;

  const publicPath = `users/${uid}`;
  const privatePath = `users/${uid}/private/info`;
  const publicRef = doc(db, 'users', uid);
  const privateRef = doc(db, 'users', uid, 'private', 'info');

  let pubExists = false;
  let privExists = false;
  try {
    pubExists = (await getDoc(publicRef)).exists();
  } catch {
    pubExists = false;
  }
  try {
    privExists = (await getDoc(privateRef)).exists();
  } catch {
    privExists = false;
  }

  const publicPayload: Record<string, unknown> = {
    userId: uid,
    name: clampString(profile.name, 80) || 'Sahiroomie Member',
    gender: profile.gender || 'Male',
    occupation: clampString(profile.occupation, 80),
    photoUrl: clampString(profile.photoUrl, 120000),
    city: clampString(profile.city, 60) || 'Bengaluru',
    state: clampString(profile.state, 60) || 'Karnataka',
    bio: clampString(profile.bio || finderGenZ.customExpectation, 400),
    sleepVibe: finderGenZ.sleepVibe,
    socialBattery: finderGenZ.socialBattery,
    cleanlinessVibe: finderGenZ.cleanlinessVibe,
    vibeTags: (finderGenZ.vibeTags || []).slice(0, 8),
    ...(profile.roomRequirement ? { roomRequirement: profile.roomRequirement } : {}),
    onboardingCompleted: Boolean(profile.onboardingCompleted),
    updatedAt: serverTimestamp(),
  };
  if (!pubExists) {
    publicPayload.createdAt = serverTimestamp();
  }

  try {
    if (pubExists) {
      await setDoc(publicRef, publicPayload, { merge: true });
    } else {
      await setDoc(publicRef, publicPayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath, auth);
  }

  const safeAge = Math.max(18, Math.min(99, Number(profile.age) || 18));
  const privatePayload: Record<string, unknown> = {
    userId: uid,
    email: clampString(profile.email, 120),
    phone: clampString(profile.phone, 24),
    age: safeAge,
    phoneVerified: Boolean(profile.phoneVerified),
    emailVerified: Boolean(profile.emailVerified),
    idVerified: Boolean(profile.idVerified),
    kycBadgeToken: clampString(profile.kycBadgeToken, 40),
    privacyExactArea: Boolean(profile.privacyExactArea),
    privacyShowAge: Boolean(profile.privacyShowAge),
    savedListingIds: savedListingIds.slice(0, 100),
    updatedAt: serverTimestamp(),
  };
  if (!privExists) {
    privatePayload.createdAt = serverTimestamp();
  }

  try {
    if (privExists) {
      await setDoc(privateRef, privatePayload, { merge: true });
    } else {
      await setDoc(privateRef, privatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privatePath, auth);
  }
}

export async function syncSavedListingsToFirestore(
  uid: string,
  savedListingIds: string[]
): Promise<void> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime || !runtime.auth.currentUser) return;
  const { db, auth } = runtime;

  const privatePath = `users/${uid}/private/info`;
  const privateRef = doc(db, 'users', uid, 'private', 'info');
  try {
    const snap = await getDoc(privateRef);
    if (!snap.exists()) return;
    await setDoc(
      privateRef,
      {
        savedListingIds: savedListingIds.slice(0, 100),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, privatePath, auth);
  }
}

export async function publishListingToFirestore(uid: string, listing: Listing): Promise<void> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime || !runtime.auth.currentUser) return;
  const { db, auth } = runtime;

  const listingPath = `listings/${listing.id}`;
  const listingRef = doc(db, 'listings', listing.id);
  try {
    await setDoc(listingRef, {
      ...listing,
      hostUserId: uid,
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, listingPath, auth);
  }
}

export async function submitSafetyReportToFirestore(
  uid: string,
  reportId: string,
  targetType: string,
  targetName: string,
  reason: string
): Promise<void> {
  const runtime = await getOptionalFirestoreRuntime();
  if (!runtime || !runtime.auth.currentUser) return;
  const { db, auth } = runtime;

  const reportPath = `reports/${reportId}`;
  const reportRef = doc(db, 'reports', reportId);
  try {
    await setDoc(reportRef, {
      reportId,
      reporterUserId: uid,
      targetType: clampString(targetType, 40),
      targetName: clampString(targetName, 140),
      reason: clampString(reason, 200),
      status: 'Pending',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, reportPath, auth);
  }
}

export function subscribeActiveListings(
  onUpdate: (listings: Partial<Listing>[]) => void
): () => void {
  let unsubscribeInner: (() => void) | null = null;
  let cancelled = false;

  void getOptionalFirestoreRuntime().then((runtime) => {
    if (cancelled || !runtime) return;
    const listingsQuery = query(
      collection(runtime.db, 'listings'),
      where('status', '==', 'active'),
      limit(40)
    );
    unsubscribeInner = onSnapshot(
      listingsQuery,
      (snapshot) => {
        const docs = snapshot.docs.map((d) => ({
          ...(d.data() as Partial<Listing>),
          id: d.id,
        }));
        onUpdate(docs);
      },
      () => {
        // Keep seed catalog active if Firestore rules or offline state block reads
      }
    );
  });

  return () => {
    cancelled = true;
    if (unsubscribeInner) unsubscribeInner();
  };
}
