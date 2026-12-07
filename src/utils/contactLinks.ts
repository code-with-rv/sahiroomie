import type { Listing } from '../types/sahiroomie';

/**
 * Strips non-digits and returns a 12-digit India E.164 digit string (91XXXXXXXXXX)
 * or empty string if invalid.
 */
export function normalizeIndianWhatsAppDigits(raw?: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return digits;
  }
  if (/^0[6-9]\d{9}$/.test(digits)) {
    return `91${digits.slice(1)}`;
  }
  return '';
}

export function formatDisplayIndianPhone(raw?: string): string {
  const e164 = normalizeIndianWhatsAppDigits(raw);
  if (!e164) return '';
  const local = e164.slice(2);
  return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
}

export function sanitizeContactEmail(raw?: string): string {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) return '';
  return trimmed.slice(0, 120);
}

export function buildWhatsAppLink(phone: string | undefined, message: string): string | null {
  const digits = normalizeIndianWhatsAppDigits(phone);
  if (!digits) return null;
  const cleanMsg = String(message || '').trim().slice(0, 500);
  const query = cleanMsg ? `?text=${encodeURIComponent(cleanMsg)}` : '';
  return `https://wa.me/${digits}${query}`;
}

export function buildTelLink(phone: string | undefined): string | null {
  const digits = normalizeIndianWhatsAppDigits(phone);
  if (!digits) return null;
  return `tel:+${digits}`;
}

export function buildMailtoLink(
  email: string | undefined,
  subject: string,
  body: string
): string | null {
  const cleanEmail = sanitizeContactEmail(email);
  if (!cleanEmail) return null;
  const params = new URLSearchParams();
  if (subject.trim()) params.set('subject', subject.trim().slice(0, 140));
  if (body.trim()) params.set('body', body.trim().slice(0, 600));
  const qs = params.toString();
  return `mailto:${cleanEmail}${qs ? `?${qs}` : ''}`;
}

export function sanitizeWebsiteUrl(raw?: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getHostContactInfo(listing: Listing | null | undefined): {
  phone: string;
  whatsapp: string;
  email: string;
  website: string;
  displayPhone: string;
  displayWhatsapp: string;
} {
  if (!listing) {
    return { phone: '', whatsapp: '', email: '', website: '', displayPhone: '', displayWhatsapp: '' };
  }
  const phone = normalizeIndianWhatsAppDigits(listing.host.phone || listing.host.whatsapp);
  const whatsapp = normalizeIndianWhatsAppDigits(listing.host.whatsapp);
  const email = sanitizeContactEmail(listing.host.email);
  const website = sanitizeWebsiteUrl(listing.host.website);
  return {
    phone,
    whatsapp,
    email,
    website,
    displayPhone: formatDisplayIndianPhone(phone),
    displayWhatsapp: formatDisplayIndianPhone(whatsapp),
  };
}
