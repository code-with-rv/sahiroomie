export interface OriginRequestLike {
  headers: Record<string, string | string[] | undefined>;
  protocol?: string;
  get?: (name: string) => string | undefined;
}

const SAFE_HOST_REGEX = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const ALLOWED_LANGS = new Set(['en', 'hi', 'kn', 'mr']);
const ALLOWED_CITIES = new Set([
  'All India',
  'Bengaluru',
  'Mumbai',
  'Delhi NCR',
  'Pune',
  'Hyderabad',
  'Bhopal',
]);

function readHeader(req: OriginRequestLike, name: string): string {
  const fromGetter = typeof req.get === 'function' ? req.get(name) : undefined;
  const raw = fromGetter ?? req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  return String(raw || '').trim();
}

/**
 * Validates and normalizes an explicit public URL from env vars.
 * Returns null if unset, placeholder, or non-http(s).
 */
export function parseConfiguredOrigin(rawUrl: string | undefined): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Resolves a safe canonical origin immune to Host header injection / XSS.
 * Prioritizes PUBLIC_APP_URL / APP_URL env vars; validates Host strictly on fallback.
 */
export function resolveSafeOrigin(
  req: OriginRequestLike,
  env: Record<string, string | undefined> = process.env
): string {
  const configured =
    parseConfiguredOrigin(env.PUBLIC_APP_URL) || parseConfiguredOrigin(env.APP_URL);
  if (configured) return configured;

  const rawHost = readHeader(req, 'host').split(',')[0].trim();
  const safeHost = SAFE_HOST_REGEX.test(rawHost) ? rawHost : 'localhost:3000';

  const rawProto = (readHeader(req, 'x-forwarded-proto').split(',')[0] || req.protocol || 'http')
    .trim()
    .toLowerCase();
  const safeProto = rawProto === 'https' ? 'https' : 'http';

  return `${safeProto}://${safeHost}`;
}

/**
 * Resolves the active origin for OAuth redirect_uri matching the server actually serving the request.
 * Prevents PUBLIC_APP_URL (e.g. a separate Vercel domain) from hijacking AI Studio preview/shared APP_URL callbacks.
 */
export function resolveOAuthOrigin(
  req: OriginRequestLike,
  env: Record<string, string | undefined> = process.env
): string {
  const appOrigin = parseConfiguredOrigin(env.APP_URL);
  const publicOrigin = parseConfiguredOrigin(env.PUBLIC_APP_URL);

  const rawHost = (
    readHeader(req, 'x-forwarded-host').split(',')[0] ||
    readHeader(req, 'host').split(',')[0] ||
    ''
  )
    .trim()
    .toLowerCase();

  if (rawHost && SAFE_HOST_REGEX.test(rawHost)) {
    if (publicOrigin && new URL(publicOrigin).host.toLowerCase() === rawHost) {
      return publicOrigin;
    }
    if (appOrigin && new URL(appOrigin).host.toLowerCase() === rawHost) {
      return appOrigin;
    }
  }

  if (appOrigin) return appOrigin;
  if (publicOrigin) return publicOrigin;
  return resolveSafeOrigin(req, env);
}

export function escapeHtmlAttr(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function safeSerializeJsonLd(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Verifies WebSocket Origin header during HTTP upgrade to defend against CSWSH.
 */
export function isAllowedWebSocketOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  env: Record<string, string | undefined> = process.env
): boolean {
  const rawOrigin = String(originHeader || '').trim();
  if (!rawOrigin) {
    return false;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    return false;
  }

  const allowedOrigins = new Set<string>();

  const configuredPublic = parseConfiguredOrigin(env.PUBLIC_APP_URL);
  const configuredApp = parseConfiguredOrigin(env.APP_URL);
  if (configuredPublic) allowedOrigins.add(configuredPublic);
  if (configuredApp) allowedOrigins.add(configuredApp);

  const safeHost = String(hostHeader || '').split(',')[0].trim();
  if (SAFE_HOST_REGEX.test(safeHost)) {
    allowedOrigins.add(`http://${safeHost}`);
    allowedOrigins.add(`https://${safeHost}`);
  }

  if (env.NODE_ENV !== 'production') {
    if (
      parsedOrigin.hostname === 'localhost' ||
      parsedOrigin.hostname === '127.0.0.1'
    ) {
      return true;
    }
  }

  return allowedOrigins.has(parsedOrigin.origin);
}

export function sanitizeVoiceCity(rawCity: string | null | undefined): string {
  const candidate = String(rawCity || '').trim();
  if (ALLOWED_CITIES.has(candidate)) return candidate;
  const matched = Array.from(ALLOWED_CITIES).find(
    (c) => c.toLowerCase() === candidate.toLowerCase()
  );
  return matched || 'Bengaluru';
}

export function sanitizeVoiceLang(rawLang: string | null | undefined): string {
  const candidate = String(rawLang || '').trim().toLowerCase();
  return ALLOWED_LANGS.has(candidate) ? candidate : 'en';
}

export function stripControlChars(input: unknown, maxLen: number): string {
  return String(input ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export interface SanitizedVibeAnalysisInput {
  finderGenZ: {
    sleepVibe: string;
    socialBattery: string;
    cleanlinessVibe: string;
    vibeTags: string[];
    customExpectation: string;
  };
  analysis: {
    score: number;
    greenFlags: string[];
    frictionFlags: string[];
    roommate: {
      name: string;
      roleTag: string;
      sleepVibe: string;
      socialBattery: string;
      cleanlinessVibe: string;
      expectations: string;
    };
  };
  listing: {
    id: string;
    title: string;
    area: string;
    city: string;
  };
}

export function validateVibeAnalysisPayload(
  body: unknown
): { ok: true; data: SanitizedVibeAnalysisInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const record = body as Record<string, any>;
  if (
    !record.finderGenZ ||
    typeof record.finderGenZ !== 'object' ||
    !record.analysis ||
    typeof record.analysis !== 'object' ||
    !record.listing ||
    typeof record.listing !== 'object'
  ) {
    return { ok: false, error: 'Missing finderGenZ, analysis, or listing payload.' };
  }

  const rawScore = Number(record.analysis.score);
  if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > 100) {
    return { ok: false, error: 'Invalid compatibility score.' };
  }

  const listingTitle = stripControlChars(record.listing.title, 140);
  if (!listingTitle) {
    return { ok: false, error: 'Listing title is required.' };
  }

  const rawTags = Array.isArray(record.finderGenZ.vibeTags)
    ? record.finderGenZ.vibeTags.slice(0, 10).map((t: unknown) => stripControlChars(t, 40)).filter(Boolean)
    : [];

  const rawGreen = Array.isArray(record.analysis.greenFlags)
    ? record.analysis.greenFlags.slice(0, 6).map((g: unknown) => stripControlChars(g, 140)).filter(Boolean)
    : [];

  const rawFriction = Array.isArray(record.analysis.frictionFlags)
    ? record.analysis.frictionFlags.slice(0, 6).map((f: unknown) => stripControlChars(f, 140)).filter(Boolean)
    : [];

  const roommateObj =
    record.analysis.roommate && typeof record.analysis.roommate === 'object'
      ? record.analysis.roommate
      : {};

  return {
    ok: true,
    data: {
      finderGenZ: {
        sleepVibe: stripControlChars(record.finderGenZ.sleepVibe, 40) || 'Flexible',
        socialBattery: stripControlChars(record.finderGenZ.socialBattery, 40) || 'Ambivert',
        cleanlinessVibe: stripControlChars(record.finderGenZ.cleanlinessVibe, 40) || 'Pinterest Clean',
        vibeTags: rawTags,
        customExpectation: stripControlChars(record.finderGenZ.customExpectation, 240),
      },
      analysis: {
        score: Math.round(rawScore),
        greenFlags: rawGreen,
        frictionFlags: rawFriction,
        roommate: {
          name: stripControlChars(roommateObj.name, 60) || 'Roommate',
          roleTag: stripControlChars(roommateObj.roleTag, 80) || 'Verified Member',
          sleepVibe: stripControlChars(roommateObj.sleepVibe, 40) || 'Flexible',
          socialBattery: stripControlChars(roommateObj.socialBattery, 40) || 'Ambivert',
          cleanlinessVibe: stripControlChars(roommateObj.cleanlinessVibe, 40) || 'Pinterest Clean',
          expectations: stripControlChars(roommateObj.expectations, 300),
        },
      },
      listing: {
        id: stripControlChars(record.listing.id, 80),
        title: listingTitle,
        area: stripControlChars(record.listing.area, 80) || 'Central',
        city: stripControlChars(record.listing.city, 60) || 'Bengaluru',
      },
    },
  };
}

/**
 * Lightweight, zero-dependency fixed-window rate limiter with automatic pruning.
 */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number
  ) {}

  consume(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number; remaining: number } {
    if (this.buckets.size > 2000) {
      for (const [k, entry] of this.buckets.entries()) {
        if (entry.resetAt <= now) {
          this.buckets.delete(k);
        }
      }
    }

    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return {
        allowed: true,
        retryAfterSec: 0,
        remaining: Math.max(0, this.maxRequests - 1),
      };
    }

    if (existing.count >= this.maxRequests) {
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
        remaining: 0,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      retryAfterSec: 0,
      remaining: Math.max(0, this.maxRequests - existing.count),
    };
  }
}

export function getClientIp(req: {
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  ip?: string;
}): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim().slice(0, 64);
  }
  return String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

const TRUSTED_FIREBASE_AUTH_DOMAIN_REGEX =
  /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.(firebaseapp\.com|web\.app)$/i;
const SAFE_FIREBASE_AUTH_PATH_REGEX = /^\/__\/auth\/[a-zA-Z0-9._/-]*$/;

/**
 * Validates that an upstream Firebase Auth proxy domain is strictly a Firebase Hosting domain
 * to prevent SSRF when proxying /__/auth/* requests.
 */
export function isTrustedFirebaseAuthDomain(domain: string | undefined): boolean {
  const candidate = String(domain || '').trim();
  return TRUSTED_FIREBASE_AUTH_DOMAIN_REGEX.test(candidate);
}

/**
 * Sanitizes and validates a Firebase Auth helper path (/__/auth/*), blocking path traversal.
 */
export function sanitizeFirebaseAuthProxyPath(pathname: string): string | null {
  const raw = String(pathname || '').trim();
  if (!SAFE_FIREBASE_AUTH_PATH_REGEX.test(raw)) return null;
  if (raw.includes('..') || raw.includes('//') || raw.includes('\\')) return null;
  return raw;
}

/**
 * Resolves the effective authDomain for Firebase Auth in the browser.
 * Keeps the provisioned Firebase Hosting authDomain (*.firebaseapp.com) on *.run.app
 * preview/shared URLs so Google OAuth redirect URIs match and popups bypass preview gates,
 * switching to the current host only when hosted on Firebase Hosting or explicitly opted in.
 */
export function resolveClientAuthDomain(
  fallbackAuthDomain: string,
  currentProtocol: string,
  currentHost: string,
  proxyEnabledOverride = false
): string {
  const host = String(currentHost || '').trim();
  const hostname = host.split(':')[0].toLowerCase();
  if (currentProtocol !== 'https:' || !host || !SAFE_HOST_REGEX.test(host)) {
    return fallbackAuthDomain;
  }
  if (hostname.endsWith('.firebaseapp.com') || hostname.endsWith('.web.app')) {
    return host;
  }
  if (proxyEnabledOverride) {
    return host;
  }
  return fallbackAuthDomain;
}

const NUMERIC_META_APP_ID_REGEX = /^\d{8,24}$/;

/**
 * Validates that an Instagram/Meta App ID is strictly numeric (8-24 digits).
 * Falls back to defaultAppId if envAppId is unset or mistakenly contains a handle (e.g. "imrv_ig").
 */
export function resolveInstagramAppId(
  envAppId: string | undefined,
  defaultAppId: string
): string {
  const candidate = String(envAppId || '').trim();
  if (NUMERIC_META_APP_ID_REGEX.test(candidate)) {
    return candidate;
  }
  return String(defaultAppId || '').trim();
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const query = new URLSearchParams({
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    prompt: 'select_account',
    state: params.state,
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${query.toString()}`;
}

export function buildInstagramAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const query = new URLSearchParams({
    enable_fb_login: '0',
    force_authentication: '1',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    scope: 'instagram_business_basic',
    state: params.state,
  });
  return `https://www.instagram.com/oauth/authorize?${query.toString()}`;
}

export function sanitizeInstagramHandle(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^@+/, '')
    .replace(/[^a-zA-Z0-9._]/g, '')
    .slice(0, 30);
  return cleaned;
}

export function isSafeHttpsImageUrl(raw: unknown): string {
  const candidate = String(raw ?? '').trim();
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString().slice(0, 1024);
  } catch {
    return '';
  }
}

export function isAllowedOAuthPopupOrigin(origin: string, currentOrigin: string): boolean {
  const raw = String(origin || '').trim();
  if (!raw) return false;
  if (raw === currentOrigin) return true;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.hostname.endsWith('.run.app')) return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

const SAFE_LOCAL_LISTING_PHOTO_REGEX = /^\/src\/assets\/images\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/;
const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const LISTING_SCAM_PATTERN =
  /(send|pay|transfer)\s+(advance|token|booking|visiting\s+fee)|(\bupi\b|\bgpay\b|\bphonepe\b|\bpaytm\b).*(before\s+visit|advance|token|gate\s+pass)/i;

const ALLOWED_LISTING_TYPES = new Set(['Room in a flat', 'PG', 'Roommate', 'Flat']);
const ALLOWED_GENDERS = new Set(['Any', 'Male', 'Female', 'Other']);

export function isSafeListingPhotoUrl(raw: unknown): string {
  const candidate = String(raw ?? '').trim();
  if (!candidate) return '';
  if (SAFE_LOCAL_LISTING_PHOTO_REGEX.test(candidate)) {
    return candidate;
  }
  if (candidate.startsWith('data:image/')) {
    if (candidate.length <= 280_000 && SAFE_DATA_IMAGE_REGEX.test(candidate)) {
      return candidate;
    }
    return '';
  }
  return isSafeHttpsImageUrl(candidate);
}

export function hasListingScamPattern(text: string): boolean {
  return LISTING_SCAM_PATTERN.test(String(text || ''));
}

export interface SanitizedCustomerListingInput {
  title: string;
  type: 'Room in a flat' | 'PG' | 'Roommate' | 'Flat';
  city: string;
  state: string;
  area: string;
  landmark: string;
  rent: number;
  deposit: number;
  sizeSqFt: number;
  gender: 'Any' | 'Male' | 'Female' | 'Other';
  urgentDays: number;
  hygieneVerified: boolean;
  furnishing: string;
  attachedBath: boolean;
  balcony: boolean;
  parking: string;
  moveInDate: string;
  lat: number;
  lng: number;
  hostName: string;
  hostUserId?: string;
  hostPhone?: string;
  hostWhatsapp?: string;
  hostEmail?: string;
  sourceTag?: string;
  description: string;
  houseRules: string;
  compatibility: {
    smoking: string;
    drinking: string;
    pets: string;
    diet: string;
    sleep: string;
    wfh: string;
    coupleFriendly: boolean;
  };
  photos: string[];
}

export function validateCustomerListingPayload(
  body: unknown
): { ok: true; data: SanitizedCustomerListingInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const record = body as Record<string, any>;
  const title = stripControlChars(record.title, 140);
  if (title.length < 5) {
    return { ok: false, error: 'Listing headline must be at least 5 characters.' };
  }

  const type = stripControlChars(record.type, 30);
  if (!ALLOWED_LISTING_TYPES.has(type)) {
    return { ok: false, error: 'Invalid accommodation type.' };
  }

  const city = stripControlChars(record.city, 60);
  if (!city || !ALLOWED_CITIES.has(city)) {
    return { ok: false, error: 'Unsupported city selected.' };
  }

  const area = stripControlChars(record.area, 80);
  if (area.length < 2) {
    return { ok: false, error: 'Please specify a valid neighborhood or area.' };
  }

  const rent = Math.round(Number(record.rent));
  if (!Number.isFinite(rent) || rent < 1500 || rent > 150000) {
    return { ok: false, error: 'Monthly rent must be between ₹1,500 and ₹1,50,000.' };
  }

  const deposit = Math.round(Number(record.deposit ?? 0));
  if (!Number.isFinite(deposit) || deposit < 0 || deposit > 500000) {
    return { ok: false, error: 'Security deposit must be between ₹0 and ₹5,00,000.' };
  }

  const sizeSqFt = Math.round(Number(record.sizeSqFt ?? 140));
  if (!Number.isFinite(sizeSqFt) || sizeSqFt < 50 || sizeSqFt > 2500) {
    return { ok: false, error: 'Room size must be between 50 and 2,500 sq ft.' };
  }

  const urgentDays = Math.round(Number(record.urgentDays ?? 7));
  if (!Number.isFinite(urgentDays) || urgentDays < 1 || urgentDays > 60) {
    return { ok: false, error: 'Urgency window must be between 1 and 60 days.' };
  }

  const lat = Number(record.lat);
  const lng = Number(record.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 6 || lat > 37 || lng < 67 || lng > 98) {
    return { ok: false, error: 'Map coordinates must be within India.' };
  }

  const genderRaw = stripControlChars(record.gender || 'Any', 20);
  const gender = (ALLOWED_GENDERS.has(genderRaw) ? genderRaw : 'Any') as
    | 'Any'
    | 'Male'
    | 'Female'
    | 'Other';

  const description = stripControlChars(record.description, 600);
  const houseRules = stripControlChars(record.houseRules, 400);
  if (
    hasListingScamPattern(title) ||
    hasListingScamPattern(description) ||
    hasListingScamPattern(houseRules)
  ) {
    return {
      ok: false,
      error:
        'Listing blocked by anti-scam screening: never request advance UPI, GPay, or visiting fees before an in-person visit.',
    };
  }

  const rawPhotos = Array.isArray(record.photos) ? record.photos.slice(0, 8) : [];
  const validPhotos = rawPhotos.map((p: unknown) => isSafeListingPhotoUrl(p)).filter(Boolean);
  if (validPhotos.length === 0) {
    return {
      ok: false,
      error: 'Please include at least one valid real room photograph (JPEG, PNG, or WebP).',
    };
  }

  const compat = record.compatibility && typeof record.compatibility === 'object' ? record.compatibility : {};
  const hostObj = record.host && typeof record.host === 'object' ? record.host : {};
  const hostName = stripControlChars(hostObj.name || record.hostName || 'Verified Host', 60) || 'Verified Host';
  const hostUserId = stripControlChars(hostObj.userId || record.hostUserId || '', 80) || undefined;

  const normalizePhone = (val: unknown): string | undefined => {
    const digits = String(val ?? '').replace(/\D/g, '');
    if (/^[6-9]\d{9}$/.test(digits)) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
    if (/^91[6-9]\d{9}$/.test(digits)) {
      const local = digits.slice(2);
      return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
    }
    return undefined;
  };
  const normalizeEmail = (val: unknown): string | undefined => {
    const clean = stripControlChars(val, 120).toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean) ? clean : undefined;
  };

  const hostPhone = normalizePhone(hostObj.phone || record.hostPhone);
  const hostWhatsapp = normalizePhone(hostObj.whatsapp || record.hostWhatsapp || hostPhone);
  const hostEmail = normalizeEmail(hostObj.email || record.hostEmail);
  const sourceTag = stripControlChars(record.sourceTag, 32) || 'Direct Owner';

  return {
    ok: true,
    data: {
      title,
      type: type as SanitizedCustomerListingInput['type'],
      city,
      state: stripControlChars(record.state, 60) || 'Karnataka',
      area,
      landmark: stripControlChars(record.landmark, 100) || `Near ${area}`,
      rent,
      deposit,
      sizeSqFt,
      gender,
      urgentDays,
      hygieneVerified: Boolean(record.hygieneVerified),
      furnishing: stripControlChars(record.furnishing, 40) || 'Fully Furnished',
      attachedBath: Boolean(record.attachedBath),
      balcony: Boolean(record.balcony),
      parking: stripControlChars(record.parking, 30) || '2-Wheeler',
      moveInDate: stripControlChars(record.moveInDate, 20) || new Date().toISOString().slice(0, 10),
      lat: Math.round(lat * 10000) / 10000,
      lng: Math.round(lng * 10000) / 10000,
      hostName,
      hostUserId,
      hostPhone,
      hostWhatsapp,
      hostEmail,
      sourceTag,
      description: description || `Verified ${type} available in ${area}, ${city}.`,
      houseRules: houseRules || 'Respect quiet hours and keep common spaces clean.',
      compatibility: {
        smoking: stripControlChars(compat.smoking, 30) || 'No smoking',
        drinking: stripControlChars(compat.drinking, 30) || 'Occasional',
        pets: stripControlChars(compat.pets, 30) || 'No pets',
        diet: stripControlChars(compat.diet, 30) || 'Veg / Egg',
        sleep: stripControlChars(compat.sleep, 30) || 'Flexible',
        wfh: stripControlChars(compat.wfh, 30) || 'Hybrid WFH',
        coupleFriendly: Boolean(compat.coupleFriendly),
      },
      photos: validPhotos,
    },
  };
}

export interface SanitizedChatMessageInput {
  chatId: string;
  listingId: string;
  peerName: string;
  senderName: string;
  text: string;
  clientSessionId: string;
}

export function validateChatMessagePayload(
  body: unknown
): { ok: true; data: SanitizedChatMessageInput } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const record = body as Record<string, any>;
  const chatId = stripControlChars(record.chatId, 80);
  const listingId = stripControlChars(record.listingId, 80);
  const peerName = stripControlChars(record.peerName, 80) || 'Host';
  const senderName = stripControlChars(record.senderName, 80) || 'Seeker';
  const text = stripControlChars(record.text, 1000);
  const clientSessionId = stripControlChars(record.clientSessionId, 80) || 'guest';

  if (!chatId || !listingId) {
    return { ok: false, error: 'Chat ID and listing ID are required.' };
  }
  if (!text) {
    return { ok: false, error: 'Message text cannot be empty.' };
  }

  return {
    ok: true,
    data: { chatId, listingId, peerName, senderName, text, clientSessionId },
  };
}


