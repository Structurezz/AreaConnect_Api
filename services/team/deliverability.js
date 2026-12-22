// Keeping the pipeline reachable, so the team's emails land and our sender
// reputation (hello@area-connector.com) stays clean:
//   syncResend()   reads what actually happened to recent emails at Resend:
//                  bounced, or stuck "delivery_delayed" for 6 h+, marks the
//                  prospect so they're never emailed again
//   checkList()    domain check (MX) on prospects not checked yet, and the
//                  seeded sample prospects marked as such
//   reachable()    the filter outreach and follow-ups use. A shared inbox
//                  (info@, enquiries@…) we've never delivered to is only
//                  emailed when its mail is on Google or Microsoft: our own
//                  sends (Dec 2026) bounced 0/19 and 1/14 there, but 10/63 on
//                  self-hosted / small-host mail and 3/12 on Zoho, where sites
//                  publish an info@ nobody set up. Those wait for Sade/Tunde
//                  to find the person's own address.

const Prospect = require('../../models/Prospect');
const dns = require('dns').promises;
const { canReceive, isGenericEmail } = require('../../utils/emailQuality');

const BIG_MAIL = /(^|\.)(google\.com|googlemail\.com|outlook\.com|protection\.outlook\.com|microsoft\.com)$/i;
const mxCache = new Map();
async function bigMail(email) {
  const domain = String(email || '').split('@')[1]?.toLowerCase();
  if (!domain) return false;
  if (!mxCache.has(domain)) {
    let ok = false;
    try { ok = (await dns.resolveMx(domain)).some((m) => BIG_MAIL.test(String(m.exchange).replace(/\.$/, ''))); } catch { ok = false; }
    mxCache.set(domain, ok);
  }
  return mxCache.get(domain);
}
// Safe to email: delivered before, a personal address, or a shared inbox on Google/Microsoft mail.
const safeInbox = async (p) => p.emailStatus === 'ok' || !isGenericEmail(p.email) || bigMail(p.email);

const BAD = ['no_domain', 'bounced', 'undeliverable', 'sample'];
const reachableQuery = { emailStatus: { $nin: BAD } };

async function syncResend() {
  if (!process.env.RESEND_API_KEY) return { skipped: 'RESEND_API_KEY not set' };
  const res = await fetch('https://api.resend.com/emails?limit=100', { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
  const rows = (await res.json()).data || [];
  const out = { bounced: [], undeliverable: [], delivered: 0 };
  for (const e of rows) {
    const to = String(Array.isArray(e.to) ? e.to[0] : e.to || '').toLowerCase();
    if (!to) continue;
    if (e.last_event === 'bounced' || e.last_event === 'complained') out.bounced.push(to);
    else if (e.last_event === 'delivery_delayed' && Date.now() - new Date(e.created_at) > 6 * 36e5) out.undeliverable.push(to);
    else if (e.last_event === 'delivered') out.delivered++;
  }
  const mark = async (emails, status) => (emails.length ? (await Prospect.updateMany({ email: { $in: emails }, emailStatus: { $ne: status } }, { $set: { emailStatus: status, emailCheckedAt: new Date() } })).modifiedCount : 0);
  const delivered = rows.filter((e) => e.last_event === 'delivered').map((e) => String(Array.isArray(e.to) ? e.to[0] : e.to || '').toLowerCase());
  await Prospect.updateMany({ email: { $in: delivered }, emailStatus: { $exists: false } }, { $set: { emailStatus: 'ok', emailCheckedAt: new Date() } });
  return { ...out, newlyBounced: await mark(out.bounced, 'bounced'), newlyUndeliverable: await mark(out.undeliverable, 'undeliverable'), checked: rows.length };
}

async function checkList(limit = 120) {
  const sample = require('../../controllers/pitchController').SAMPLE_EMAILS || [];
  const samples = (await Prospect.updateMany({ email: { $in: sample }, emailStatus: { $ne: 'sample' } }, { $set: { emailStatus: 'sample', emailCheckedAt: new Date() } })).modifiedCount;
  const todo = await Prospect.find({ emailStatus: { $exists: false }, emailCheckedAt: null }).sort({ createdAt: -1 }).limit(limit).select('email').lean();
  let dead = 0;
  for (const p of todo) {
    const ok = await canReceive(p.email);
    await Prospect.updateOne({ _id: p._id }, { $set: ok ? { emailCheckedAt: new Date() } : { emailStatus: 'no_domain', emailCheckedAt: new Date() } });
    if (!ok) dead++;
  }
  return { samples, checked: todo.length, dead };
}

// Right before emailing: drop anyone whose domain can't receive mail.
async function reachable(list) {
  const keep = [];
  for (const p of list) {
    if (BAD.includes(p.emailStatus)) continue;
    if (!(await safeInbox(p))) continue; // risky shared inbox: not now, not marked
    if (await canReceive(p.email)) keep.push(p);
    else await Prospect.updateOne({ _id: p._id || p.id }, { $set: { emailStatus: 'no_domain', emailCheckedAt: new Date() } });
  }
  return keep;
}

module.exports = { syncResend, checkList, reachable, reachableQuery, BAD, safeInbox };
