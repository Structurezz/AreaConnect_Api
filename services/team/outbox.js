// The team's outbox rules, applied as each approved batch goes out (outreach,
// follow-up, health and send-emails approve):
//   - nobody hears from the team twice in a day, and not more than once every
//     MIN_GAP_DAYS (prospects and customer check-ins alike),
//   - never twice in one batch,
//   - emails with bot tells (placeholders, "as an AI", "delve"…) are held back,
//   - em/en dashes become commas/hyphens so it reads like a person wrote it.
// There's no email log here, so "last emailed" comes from the team's own
// finished email tasks (result.sent) plus Prospect.emailSentAt/followedUpAt.

const AgentTask = require('../../models/AgentTask');
const Prospect = require('../../models/Prospect');

const DAY = 864e5;
const MIN_GAP_DAYS = 5;
const EMAIL_JOBS = ['outreach', 'follow-up', 'health', 'send-emails'];
const BOT_TELLS = /\bas an ai\b|language model|\[(?:name|first name|company|your name|insert[^\]]*)\]|\{\{?\s*\w+\s*\}?\}|i hope this (?:email|message) finds you|\bdelve\b|\btapestry\b|\bin today'?s fast-paced\b/i;
const humanise = (t) => String(t || '').replace(/\s*—\s*/g, ', ').replace(/\s*–\s*/g, ' - ').replace(/,\s*,/g, ',');
const lc = (e) => String(e || '').trim().toLowerCase();

// email (lower-case) and `id:<record id>` → when the team last emailed them.
async function recentContacts(now = new Date()) {
  const since = new Date(+now - MIN_GAP_DAYS * DAY);
  const last = new Map();
  const note = (k, at) => { if (k && at && (!last.has(k) || last.get(k) < at)) last.set(k, at); };
  const tasks = await AgentTask.find({ job: { $in: EMAIL_JOBS }, finishedAt: { $gte: since }, 'result.sent.0': { $exists: true } })
    .select('input.emails input.prospects result.sent finishedAt').lean();
  for (const t of tasks) {
    const sent = new Set((t.result.sent || []).map(String));
    const at = new Date(t.finishedAt);
    for (const e of [...(t.input?.emails || []), ...(t.input?.prospects || [])]) {
      const id = String(e?.id || e?.estate || '');
      if (!sent.has(id)) continue;
      note(`id:${id}`, at);
      note(lc(e.email), at);
    }
  }
  const prs = await Prospect.find({ $or: [{ emailSentAt: { $gte: since } }, { followedUpAt: { $gte: since } }] }).select('email emailSentAt followedUpAt').lean();
  for (const p of prs) {
    const at = [p.emailSentAt, p.followedUpAt].filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0];
    note(`id:${p._id}`, at);
    note(lc(p.email), at);
  }
  return last;
}

// One per batch: outbox.hold(e, address) → why it mustn't go (or null; the
// address is then taken for this batch). outbox.clean(e) humanises the text.
async function openOutbox(now = new Date()) {
  const last = await recentContacts(now);
  const batch = new Set();
  return {
    clean: (e) => ({ ...e, subject: humanise(e.subject), text: humanise(e.text) }),
    hold(e, addr = e.email) {
      if ((e.subject || e.text) && BOT_TELLS.test(`${e.subject || ''}\n${e.text || ''}`)) return 'reads like a template or a bot, not sent';
      const key = lc(addr);
      if (key && batch.has(key)) return 'twice in one batch';
      const at = [last.get(key), last.get(`id:${e.id || e.estate || ''}`)].filter(Boolean).sort((a, b) => b - a)[0];
      if (at) {
        const days = (+now - +at) / DAY;
        if (days < 1) return 'already heard from us today';
        if (days < MIN_GAP_DAYS) return `heard from us ${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'} ago`;
      }
      if (key) batch.add(key);
      return null;
    },
  };
}

module.exports = { openOutbox, recentContacts, humanise, BOT_TELLS, MIN_GAP_DAYS };
