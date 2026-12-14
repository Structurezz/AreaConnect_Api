// Shared inboxes (info@, contact@, sales@…) get a canned reply or none at
// all, so the sales team only writes to a decision-maker's own address.
// Used by the prospect search, the AI team's outreach and Funmi's checks.

// Local parts that are always a shared inbox, however they continue
// (info.lagos@, contactus@, enquiries2@…).
const GENERIC_START = /^(info|contact|enquir|inquir|hello|support|sales|admin|customer|noreply|no-reply|donotreply|do-not-reply|helpdesk|frontdesk|front-desk|reception|webmaster|postmaster|mailer|general)/;
// Exact local parts that are a role, not a person.
const GENERIC_EXACT = new Set([
  'hi', 'hey', 'mail', 'email', 'office', 'team', 'help', 'care', 'service', 'services', 'marketing', 'hr', 'careers', 'jobs',
  'recruitment', 'accounts', 'account', 'billing', 'finance', 'media', 'press', 'pr', 'partnerships', 'partners', 'business',
  'bd', 'operations', 'ops', 'enquiry', 'letstalk', 'talk', 'mailbox', 'desk', 'estate', 'estates', 'property', 'properties',
  'realestate', 'lettings', 'rentals', 'booking', 'bookings', 'reservations', 'security', 'facility', 'facilities', 'management',
  'projects', 'legal', 'compliance', 'it', 'tech', 'feedback', 'complaints', 'news', 'newsletter', 'online', 'web', 'website',
]);

const localPart = (email = '') => String(email).trim().toLowerCase().split('@')[0] || '';

function isGenericEmail(email) {
  const local = localPart(email).replace(/[0-9]+$/, '');
  if (!local) return true;
  return GENERIC_START.test(local) || GENERIC_EXACT.has(local);
}

// Can this address receive mail at all? Its domain must have a mail server
// (MX record). Made-up domains fail here instead of bouncing and hurting
// our sender reputation. Cached per domain for a day.
const mxCache = new Map();
// Asks DNS over HTTPS (Google, then Cloudflare): works on any host, no
// resolver setup needed. Status 3 = no such domain.
async function lookupMx(domain) {
  for (const url of [`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`, `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`]) {
    try {
      const res = await fetch(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const j = await res.json();
      if (j.Status === 3) return false;
      if (j.Status !== 0) continue;
      return (j.Answer || []).some((a) => a.type === 15 && !/\s\.$/.test(a.data));
    } catch { /* try the next one */ }
  }
  return null; // couldn't tell
}
async function canReceive(email) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1];
  if (!domain || !domain.includes('.')) return false;
  const hit = mxCache.get(domain);
  if (hit && Date.now() - hit.at < 864e5) return hit.ok;
  const ok = await lookupMx(domain);
  if (ok === null) return true; // DNS trouble isn't proof the domain is dead; don't cache
  mxCache.set(domain, { ok, at: Date.now() });
  return ok;
}

module.exports = { isGenericEmail, localPart, canReceive };
