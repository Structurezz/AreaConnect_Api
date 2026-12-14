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

module.exports = { isGenericEmail, localPart };
