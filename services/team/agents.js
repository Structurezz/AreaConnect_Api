// The AI team: seven agents, each with jobs that do real work on the
// platform. The runner (runner.js) runs scheduled jobs on time, Lagos time,
// around the clock, plus anything the standup, another agent or the admin
// asks for.
//
// A job: { key, title, at?: ['HH:MM'], every?: minutes, assignable?, run(ctx, input), approve?(ctx, task) }
// run returns { summary, result?, approval? }. With `approval: { emails }` or
// `{ prospects }`, the batch is checked by Funmi (qa.js), then sent on
// autopilot or waits in admin → AI team for a yes. Any other approval (Ada's
// `{ rules }`) always waits for Michael: autopilot never decides it.
//
// ctx: { log(kind, text, data), metrics(), handoff(agent, job, title, input), settings, now }

const Prospect = require('../../models/Prospect');
const Article = require('../../models/Article');
const SocialPost = require('../../models/SocialPost');
const DemoBooking = require('../../models/DemoBooking');
const Estate = require('../../models/Estate');
const AgentTask = require('../../models/AgentTask');
const AppConfig = require('../../models/AppConfig');
const { think, investigate, isAiConfigured, COMPANY } = require('./brain');
const M = require('./metrics');
const { isGenericEmail } = require('../../utils/emailQuality');
const { closest } = require('./similar');
const { reachable, reachableQuery } = require('./deliverability');
const { canReceive } = require('../../utils/emailQuality');
const { openOutbox, recentContacts } = require('./outbox');
// brain.vet strips invented blockers and filler from model-written text
// (read lazily: brain.js may be mid-edit and must not break loading).
const vet = (t) => { if (t == null || t === '') return ''; const v = require('./brain').vet; return String((v ? v(String(t)) : t) || '').trim(); };

const DAY = 864e5;
const SITE = 'https://area-connector.com';
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Gemini sometimes signs off itself; the signature is added for us.
const unsign = (t = '') => String(t).replace(/\n+\s*(best|kind regards|regards|warm regards|warmly|cheers|thanks|thank you|sincerely)[^\n]*(\n[^\n]*){0,3}$/i, '').replace(/[\s,]*(best,?\s*)?michael orizu[^\n]*$/i, '').trim();
const getCfg = async (key, def) => (await AppConfig.findOne({ key }).lean())?.value ?? def;
const setCfg = (key, value) => AppConfig.updateOne({ key }, { $set: { value } }, { upsert: true });
// Lagos is UTC+1 all year (no DST), so a plain offset is exact.
const lagosDay = (d) => new Date(+new Date(d) + 36e5).toISOString().slice(0, 10);
const lagosAt = (day, hm) => { const [y, mo, da] = day.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(Date.UTC(y, mo - 1, da, h - 1, mi)); };
const weekOf = (d) => lagosDay(+lagosAt(lagosDay(d), '12:00') - ((new Date(+new Date(d) + 36e5).getUTCDay() + 6) % 7) * DAY); // Monday
const fmtWhen = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// A plain, personal email from Michael (replies go to him). buildPersonal
// is also the admin's preview of exactly what goes out.
function buildPersonal({ to, subject, text }) {
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#0f172a;max-width:560px">${
    esc(text).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${p.replace(/\n/g, '<br>')}</p>`).join('')
  }<p style="margin:18px 0 0;color:#475569">Michael Orizu<br>Founder, AreaConnector<br><a href="${SITE}" style="color:#059669">area-connector.com</a></p></div>`;
  return { to, subject, html, text: `${text}\n\nMichael Orizu\nFounder, AreaConnector\n${SITE}`, replyTo: 'michael@area-connector.com' };
}
async function sendPersonal(msg) {
  const { sendEmail, FROM } = require('../emailService');
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY not set');
  const res = await sendEmail({ from: FROM(), ...buildPersonal(msg) });
  if (res?.error) throw new Error(res.error.message || 'Email failed');
  return res;
}

// Tunde's emails to prospects always go in the pitch template (logo, the
// moving AreaMates phone, buttons, Michael's photo): Michael's rule, Dec 2026.
async function sendTemplated(msg) {
  const { sendTemplatedEmail } = require('../emailService');
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY not set');
  return sendTemplatedEmail(msg);
}

// What Tunde talks about with each kind of site (Michael, 22 Dec 2026: never
// the estate email to a school, hotel, hospital, university or factory).
const SECTOR_TALK = {
  estate: 'estate: visitor passes and the gate, service charge/levy collection, resident notices, security alerts',
  school: 'school (primary/secondary): safe pick-ups (who collects which child), visitors at the gate, school fees, parent notices, emergencies. Free for schools up to 300 students. Never say estate, residents or service charge',
  university: 'university: campus gates, hostel visiting hours, porters and wardens, student ID checks, directions to halls, student notices. Never say estate, residents or service charge',
  hotel: 'hotel: guest visitors linked to rooms, access ending at check-out, deliveries and vehicles at the gate, staff shifts. Never say estate, residents, dues or service charge',
  hospital: 'hospital: visiting hours and per-patient visitor limits, the gate (ambulances, deliveries, visitors), staff on duty, emergency alerts. FREE for hospitals. Never say estate, residents, dues or service charge',
  industrial: 'industrial site/factory: contractor and supplier access with safety inductions, deliveries and vehicles, shifts and roll call, incident alerts. Never say estate, residents, dues or service charge',
};
const sectorOf = (p) => require('../emailService').prospectSector(p);
const sectorTalk = (list) => `What to talk about, by kind of site (STRICT: each email must match that person's kind of site; an estate email to anyone else is a failure):\n${[...new Set(list)].map((k) => `- ${SECTOR_TALK[k]}`).join('\n')}`;
// The plain fallback when Gemini didn't write a follow-up.
const SECTOR_LINE = {
  estate: 'visitor passes, gate security and dues collection',
  school: 'safe pick-ups, visitors at the gate and school fees',
  university: 'campus gates, hostel visiting hours and student notices',
  hotel: 'guest visitors, deliveries at the gate and staff shifts',
  hospital: 'visiting hours, the gate and staff on duty (free for hospitals)',
  industrial: 'contractor access, safety inductions, deliveries and shifts',
};

// ════════════════════════════════════════════════════════════════════
// Ada: social media manager
// ════════════════════════════════════════════════════════════════════
// Posting rules (publisher.js, AppConfig 'social.rules'): Ada may ASK to
// change them; only Michael's yes in admin → AI team (runner.decide →
// approve) changes them. The request emails him and waits.
async function askRuleChange(ctx, want, reason) {
  const P = require('../social/publisher');
  const now = await P.loadRules({ fresh: true });
  const cur = { maxPerDay: now.maxPerDay, minGapHours: now.minGapHours, quiet: { ...now.quiet } };
  let next;
  try { next = P.cleanRules(want, cur); } catch (err) { return { summary: `Couldn't ask for that rule change: ${err.message}` }; }
  if (JSON.stringify(next) === JSON.stringify(cur)) return { summary: `The posting rules are already ${P.describeRules(cur)}` };
  if (await AgentTask.exists({ agent: 'ada', job: 'posting-rules', status: 'needs_approval' })) return { summary: 'A posting-rules request is already waiting for Michael' };
  const why = String(reason || '').trim().slice(0, 600) || 'More room for posts';
  const to = (ctx.settings?.copyTo || []).filter(Boolean);
  const row = (l, a, b) => `<tr><td style="padding:6px 12px 6px 0;color:#64748b">${l}</td><td style="padding:6px 12px 6px 0">${esc(a)}</td><td style="padding:6px 0;font-weight:700;color:${String(a) === String(b) ? '#0f172a' : '#be185d'}">${esc(b)}</td></tr>`;
  if (to.length && process.env.RESEND_API_KEY) {
    const { sendEmail, FROM } = require('../emailService');
    await sendEmail({ from: FROM(), to, subject: `Ada asks: change the posting rules to ${P.describeRules(next)}`.slice(0, 180),
      text: `Ada would like to change the posting rules.

${why}

Now: ${P.describeRules(cur)}
Asked for: ${P.describeRules(next)}

Nothing changes until you approve it: https://admin.area-connector.com/team`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#0f172a"><div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#ec4899">AREACONNECTOR AI TEAM · NEEDS YOUR OK</div>
    <h1 style="font-size:19px;margin:6px 0 12px">Ada would like to change the posting rules</h1><p style="font-size:14px;line-height:1.55">${esc(why)}</p>
    <table style="font-size:14px;border-collapse:collapse;margin:8px 0 14px"><tr><th></th><th style="text-align:left;color:#64748b;font-size:12px">Now</th><th style="text-align:left;color:#64748b;font-size:12px">Asked for</th></tr>
    ${row('Posts a day', cur.maxPerDay, next.maxPerDay)}${row('Hours between posts', cur.minGapHours, next.minGapHours)}${row('Quiet hours (Lagos)', `${cur.quiet.from}–${cur.quiet.to}`, `${next.quiet.from}–${next.quiet.to}`)}</table>
    <p style="font-size:13px;color:#64748b">Nothing changes until you approve it: <a href="https://admin.area-connector.com/team" style="color:#ec4899">admin → AI team → Waiting for you</a></p></div>` })
      .catch((err) => console.warn('[team] rules request email failed:', err.message));
  }
  return { summary: `Asks to change the posting rules from ${P.describeRules(cur)} to ${P.describeRules(next)}: ${why}`, approval: { rules: { before: cur, after: next, reason: why } } };
}
// Ada's results when the guard said the day was full (ada.js finishPost).
const LIMIT_HIT = 'and the limit is \\d+ a day';

const ada = {
  key: 'ada', name: 'Ada', role: 'Social media manager', color: '#ec4899',
  expertise: `How you work: you think in hooks, not features. The first second of a Reel and the first line of a caption decide everything. You know Lagos estate life (gate wahala, unknown visitors, levy defaulters, WhatsApp group chaos, generator and security levies) and turn it into relatable, specific moments. You judge posts by saves, shares and comments, not likes; you double down on formats that get them and drop the ones that don't. Every post has one clear next step (link in bio → free trial or demo). You watch what works for proptech and Nigerian B2B brands, and you never post anything generic that could be from any company.`,
  mission: 'Runs Instagram and Facebook: posts every day (Reels, pictures, the blog), joins what Nigeria is talking about, answers comments and flags people who could buy. Can ask Michael to change the posting rules (posts a day, gap, quiet hours); they only change when he says yes.',
  autopilotable: true,
  jobs: [
    {
      key: 'social-watch', title: 'Check the social schedule', every: 30,
      async run(ctx) {
        const P = require('../social/publisher');
        const soon = new Date(+ctx.now + 30 * 36e5);
        const broken = await SocialPost.find({ status: 'draft', renderStatus: 'failed', scheduledFor: { $lte: soon } }).sort({ scheduledFor: 1 }).limit(4);
        for (const row of broken) {
          ctx.log('note', `Redrawing a ${row.postAs === 'video' ? 'Reel' : 'picture'} that failed to draw (${row.format}, ${row.slotTime || 'one-off'})`);
          await P.renderRow(row).catch(() => {});
        }
        // Each failure is reported once, not on every check.
        const failed = await SocialPost.find({ status: 'failed', updatedAt: { $gte: new Date(+ctx.now - 2 * 36e5) }, failAlertedAt: null }).select('slotKey error format').lean();
        if (failed.length) await SocialPost.updateMany({ _id: { $in: failed.map((f) => f._id) } }, { $set: { failAlertedAt: new Date() } });
        for (const f of failed) ctx.log('alert', `A post didn't go out (${f.format}, ${f.slotKey.replace('social:', '')}): ${String(f.error || '').slice(0, 140)}`);
        const upcoming = await SocialPost.countDocuments({ status: 'draft', scheduledFor: { $gte: ctx.now, $lte: soon } });
        return { summary: `Schedule checked: ${upcoming} posts ready for the next 30 h${broken.length ? `, ${broken.length} redrawn` : ''}${failed.length ? `, ${failed.length} failed` : ''}` };
      },
    },
    {
      key: 'social-mix', title: 'Make sure every day mixes Reels, pictures and the blog', at: ['06:30', '18:30'],
      async run(ctx) {
        const P = require('../social/publisher');
        const days = {};
        for (const r of await SocialPost.find({ status: 'draft', scheduledFor: { $gte: ctx.now, $lte: new Date(+ctx.now + 2 * DAY) } }).sort({ scheduledFor: 1 })) {
          const d = r.slotKey.slice(7, 17);
          (days[d] = days[d] || []).push(r);
        }
        let switched = 0;
        for (const [d, rows] of Object.entries(days)) {
          const reels = rows.filter((r) => r.postAs === 'video').length;
          if (reels >= 2) continue;
          // Turn untouched feature / sector pictures into Reels until there are two.
          for (const r of rows.filter((x) => x.postAs !== 'video' && ['feature', 'sector'].includes(x.format) && !x.editedBy && !x.captionEdited)) {
            if (rows.filter((x) => x.postAs === 'video').length >= 2) break;
            await P.redrawPost(r, { postAs: 'video' });
            await r.save();
            P.renderLater(r);
            switched++;
            ctx.log('note', `${d}: only ${reels} Reel${reels === 1 ? '' : 's'} planned, so the ${r.slotTime} ${r.format} post is now a Reel`);
          }
        }
        const removed = await require('./ada').dedupeDrafts(ctx);
        return { summary: `${switched ? `Switched ${switched} pictures to Reels so every day has at least two` : `Next two days are well mixed (${Object.keys(days).length} days checked)`}${removed ? `; removed ${removed} repeated drafts` : ''}` };
      },
    },
    {
      key: 'social-post', title: 'Make an extra social post', assignable: true,
      inputs: 'format (feature|sector|tip|fun|article), topic (optional), postAs (image|video)',
      run: (ctx, input) => require('./ada').socialPost(ctx, input),
    },
    {
      key: 'trend-post', title: 'Join what Nigeria is talking about today', at: ['11:30', '17:30'], assignable: true, inputs: 'none',
      run: (ctx) => require('./ada').trendPost(ctx),
    },
    {
      key: 'community', title: 'Answer comments on our posts', every: 20,
      run: (ctx) => require('./ada').community(ctx),
    },
    {
      key: 'posting-rules', title: 'Ask Michael to change the posting rules (posts a day, gap, quiet hours)', assignable: true,
      inputs: 'maxPerDay (1–12), minGapHours (1–8), quietFrom (HH:MM Lagos), quietTo (HH:MM Lagos), reason (why; give only what should change)',
      run: (ctx, input = {}) => askRuleChange(ctx, input, input.reason),
      async approve(ctx, task) {
        const P = require('../social/publisher');
        const r = await P.setRules(task.input?.rules?.after || {}, task.decidedBy || 'Michael');
        return { summary: `Posting rules are now ${P.describeRules(r)}`, result: { rules: r } };
      },
    },
    {
      // When the limit keeps getting in the way and Instagram has been happy,
      // ask for one more post a day. One step at a time, never past 8.
      key: 'rules-check', title: 'Check whether the posting limit is holding us back', at: ['17:15'],
      async run(ctx) {
        const P = require('../social/publisher');
        const r = await P.loadRules({ fresh: true });
        const pause = await P.getPause();
        const since = new Date(+ctx.now - 7 * DAY);
        if (pause.strikes || (pause.since && new Date(pause.since) > new Date(+ctx.now - 14 * DAY))) return { summary: 'Posting was paused in the last two weeks, so no rule change' };
        if (r.changedAt && new Date(r.changedAt) > since) return { summary: 'The rules changed this week; giving them time' };
        if (await AgentTask.exists({ agent: 'ada', job: 'posting-rules', status: { $in: ['needs_approval', 'rejected'] }, updatedAt: { $gte: since } })) return { summary: 'A rules request is waiting or was turned down this week' };
        if (r.maxPerDay >= Math.min(8, P.RULE_LIMITS.maxPerDay[1])) return { summary: `Already at ${r.maxPerDay} a day; not asking for more` };
        const [noRoom, posted] = await Promise.all([
          AgentTask.countDocuments({ agent: 'ada', summary: { $regex: LIMIT_HIT }, finishedAt: { $gte: since } }),
          SocialPost.find({ $or: [{ status: 'posted', postedAt: { $gte: since } }, { 'instagram.status': 'posted', 'instagram.postedAt': { $gte: since } }] }).select('postedAt instagram.postedAt').lean(),
        ]);
        const perDay = {};
        for (const p of posted) { const d = lagosDay(p.postedAt || p.instagram?.postedAt); perDay[d] = (perDay[d] || 0) + 1; }
        const fullDays = Object.values(perDay).filter((n) => n >= r.maxPerDay).length;
        if (fullDays < 3 && noRoom < 3) return { summary: `The limit isn't in the way (${fullDays} full day${fullDays === 1 ? '' : 's'}, ${noRoom} post${noRoom === 1 ? '' : 's'} with no room this week)` };
        return askRuleChange(ctx, { maxPerDay: r.maxPerDay + 1 }, `We hit the ${r.maxPerDay}-a-day limit on ${fullDays} of the last 7 days, and ${noRoom} post${noRoom === 1 ? '' : 's'} I made had no room to go out. Instagram hasn't paused us in two weeks, so one more post a day (${r.maxPerDay + 1}) is a safe step. I'll keep the ${r.minGapHours}-hour gap and the quiet hours.`);
      },
    },
  ],
};

// ════════════════════════════════════════════════════════════════════
// Tunde: sales
// ════════════════════════════════════════════════════════════════════
const LAGOS_CHANNELS = [
  { types: ['estate_manager'], roles: ['Managing Director', 'Facility Manager', 'Head of Operations', 'CEO'], keywords: 'facility management company managing residential estates' },
  { types: ['security_company'], roles: ['Managing Director', 'CEO', 'Head of Operations', 'Founder'], keywords: 'private security company guarding gated estates' },
  { types: ['developer'], roles: ['CEO', 'Managing Director', 'Founder', 'Director'], keywords: 'gated estate developer new estate' },
  { types: ['residents_assoc'], roles: ['Chairman', 'Estate Manager', 'Director'], keywords: 'estate residents association chairman' },
];
const LAGOS_AREAS = ['Lekki', 'Ajah', 'Ikoyi', 'Victoria Island', 'Magodo', 'Gbagada', 'Ikeja GRA', 'Surulere', 'Yaba', 'Sangotedo', 'Chevron', 'Ikota'];

// "Not Applicable", "N/A"… aren't people to write to.
const realName = (n = '') => /[a-z]{2,}/i.test(n) && !/not applicable|^n\/?a$|unknown|^none$|^info$/i.test(String(n).trim());
// Does this page really show this address? (Gemini sometimes "finds" one by
// guessing the pattern; guessed addresses bounce.)
async function onPage(email, url) {
  try {
    if (!/^https?:\/\//i.test(url)) return false;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; AreaConnectorBot/1.0)' } });
    if (!res.ok) return false;
    const html = (await res.text()).toLowerCase().replace(/&#64;|&#x40;|\s*\[at\]\s*|\s*\(at\)\s*/g, '@').replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/g, '.');
    return html.includes(email.toLowerCase());
  } catch { return false; }
}

// People already sitting in a batch that waits for Michael (e.g. held by Funmi).
const waitingIds = async (job) => new Set((await AgentTask.find({ agent: 'tunde', job, status: 'needs_approval' }).select('input').lean())
  .flatMap((t) => (t.input?.prospects || t.input?.emails || []).map((e) => String(e.id))));
// How many new prospects Tunde may pitch a day. Ramps up as sending stays
// clean (half again on the best of the last 3 days, 40 to start, up to 150;
// TEAM_DAILY_PITCH_CAP raises or lowers the ceiling), and drops to 30 while
// more than 5% of the last week's pitches bounced, to protect the domain.
async function pitchCap(now = new Date()) {
  const ceiling = Number(process.env.TEAM_DAILY_PITCH_CAP) > 25 ? Number(process.env.TEAM_DAILY_PITCH_CAP) : 150;
  const week = await Prospect.find({ emailSentAt: { $gte: new Date(+now - 7 * DAY) } }).select('emailSentAt emailStatus').lean();
  const bounced = week.filter((p) => ['bounced', 'undeliverable'].includes(p.emailStatus)).length;
  if (week.length >= 20 && bounced / week.length > 0.05) return { cap: 30, why: `${bounced} of ${week.length} pitches bounced this week` };
  const perDay = [1, 2, 3].map((d) => week.filter((p) => +now - p.emailSentAt < d * DAY && +now - p.emailSentAt >= (d - 1) * DAY).length);
  return { cap: Math.min(ceiling, Math.max(40, Math.round(Math.max(...perDay) * 1.5))), why: '' };
}
// Sites in the cities we sell in now (Lagos first, then Abuja, Port Harcourt, Ibadan).
const TARGET_RE = /lagos|abuja|fct|federal capital|port harcourt|rivers|ibadan|oyo/i;
const inTarget = (p) => TARGET_RE.test(p.state || '') || TARGET_RE.test(p.city || '') || LAGOS_RE.test(p.city || '') || /maitama|wuse|gwarinpa|asokoro|lugbe|jabi|trans-amadi|rumuola|bodija|jericho/i.test(p.city || '');
// Small organisations whose head reads the published inbox: a shared address is fine.
const SHARED_OK = new Set(['school', 'hotel', 'hospital']);
// Anyone else's shared inbox once Sade/Tunde looked for their own address
// and found none (directLookupAt): published, so it doesn't bounce.
const pitchable = (p) => !isGenericEmail(p.email) || SHARED_OK.has(p.type) || Boolean(p.directLookupAt);
const tunde = {
  key: 'tunde', name: 'Tunde', role: 'Sales lead', color: '#f59e0b',
  expertise: `How you work: you sell like a top Nigerian B2B closer. You go after people who control many sites (facility management firms, security companies, developers at handover, residents' association chairs), because one yes there is 10–30 estates. You lead with their pain (unknown visitors, gatemen with paper logbooks, unpaid service charges, residents complaining in WhatsApp groups) in their words, not our features. You personalise every touch with something real about their company or estate, keep emails short with one easy ask, and follow up with value, not 'just checking in'. You know Nigerian buyers trust referrals and people they've met, so you look for warm paths (mutual estates, associations, NIESV, IFMA Nigeria) and suggest WhatsApp or a call when email goes quiet. You track what gets replies and change the message when it doesn't. Shared inboxes (info@) are a waste: you find the decision-maker.`,
  mission: 'Runs the sales office: emails the fresh leads Sade finds every day (estates, schools, universities, hotels, hospitals, industrial sites; Lagos first, then Abuja, Port Harcourt and Ibadan), follows up, finds decision-makers\' own addresses, and briefs you before every demo.',
  autopilotable: true,
  jobs: [
    {
      key: 'prospects', title: 'Find new prospects', at: ['10:00', '15:00', '20:00'], assignable: true,
      inputs: 'states (Nigerian state names, optional), keywords (optional), types (developer|estate_manager|property_company|investment_firm|government|residents_assoc, optional)',
      async run(ctx, input = {}) {
        const { findProspects } = require('../../controllers/pitchController');
        // The plan: Lagos, through people who control many estates. Each run
        // takes the next channel and the next part of Lagos.
        const runs = await AgentTask.countDocuments({ agent: 'tunde', job: 'prospects', status: 'done' });
        const channel = LAGOS_CHANNELS[runs % LAGOS_CHANNELS.length];
        const area = LAGOS_AREAS[Math.floor(runs / LAGOS_CHANNELS.length) % LAGOS_AREAS.length];
        const focus = input.types || input.keywords ? {} : { types: channel.types, roles: channel.roles, keywords: `${channel.keywords} ${area}` };
        // THE PLAN is Lagos: other states asked for (by a standup, Bayo or a
        // sub-agent) are ignored.
        // Companies first, then the addresses their own sites publish
        // (leadFinder.js); the old one-shot search only as a fallback.
        if (!input.types && !input.keywords) {
          const { findLeads } = require('./leadFinder');
          const l = await findLeads({ channel, area, type: channel.types[0] }).catch((err) => { console.warn('[team] lead finder:', err.message); return null; });
          if (l?.added) {
            ctx.log('insight', `Found ${l.added} new ${channel.keywords.split(' ').slice(0, 3).join(' ')} leads in ${area}: ${l.ready} with the decision-maker's own email, ${l.added - l.ready} waiting for one. ${l.data.slice(0, 4).map((p) => `${p.name} (${p.company})`).join(', ')}`);
            return { summary: `Found ${l.added} new leads in ${area} (${l.ready} ready to email, ${l.added - l.ready} need the person's own address)`, result: { ...l, data: undefined, area } };
          }
        }
        const r = await findProspects({ count: 15, ...focus, ...input, states: ['Lagos'], zones: [], statesPerRun: 1 });
        if (r.added) ctx.log('insight', `Found ${r.added} new decision-makers in ${r.searched.join(', ')}: ${r.data.slice(0, 4).map((p) => `${p.name} (${p.company})`).join(', ')}${r.added > 4 ? '…' : ''}`);
        return { summary: r.added ? `Found ${r.added} new prospects in ${r.searched.join(', ')}` : `Searched ${channel.keywords} in ${area}: nothing new this time`, result: { added: r.added, searched: r.searched, area } };
      },
    },
    {
      // A shared inbox (info@, contact@…) only gets a canned reply, so before
      // each outreach run Tunde looks for the decision-maker's own address.
      key: 'direct-emails', title: 'Find decision-makers\' own email addresses', at: ['09:50', '14:50', '19:50'], assignable: true, inputs: 'none',
      async run(ctx) {
        // Schools, hotels and clinics too when their info@ isn't on Google or
        // Microsoft mail (those bounce: deliverability.safeInbox).
        const { safeInbox } = require('./deliverability');
        const todo = [];
        for (const p of await Prospect.find({ status: 'new', emailSentAt: null, directLookupAt: null, type: { $ne: 'government' } }).sort({ createdAt: -1 }).limit(300).lean()) {
          if (todo.length >= 10) break;
          if (isGenericEmail(p.email) && realName(p.name) && (!SHARED_OK.has(p.type) || !(await safeInbox(p)))) todo.push(p);
        }
        if (!todo.length) return { summary: 'Every prospect waiting for a pitch has their own email address' };
        // Cheapest and surest first: their own website's pages.
        const LF = require('./leadFinder');
        const quick = new Map();
        for (const p of todo) {
          const origin = p.website && /^https?:/i.test(p.website) ? new URL(p.website).origin : '';
          const onSite = origin ? (await LF.siteEmails(origin)).filter((e) => !isGenericEmail(e) && LF.belongsTo(e, p.name)) : [];
          const email = onSite[0];
          if (email && await canReceive(email) && !(await Prospect.exists({ email, _id: { $ne: p._id } }))) quick.set(String(p._id), { email, source: origin });
        }
        if (!isAiConfigured() && !quick.size) return { summary: `${todo.length} prospects only have a shared inbox; skipped them (Gemini is off)` };
        const found = quick.size === todo.length ? [] : await think(`${COMPANY}

You are Tunde, AreaConnector's sales lead. For each person below we only have a shared company inbox, which gets generic replies. Search the web (company website team/contact pages, LinkedIn, press releases, directories, news interviews) for THIS PERSON'S OWN publicly listed email address.
Rules: only an address you actually saw published for that person; never guess a pattern like firstname@domain; never return a shared inbox (info@, contact@, hello@, sales@, admin@, enquiries@, office@, support@…). If you can't find it, return an empty email.

${todo.map((p, i) => `${i + 1}. ${p.name}, ${p.title || 'decision-maker'} at ${p.company}${p.city ? ` (${p.city})` : ''}${p.website ? `, ${p.website}` : ''}. Shared inbox on file: ${p.email}`).join('\n')}

Return ONLY JSON: [{"n": number, "email": string, "source": string (url where you saw it)}]`, { search: true, temperature: 0.2, timeoutMs: 120_000 }).catch(() => null);
        const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
        const upgraded = [];
        for (const [i, p] of todo.entries()) {
          const q = quick.get(String(p._id));
          const set = { directLookupAt: new Date() };
          if (q) {
            Object.assign(set, { email: q.email, notes: `${p.notes ? `${p.notes}\n` : ''}Own email found by Tunde (was ${p.email}): ${q.source}` });
            upgraded.push(`${p.name} (${p.company})`);
            await Prospect.updateOne({ _id: p._id }, { $set: set });
            continue;
          }
          const f = Array.isArray(found) ? found.find((x) => x.n === i + 1) : null;
          const email = String(f?.email || '').trim().toLowerCase();
          // No guesses: the address must actually appear on the page cited, and
          // its domain must receive mail.
          if (EMAIL_OK.test(email) && !isGenericEmail(email) && f.source && await onPage(email, f.source) && await canReceive(email) && !(await Prospect.exists({ email, _id: { $ne: p._id } }))) {
            Object.assign(set, { email, notes: `${p.notes ? `${p.notes}\n` : ''}Own email found by Tunde (was ${p.email}): ${String(f.source).slice(0, 200)}` });
            upgraded.push(`${p.name} (${p.company})`);
          }
          await Prospect.updateOne({ _id: p._id }, { $set: set });
        }
        if (upgraded.length) ctx.log('insight', `Found the decision-maker's own email for ${upgraded.join(', ')}. Their shared inboxes won't be used`);
        return { summary: `Looked up ${todo.length} people we only had a shared inbox for: found ${upgraded.length} own address${upgraded.length === 1 ? '' : 'es'}${todo.length - upgraded.length ? `, ${todo.length - upgraded.length} won't be emailed` : ''}`, result: { upgraded } };
      },
    },
    {
      // What actually happened to our emails (Resend): bounced or stuck
      // addresses are marked and never emailed again; new prospects get a
      // domain check. Keeps hello@area-connector.com out of spam folders.
      key: 'check-deliveries', title: 'Check which emails really arrived', every: 60,
      async run(ctx) {
        const D = require('./deliverability');
        const r = await D.syncResend().catch((err) => ({ error: err.message }));
        const l = await D.checkList();
        const bad = (r.newlyBounced || 0) + (r.newlyUndeliverable || 0) + l.dead + l.samples;
        if (bad) ctx.log('insight', `Cleaned the pipeline: ${[r.newlyBounced && `${r.newlyBounced} bounced`, r.newlyUndeliverable && `${r.newlyUndeliverable} undeliverable`, l.dead && `${l.dead} with no mail server`, l.samples && `${l.samples} sample prospects`].filter(Boolean).join(', ')}. They won't be emailed again`);
        return { summary: r.error ? `Couldn't read Resend (${r.error}); checked ${l.checked} domains, ${l.dead} dead` : `Resend: ${r.delivered} of the last ${r.checked} delivered${r.bounced?.length ? `, ${r.bounced.length} bounced` : ''}${r.undeliverable?.length ? `, ${r.undeliverable.length} undeliverable` : ''}; checked ${l.checked} domains, ${l.dead} dead` };
      },
    },
    {
      key: 'outreach', title: 'Email new prospects', at: ['08:40', '10:40', '12:40', '14:40', '16:40', '18:40'],
      async run(ctx) {
        const sentToday = await Prospect.countDocuments({ emailSentAt: { $gte: new Date(+ctx.now - DAY) } });
        const { cap, why: capWhy } = await pitchCap(ctx.now);
        // Spread over the day's six runs.
        const room = Math.min(Math.max(0, cap - sentToday), Math.ceil(cap / 4));
        if (!room) return { summary: `Already emailed ${sentToday} prospects in 24 h (today's cap ${cap}${capWhy ? `: ${capWhy}` : ''})` };
        // On autopilot a waiting batch never blocks new emails (the runner sends it).
        const pending = !ctx.settings.autopilot?.tunde && await AgentTask.exists({ agent: 'tunde', job: 'outreach', status: 'needs_approval', 'input.qa.heldBatch': { $ne: true } });
        if (pending) return { summary: 'An outreach batch is still waiting for your approval' };
        const held = await waitingIds('outreach');
        // Newest first (fresh leads from Sade), Lagos ahead of the other
        // target cities; never government.
        const fresh = (await Prospect.find({ status: 'new', emailSentAt: null, type: { $ne: 'government' }, ...reachableQuery }).sort({ createdAt: -1 }).limit(room * 3 + 80).lean())
          .filter((p) => realName(p.name) && pitchable(p) && !held.has(String(p._id)) && inTarget(p))
          .sort((a, b) => Number(/lagos/i.test(b.state || '') || LAGOS_RE.test(b.city || '')) - Number(/lagos/i.test(a.state || '') || LAGOS_RE.test(a.city || '')));
        // Only addresses that can receive mail (dead domains are marked and skipped).
        const list = (await reachable(fresh.slice(0, room * 3 + 30))).slice(0, room);
        if (!list.length) return { summary: 'No new prospects with an address we can email; Sade\'s next sweep will find more' };
        return {
          summary: `Ready to email ${list.length} new prospect${list.length === 1 ? '' : 's'} the AreaConnector pitch`,
          approval: { prospects: list.map((p) => ({ id: String(p._id), name: p.name, company: p.company, email: p.email, city: p.city, sector: require('../emailService').prospectSector(p), ...(isGenericEmail(p.email) ? { sharedOk: true } : {}) })) },
        };
      },
      async approve(ctx, task) {
        const { sendPitchEmail, prospectSector } = require('../emailService');
        const out = { sent: [], failed: [], skipped: [] };
        const box = await openOutbox();
        for (const p of task.input.prospects || []) {
          const pr = await Prospect.findById(p.id);
          if (!pr || pr.emailSentAt || pr.status !== 'new') { out.skipped.push({ id: p.id, why: 'already emailed or removed' }); continue; }
          const why = box.hold({ id: p.id }, pr.email);
          if (why) { out.skipped.push({ id: p.id, why }); continue; }
          try {
            const r = await sendPitchEmail({ to: pr.email, name: pr.name, title: pr.title, company: pr.company, city: pr.city, sector: prospectSector(pr) });
            if (r?.skipped) { out.skipped.push({ id: p.id, why: 'email is off on the server' }); continue; }
            pr.status = 'contacted'; pr.emailSentAt = new Date(); await pr.save();
            out.sent.push(p.id);
          } catch (err) { out.failed.push({ id: p.id, error: err.message }); console.warn('[team] pitch to', pr.email, err.message); }
          await new Promise((r) => setTimeout(r, 1200)); // gentle on the sender
        }
        return { summary: `Emailed ${out.sent.length} prospect${out.sent.length === 1 ? '' : 's'}${out.skipped.length ? `, skipped ${out.skipped.length}` : ''}${out.failed.length ? ` (${out.failed.length} failed)` : ''}`, result: { ...out, sentAt: new Date() } };
      },
    },
    {
      key: 'follow-up', title: 'Follow up with prospects who went quiet', at: ['11:15', '16:15'],
      async run(ctx) {
        // On autopilot a waiting batch never blocks new emails (the runner sends it).
        const pending = !ctx.settings.autopilot?.tunde && await AgentTask.exists({ agent: 'tunde', job: 'follow-up', status: 'needs_approval', 'input.qa.heldBatch': { $ne: true } });
        if (pending) return { summary: 'Yesterday\'s follow-ups are still waiting for your approval' };
        const held = await waitingIds('follow-up');
        const due = (await reachable((await Prospect.find({ status: 'contacted', emailSentAt: { $lte: new Date(+ctx.now - 6 * DAY) }, followedUpAt: null, type: { $ne: 'government' }, ...reachableQuery }).sort({ emailSentAt: 1 }).limit(200).lean())
          .filter((p) => !held.has(String(p._id)) && pitchable(p) && inTarget(p)))).slice(0, 30);
        if (!due.length) return { summary: 'No one is due a follow-up today' };
        let emails;
        if (isAiConfigured()) {
          emails = await think(`${COMPANY}

You are Tunde, AreaConnector's sales lead. ${tunde.expertise}

You are writing short follow-up emails (signed off later as Michael Orizu, the founder) to people who got our pitch email about a week ago and didn't reply. Each email: 60–100 words, warm and human, Nigerian business English, one specific reason AreaConnector helps THEIR kind of organisation, and one easy ask (a 15-minute demo at ${SITE}/contact or starting the free trial). No pressure, no fake urgency, no invented facts. No sign-off (it's added).

People:
${due.map((p, i) => `${i + 1}. ${p.name}, ${p.title || 'decision-maker'} at ${p.company} (${p.type}, ${sectorOf(p).toUpperCase()}, ${p.city || 'Nigeria'})`).join('\n')}

${sectorTalk(due.map(sectorOf))}

Return JSON: [{"n": number, "subject": string, "text": string}]`, { temperature: 0.8, smart: true, timeoutMs: 120_000 }).catch(() => null);
        }
        const drafts = due.map((p, i) => {
          const ai = Array.isArray(emails) ? emails.find((e) => e.n === i + 1) : null;
          const first = p.name.split(' ')[0];
          return {
            id: String(p._id), name: p.name, company: p.company, email: p.email, sector: sectorOf(p), ...(isGenericEmail(p.email) ? { sharedOk: true } : {}),
            subject: ai?.subject || `Quick follow-up, ${first}`,
            text: unsign(ai?.text) || `Hi ${first},\n\nI wrote last week about AreaConnector, the app that handles ${SECTOR_LINE[sectorOf(p)]} for places like ${p.company}. I know inboxes get busy, so I'll keep this short.\n\nWould a 15-minute demo be useful? You can pick a time at ${SITE}/contact, or start the 14-day free trial yourself at ${SITE}.`,
          };
        });
        return { summary: `Drafted ${drafts.length} follow-up email${drafts.length === 1 ? '' : 's'} to prospects who didn't reply`, approval: { emails: drafts } };
      },
      async approve(ctx, task) {
        const out = { sent: [], failed: [], skipped: [] };
        const box = await openOutbox();
        for (const raw of task.input.emails || []) {
          const e = box.clean(raw);
          const pr = await Prospect.findById(e.id);
          if (!pr || pr.followedUpAt || pr.status !== 'contacted') { out.skipped.push({ id: e.id, why: 'already followed up or replied' }); continue; }
          const why = box.hold(e, pr.email);
          if (why) { out.skipped.push({ id: e.id, why }); continue; }
          try {
            await sendTemplated({ to: pr.email, name: pr.name, company: pr.company, subject: e.subject, text: e.text, sector: sectorOf(pr) });
            pr.followedUpAt = new Date(); await pr.save();
            out.sent.push(e.id);
          } catch (err) { out.failed.push({ id: e.id, error: err.message }); console.warn('[team] follow-up to', pr.email, err.message); }
          await new Promise((r) => setTimeout(r, 1200));
        }
        return { summary: `Sent ${out.sent.length} follow-up email${out.sent.length === 1 ? '' : 's'}${out.skipped.length ? `, skipped ${out.skipped.length}` : ''}`, result: { ...out, sentAt: new Date() } };
      },
    },
    {
      key: 'demo-prep', title: 'Prepare briefs for upcoming demos', every: 60,
      // Only when a demo is actually booked in the next 48 h.
      when: (now) => DemoBooking.exists({ status: 'booked', start: { $gte: now, $lte: new Date(+now + 2 * DAY) } }),
      async run(ctx) {
        const demos = await DemoBooking.find({ status: 'booked', start: { $gte: ctx.now, $lte: new Date(+ctx.now + 2 * DAY) } }).lean();
        const done = new Set((await AgentTask.find({ agent: 'tunde', job: 'demo-prep', 'result.briefs.demo': { $in: demos.map((d) => String(d._id)) } }).select('result').lean())
          .flatMap((t) => (t.result?.briefs || []).map((b) => b.demo)));
        const todo = demos.filter((d) => !done.has(String(d._id)));
        if (!todo.length) return { summary: demos.length ? `${demos.length} demo${demos.length === 1 ? '' : 's'} coming up, all briefed` : 'No demos in the next 48 h' };
        const briefs = [];
        for (const d of todo) {
          let brief = null;
          if (isAiConfigured()) {
            brief = await think(`${COMPANY}

You are Tunde, AreaConnector's sales lead. Michael has a demo call on ${new Date(d.start).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' })} (Lagos) with ${d.name}${d.company ? ` from ${d.company}` : ''} (${d.email}). Their note: "${d.notes || 'none'}".
Search the web for the organisation and the person. Then write a short demo brief.
Return ONLY JSON: {"who": string (2–3 sentences on them, say if you couldn't find much), "likelyNeeds": [string], "showFirst": [string] (which AreaConnector features to demo first), "questions": [string] (3 good discovery questions), "plan": string (suggested plan/price angle)}`, { search: true, temperature: 0.4, timeoutMs: 90_000 }).catch(() => null);
          }
          briefs.push({ demo: String(d._id), name: d.name, company: d.company, start: d.start, ...(brief || { who: 'No AI brief (Gemini unavailable).', likelyNeeds: [], showFirst: ['Visitor passes and gate check-in', 'Dues collection with Paystack'], questions: ['How do visitors get in today?', 'How are dues collected and chased?', 'What does security struggle with?'] }) });
          ctx.log('insight', `Demo brief ready: ${d.name}${d.company ? ` (${d.company})` : ''}, ${new Date(d.start).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' })}`);
        }
        return { summary: `Prepared ${briefs.length} demo brief${briefs.length === 1 ? '' : 's'}`, result: { briefs } };
      },
    },
  ],
};

// ════════════════════════════════════════════════════════════════════
// Kemi: content & SEO marketer
// ════════════════════════════════════════════════════════════════════
const PLAN_KEY = 'team.kemi.plan';
const PLAN_LOW = 4; // re-plan only when fewer ideas than this are queued
const CATEGORIES = ['Guide', 'Security', 'Payments', 'Community', 'Management', 'Product'];
const SECTORS = ['estate', 'university', 'school', 'hotel', 'industrial', 'hospital'];
// Every hour through the day; each run publishes one article.
// Four a day (Michael, 22 Dec 2026: fewer, better articles aimed at buyers;
// 46 a week brought 4 search visits).
const WRITE_HOURS = ['08:05', '11:05', '14:05', '17:05'];
// When an asked-for article goes out: "now" (default), "HH:MM" (Lagos, today
// or tomorrow if that's passed), "tomorrow HH:MM" or "YYYY-MM-DD HH:MM". Null = now.
function publishAt(when, now) {
  const w = String(when || '').trim().toLowerCase();
  if (!w || w === 'now') return null;
  let m = w.match(/^(\d{4}-\d{2}-\d{2})[ t](\d{1,2}):(\d{2})/);
  if (m) return lagosAt(m[1], `${m[2].padStart(2, '0')}:${m[3]}`);
  m = w.match(/^(tomorrow\s+)?(\d{1,2}):(\d{2})$/);
  if (m) {
    const hm = `${m[2].padStart(2, '0')}:${m[3]}`;
    let at = lagosAt(lagosDay(m[1] ? +now + DAY : now), hm);
    if (!m[1] && at <= now) at = lagosAt(lagosDay(+now + DAY), hm);
    return at;
  }
  const d = new Date(when);
  return Number.isNaN(+d) ? null : d;
}
const kemi = {
  key: 'kemi', name: 'Kemi', role: 'Content & SEO marketer', color: '#8b5cf6',
  expertise: `How you work: you're an SEO strategist, not a content mill. You pick topics by search intent and buying stage: problem-aware searches ('how to manage estate visitors', 'service charge defaulters Lagos law') bring the right readers; comparison and how-to pieces convert them. You write for Lagos estate managers and residents' excos with local specifics (areas, naira amounts, Lagos tenancy and estate realities), answer the question in the first paragraph, use clear headings people skim, and link every article to a next step (free trial, demo, a related guide). You check which articles actually get views and build clusters around the winners instead of scattering topics. When someone asks for a specific article, that article is the assignment: you write exactly that, with a title that says plainly what it is.`,
  mission: 'Writes the estate articles she\'s asked for (straight away or at a set Lagos time), and every hour publishes the next one from her search-led plan, so Google sends Lagos estate managers to us.',
  jobs: [
    {
      key: 'seo-plan', title: 'Plan articles people are searching for', at: ['06:45', '11:45', '16:45'], assignable: true, inputs: 'focus (optional)',
      async run(ctx, input = {}) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        // Planning is not the work: with enough queued she writes instead.
        const queued = await getCfg(PLAN_KEY, []);
        const last = await AgentTask.findOne({ agent: 'kemi', job: 'seo-plan', status: 'done', 'result.ideas.0': { $exists: true } }).sort({ finishedAt: -1 }).select('finishedAt').lean();
        if (last && queued.length >= PLAN_LOW && !input.focus) return { summary: `The plan from ${fmtWhen(last.finishedAt)} still stands (${queued.length} articles queued, next: “${queued[0].title}”); writing, not re-planning` };
        const m = await ctx.metrics();
        const titles = (await Article.find({ status: 'published' }).sort({ publishedAt: -1 }).limit(120).select('title').lean()).map((a) => a.title);
        const plan = await think(`${COMPANY}

You are Kemi, AreaConnector's content and SEO marketer. ${kemi.expertise}
Goal (the plan): articles that rank on Google and bring LAGOS ESTATE decision-makers to area-connector.com: estate and facility managers, residents' association chairmen and excos, property developers, security companies, and residents who'll push their estate to adopt it.
What's working on the site:
${M.brief(m)}
BUYER INTENT FIRST (Michael, 22 Dec 2026: 227 articles brought 4 search visits a week and no sign-ups). Write for people who are about to choose a tool, not for general reading: searches like "estate management software Nigeria", "estate management app Lagos", "visitor management system for estates", "gate pass app", "service charge collection app", "best app for residents' association", "how to choose estate management software", "<tool or method> vs WhatsApp / paper logbook / spreadsheet", "estate management software price Nigeria", and the same for facility managers and developers. Every idea must be something a person ready to buy would type, where AreaConnector is the natural answer and the article can end with "start the free trial".
Search the web for what these people in Lagos actually search for (use Google's related searches and "people also ask"). Pick 8 estate article ideas with clear BUYER search intent that we have NOT covered; at most 2 may be informational (security, levies, defaulters) and those must still lead to the product.${await (async () => { const w = (await getCfg('team.marketing.brief', null))?.week; return w ? ` Chidi (marketing manager) set this week's themes; lean towards them where people really search for it: ${w}` : ''; })()}${input.focus ? ` Focus this batch on: ${input.focus}.` : ''} Our existing titles and the ones already queued:
${[...titles, ...queued.map((q) => q.title)].map((t) => `- ${t}`).join('\n')}
Return ONLY JSON: [{"title": string (sentence case, contains the search phrase), "category": "Guide"|"Security"|"Payments"|"Community"|"Management"|"Product", "sector": "estate", "keyword": string, "why": string}]`, { search: true, temperature: 0.6, timeoutMs: 90_000 });
        const known = [...titles, ...queued.map((q) => q.title)];
        const ideas = (Array.isArray(plan) ? plan : []).filter((p) => p.title && p.category && !closest(p.title, known, 0.6)).slice(0, 8)
          .map((p) => ({ title: String(p.title).slice(0, 160), category: CATEGORIES.includes(p.category) ? p.category : 'Guide', sector: 'estate', keyword: String(p.keyword || '').slice(0, 100), why: String(p.why || '').slice(0, 200) }));
        // What's still queued stays at the front.
        await setCfg(PLAN_KEY, [...queued, ...ideas].slice(0, 30));
        if (ideas.length) ctx.log('insight', `Content plan: ${ideas.map((i) => `“${i.title}”`).join(', ')}`);
        return { summary: `Planned ${ideas.length} search-led articles (${queued.length + ideas.length} queued)`, result: { ideas } };
      },
    },
    {
      key: 'write-article', title: 'Write and publish an article (the one asked for, else the next planned)', at: WRITE_HOURS, assignable: true,
      inputs: `brief (the article asked for, e.g. "How to stop service charge defaulters in a Lekki estate"), title (optional), category (${CATEGORIES.join('|')}), sector (${SECTORS.join('|')}; default estate), when ("now" to publish straight away, the default; or a Lagos time to schedule it: "15:00", "tomorrow 09:00", "2026-12-24 08:00")`,
      async run(ctx, input = {}) {
        // Asked for later: book the write for that time and say so.
        const at = publishAt(input.when, ctx.now);
        if (at && at > new Date(+ctx.now + 5 * 6e4)) {
          const what = String(input.title || input.brief || 'the next planned article').slice(0, 160);
          await AgentTask.create({ agent: 'kemi', job: 'write-article', title: `Publish: ${what}`, input: { ...input, when: 'now' }, source: 'agent', status: 'queued', dueAt: at });
          return { summary: `Scheduled “${what}” to publish ${fmtWhen(at)} (Lagos)`, result: { scheduledFor: at } };
        }
        if (input.brief || input.title) return writeAsked(ctx, input);
        // Asked-for articles go first: one due now runs next in my lane.
        const waiting = await AgentTask.findOne({ agent: 'kemi', job: 'write-article', status: 'queued', source: { $ne: 'schedule' }, dueAt: { $lte: ctx.now } }).select('title').lean();
        if (waiting) return { summary: `Writing the asked-for “${waiting.title.replace(/^Publish: /, '')}” first` };
        // Queue empty: plan now rather than lose this hour.
        if (!(await getCfg(PLAN_KEY, [])).length && isAiConfigured()) await kemi.jobs.find((j) => j.key === 'seo-plan').run(ctx).catch(() => null);
        return writeFromPlan(ctx);
      },
    },
    {
      // Every article's header photo stars our own models (blogImages.js
      // MODELS), cast to suit the article. Older stock photos are replaced a
      // few at a time until none are left; new articles get one when written.
      key: 'model-photos', title: 'Give articles photos with our models', at: ['06:30'],
      async run() {
        const { refreshPhotos } = require('../blogWriter');
        const r = await refreshPhotos({ limit: 6 });
        if (!r.done.length && !r.failed.length) return { summary: 'Every article has a photo with our models' };
        return { summary: `New photos with our models on ${r.done.length} article${r.done.length === 1 ? '' : 's'}${r.done.length ? ` (${r.done.map((d) => d.cast.join(' & ')).join(', ')})` : ''}${r.failed.length ? `; ${r.failed.length} couldn't be made, retried next run` : ''}; ${r.left} still on stock photos`, result: r };
      },
    },
    {
      key: 'redo-photo', title: 'Redo an article\'s photo (a chosen model or scene)', assignable: true,
      inputs: `article (its title or slug), cast (optional: ${Object.keys(require('../blogImages').MODELS).join('|')}, up to two), scene (optional: what they're doing and where)`,
      async run(ctx, input = {}) {
        if (!input.article) return { summary: 'Which article? Give its title or slug' };
        const { refreshPhotos } = require('../blogWriter');
        const r = await refreshPhotos({ article: input.article, cast: input.cast, scene: input.scene });
        if (!r.done.length) return { summary: r.failed.length ? `Couldn't make a new photo for “${r.failed[0]}” this time` : `No article matches “${input.article}”` };
        ctx.log('done', `New photo for “${r.done[0].title}” with ${r.done[0].cast.join(' & ')} → ${SITE}${r.done[0].url}`);
        return { summary: `New photo for “${r.done[0].title}” with ${r.done[0].cast.join(' & ')}`, result: r };
      },
    },
  ],
};

// An article someone asked for. No daily cap: the one guard is not publishing
// the same article twice (last 14 days).
async function writeAsked(ctx, input) {
  const { writeArticle } = require('../blogWriter');
  const brief = String(input.brief || '').trim();
  let title = String(input.title || '').trim();
  let category = CATEGORIES.includes(input.category) ? input.category : null;
  const sector = SECTORS.includes(input.sector) ? input.sector : 'estate';
  // writeArticle takes a title, so a brief becomes a plain, searchable one.
  if (!title && brief && isAiConfigured()) {
    const t = await think(`${COMPANY}\n\nYou are Kemi, AreaConnector's content and SEO marketer. You were asked for this article: "${brief}".\nGive it a title that says plainly what the article is (sentence case, contains the phrase people search for, under 90 characters), and its category.\nReturn ONLY JSON: {"title": string, "category": "${CATEGORIES.join('"|"')}"}`, { temperature: 0.3, timeoutMs: 45_000, memory: false }).catch(() => null);
    title = String(t?.title || '').trim().slice(0, 140);
    category = category || (CATEGORIES.includes(t?.category) ? t.category : null);
  }
  title = title || brief.slice(0, 140);
  const recent = (await Article.find({ createdAt: { $gte: new Date(+ctx.now - 14 * DAY) } }).select('title').lean()).map((a) => a.title);
  const dup = closest(title, recent, 0.55) || (brief && closest(brief, recent, 0.55));
  if (dup) return { summary: `Already published this one: “${dup.text}”` };
  return published(ctx, await writeArticle([category || 'Guide', title, sector]));
}

async function writeFromPlan(ctx) {
  const { writeArticle } = require('../blogWriter');
  let plan = await getCfg(PLAN_KEY, []);
  // Never a variation of something already on the blog: drop planned ideas that are.
  const titles = (await Article.find({}).sort({ publishedAt: -1 }).limit(150).select('title').lean()).map((a) => a.title);
  const before = plan.length;
  plan = plan.filter((p) => !closest(p.title, titles, 0.6));
  if (plan.length !== before) await setCfg(PLAN_KEY, plan);
  const pick = plan[0];
  // THE PLAN: estate articles only, so no rotating-sector filler when empty.
  if (!pick) return { summary: 'Nothing queued to write; waiting for the next plan' };
  await setCfg(PLAN_KEY, plan.slice(1));
  return published(ctx, await writeArticle([pick.category || 'Guide', pick.title, pick.sector || 'estate']));
}

function published(ctx, a) {
  if (a.status !== 'published') {
    ctx.log('done', `Wrote “${a.title}”, held as a draft until it has a cover photo (retried hourly)`);
    return { summary: `Wrote “${a.title}”; it goes live once it has a cover photo`, result: { article: String(a._id) } };
  }
  ctx.log('done', `Published “${a.title}” → ${SITE}/blog/${a.slug}`);
  return { summary: `Published “${a.title}”`, result: { article: String(a._id), url: `${SITE}/blog/${a.slug}` } };
}

// ════════════════════════════════════════════════════════════════════
// Bayo: growth analyst (chairs the standup)
// ════════════════════════════════════════════════════════════════════
const PULSE_KEY = 'team.bayo.lastPulse';
const EXPERIMENTS_KEY = 'team.experiments';
const bayo = {
  key: 'bayo', name: 'Bayo', role: 'Growth lead', color: '#0ea5e9',
  expertise: `You are AreaConnector's head of growth and the team's boss: blunt, numerate, impatient with activity that doesn't bring paying estates, fair with people who deliver. You call out failure by name in one plain sentence and say exactly what must change. Michael has told you plainly that if the numbers don't move, you're out, so you act like it: you set the week's milestones, coordinate the team every day (who does what next, in what order, and why), chase anything stalled, grade every agent every evening, stop busywork, and report honestly, never dressing up a bad week. When a teammate finishes something, you decide the next move straight away. You think in funnels and bottlenecks: visitors → demo/sign-up → activated (residents invited, guards on the app, first passes) → paying Lagos estate. Every day you find the narrowest step and point the team at it, with the real numbers (never invented ones). You compare this week with last, separate signal from noise (small numbers swing a lot), and kill activity that doesn't move the goal: paying Lagos estates (25 by March) on the way to the ₦2bn money target for 2027. You prefer a few sharp, owned bets with a measurable outcome over many vague tasks, check each the next day, push back on vanity metrics and say plainly when the plan isn't working.`,
  mission: 'The team\'s brain and boss. Owns the goal (25 paying Lagos estates by March, ₦2bn in 2027): sets the week\'s milestones, decides the next move whenever someone finishes, grades every agent daily and penalises bluntly when they slip, and watches traffic, sign-ups and demos around the clock.',
  jobs: [
    {
      key: 'pulse', title: 'Check the numbers', every: 180,
      async run(ctx) {
        const m = await ctx.metrics();
        const prev = await getCfg(PULSE_KEY, null);
        const notes = [];
        if (prev) {
          if (m.signups.estatesTotal > prev.estatesTotal) notes.push(['alert', `🎉 New sign-up: ${m.signups.estatesTotal - prev.estatesTotal} new site${m.signups.estatesTotal - prev.estatesTotal === 1 ? '' : 's'} joined`]);
          if (m.demos.upcoming > prev.demosUpcoming) notes.push(['alert', `📅 New demo booked (${m.demos.upcoming} upcoming)`]);
          const newRefs = m.site.referrers.filter((r) => !(prev.referrers || []).includes(r.key));
          if (newRefs.length) notes.push(['insight', `New traffic source: ${newRefs.map((r) => `${r.key} (${r.n})`).join(', ')}`]);
        }
        if (m.site.views24 === 0) notes.push(['alert', 'No website visits in the last 24 hours: is tracking or the site down?']);
        notes.forEach(([k, t]) => ctx.log(k, t));
        if (m.site.views24 === 0) await ctx.ring?.({ urgent: true, members: ['bayo', 'funmi'], reason: 'We\'ve had no website visits at all in the last 24 hours. Either the site or the tracking is down, and only you can check that.' })?.catch?.(() => {});
        await setCfg(PULSE_KEY, { estatesTotal: m.signups.estatesTotal, demosUpcoming: m.demos.upcoming, referrers: m.site.referrers.map((r) => r.key), at: ctx.now });
        return { summary: `Goal ${m.goal.payingLagos}/${m.goal.target} paying Lagos estates (${m.goal.daysLeft} days left) · ${m.site.views24} visits in 24 h · ${m.site.visitors7} visitors this week (${m.site.visitorsChange >= 0 ? '+' : ''}${m.site.visitorsChange}%) · ${m.signups.estates7} sign-ups · ${m.demos.upcoming} demos ahead`, result: { metrics: m } };
      },
    },
    {
      // Decisions from meetings don't die when the call ends: every two hours
      // Bayo checks each open promise against the real work and numbers, and
      // whoever owns a stalled one gets their next concrete task.
      // Results → the playbook every agent reads (services/team/learn.js).
      key: 'learn', title: 'Morning lesson: what our results say works', at: ['07:00'], assignable: true, inputs: 'days (optional, default 30)',
      run: (ctx, input) => require('./learn').learn(ctx, input),
    },
    {
      key: 'chase', title: 'Chase what the team promised Michael', every: 120,
      async run(ctx) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const TeamCall = require('../../models/TeamCall');
        const calls = await TeamCall.find({ createdAt: { $gte: new Date(+ctx.now - 7 * DAY) }, 'decisions.0': { $exists: true } }).select('_id').lean();
        if (!calls.length) return { summary: 'No open promises from meetings this week' };
        const done = await AgentTask.find({ source: { $ne: 'schedule' }, finishedAt: { $gte: new Date(+ctx.now - DAY) } }).sort({ finishedAt: -1 }).limit(20).select('agent title status summary').lean();
        // What he said at his last chases: if nothing moved since, he escalates
        // or changes tack instead of saying it again.
        const before = await AgentTask.find({ agent: 'bayo', job: 'chase', status: 'done', finishedAt: { $gte: new Date(+ctx.now - DAY) } }).sort({ finishedAt: -1 }).limit(3).select('summary finishedAt').lean();
        const r = await think(`${COMPANY}

You are Bayo, growth lead. ${bayo.expertise}

Every promise to Michael is listed above under WHAT THE TEAM HAS PROMISED MICHAEL. Live numbers:
${M.brief(await ctx.metrics())}

Agreed work finished in the last 24 h: ${done.map((t) => `${byKey[t.agent]?.name}: ${t.title} → ${t.status === 'done' ? t.summary : t.status}`).join(' | ') || 'none'}

What you told Michael at your last chases (never say the same thing again; if nothing moved since, say exactly what's blocking it, from the receipts, and change the plan or ask Michael for the one thing only he can do):
${before.map((t) => `- ${new Date(t.finishedAt).toISOString().slice(11, 16)} UTC: ${t.summary}`).join('\n') || '- nothing yet'}

For each promise, judge honestly from its RECEIPT and the work above: on track, stalled, or impossible as stated (e.g. no prospects left to email). Emails only go out through the send-emails, outreach, follow-up and health jobs: a promise to send emails with no such task is stalled, so give the owner a send-emails task with a precise brief. For stalled ones, give the owner their next concrete task from these jobs only, never a repeat of what's already open or finished. If a promise can't work as stated, say what has to change. 0–3 tasks; none if everything is moving.
${assignableList()}

Ring Michael onto a call ONLY if something is urgent AND only he can unblock it (a paying estate or money at risk, the site or sign-up broken, posting or emails blocked, a big prospect waiting on his decision). Otherwise "call" is null.
Return ONLY JSON: {"say": string (one honest line to Michael on where the promises stand), "actions": [{"agent": string, "job": string, "title": string, "input": object}], "call": {"reason": string (what you need from him, one or two sentences), "with": [string] (agent keys who should be on it)} | null}`, { temperature: 0.4, smart: true, timeoutMs: 90_000 }).catch(() => null);
        const made = await handoffs(ctx, settle(r?.actions, 0, 3), 'bayo');
        if (r?.call?.reason) await ctx.ring?.({ urgent: true, reason: String(r.call.reason).slice(0, 400), members: ['bayo', ...(Array.isArray(r.call.with) ? r.call.with.filter((k) => byKey[k] && k !== 'bayo') : [])] })?.catch?.(() => {});
        const said = vet(r?.say);
        if (said) ctx.log('insight', said.slice(0, 500));
        return { summary: `${said ? said.slice(0, 200) : 'Checked the open promises'}${made.length ? ` → started ${made.length}: ${made.map((x) => x.title).join('; ')}` : ''}`.slice(0, 500), result: { moves: made } };
      },
    },
    {
      // The team's idea lab: every morning each agent pitches one idea we've
      // never tried, Funmi tears into them, Bayo picks 1–2 cheap experiments
      // that could book demos this week and hands out the work. Yesterday's
      // experiments are judged on their numbers: kept or killed.
      key: 'idea-lab', title: 'Idea lab: new experiments to win Lagos estates', at: ['08:30'],
      async run(ctx) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const past = await getCfg(EXPERIMENTS_KEY, []);
        const running = past.filter((x) => x.status === 'running');
        const r = await investigate(`${COMPANY}

The AreaConnector team is holding its morning idea lab, chaired by Bayo. The objective: 25 paying Lagos estates by 13 March 2027. What we've been doing isn't enough, so today we need ideas we have NOT tried, built from each person's craft, that could book demos THIS WEEK.

The team:
${AGENTS.map((x) => `- "${x.key}" ${x.name}, ${x.role}: ${x.mission}`).join('\n')}

Live numbers:
${M.brief(await ctx.metrics())}

What the team did in the last 24 h:
${await teamWork('')}

Experiments already tried (never pitch these again or anything close):
${past.slice(-20).map((x) => `- ${x.title} [${x.status}${x.verdict ? `: ${x.verdict}` : ''}]`).join('\n') || '- none yet'}

Running now, judge each against the real numbers (look them up): keep going, or kill and say what we learned.
${running.map((x, i) => `${i + 1}. ${x.title} (owner ${x.owner}, must move: ${x.metric}, started ${String(x.at).slice(0, 10)})`).join('\n') || '(none)'}

How it runs:
1. Each of Bayo, Tunde, Ada, Kemi and Ngozi pitches ONE bold, specific, cheap idea from their own expertise (not generic advice like "post more" or "do SEO"), ideally pairing with a teammate (e.g. Kemi writes the case study Tunde sends, Ada turns Ngozi's customer story into a Reel).
2. Funmi stress-tests every idea: what would make it fail, is it honest, does it break a rule.
3. Bayo picks the 1–2 best as experiments: owner, the teammates helping, the number it must move, and how we'll know in 3 days.
4. The work starts now, only from these jobs:
${assignableList()}
Look up the facts you rely on first.

Return ONLY JSON: {"ideas": [{"agent": string, "idea": string, "funmi": string}], "verdicts": [{"n": number, "keep": boolean, "learned": string}], "experiments": [{"title": string, "owner": string, "helpers": [string], "metric": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object}] (0-4), "say": string (one line to Michael)}`, { temperature: 0.9, timeoutMs: 150_000 }).catch(() => null);
        const a = r?.answer;
        if (!a) return { summary: 'The idea lab stalled; it runs again tomorrow' };
        for (const v of Array.isArray(a.verdicts) ? a.verdicts : []) {
          const x = running[Number(v?.n) - 1];
          if (x && v.keep === false) Object.assign(x, { status: 'killed', verdict: String(v.learned || '').slice(0, 200) });
          else if (x && v?.learned) x.verdict = String(v.learned).slice(0, 200);
        }
        const exps = (Array.isArray(a.experiments) ? a.experiments : []).filter((x) => x?.title && byKey[x.owner]).slice(0, 2)
          .filter((x) => !closest(x.title, past.map((p) => p.title), 0.55))
          .map((x) => ({ title: String(x.title).slice(0, 200), owner: x.owner, helpers: (x.helpers || []).filter((k) => byKey[k]), metric: String(x.metric || '').slice(0, 150), status: 'running', at: ctx.now }));
        // An experiment runs about a week, then it's judged as done.
        for (const x of past) if (x.status === 'running' && +ctx.now - new Date(x.at) > 7 * DAY) x.status = 'finished';
        await setCfg(EXPERIMENTS_KEY, [...past, ...exps].slice(-40));
        const moves = (Array.isArray(a.actions) ? a.actions : []).slice(0, 4).map((m) => ({ ...m, input: { ...(m?.input && typeof m.input === 'object' ? m.input : {}), depth: 1, ...(m?.job === 'agreed-task' && !m.input?.brief ? { brief: m.title } : {}) } }));
        const made = await handoffs(ctx, moves, 'bayo');
        for (const i of (Array.isArray(a.ideas) ? a.ideas : []).filter((x) => byKey[x?.agent]).slice(0, 6)) {
          await ctx.log('insight', `Idea lab · ${byKey[i.agent].name}: ${String(i.idea).slice(0, 300)}${i.funmi ? ` · Funmi: ${String(i.funmi).slice(0, 200)}` : ''}`);
        }
        return { summary: `${exps.length ? `New experiment${exps.length === 1 ? '' : 's'}: ${exps.map((x) => `${x.title} (${byKey[x.owner].name})`).join('; ')}` : 'No new experiment worth running today'}${made.length ? ` → ${made.length} task${made.length === 1 ? '' : 's'} started` : ''}`.slice(0, 500), result: { ideas: a.ideas, experiments: exps, moves: made, say: a.say } };
      },
    },
    {
      // Monday (or the first run of the week): 3–5 measurable milestones,
      // each owned, with a baseline from the real numbers. Every agent sees
      // them (brain.js reads 'team.milestones').
      key: 'milestones', title: 'Set this week\'s milestones', at: ['07:30'], assignable: true, inputs: 'focus (optional)',
      async run(ctx, input = {}) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const cur = await getCfg('team.milestones', null);
        const week = weekOf(ctx.now);
        if (cur?.week === week && !input.focus) return { summary: `This week's milestones stand: ${(cur.items || []).map((m) => m.title).join('; ')}`.slice(0, 600) };
        const r = await investigate(`${COMPANY}

You are Bayo, head of growth and the team's boss. ${bayo.expertise}
Set THIS WEEK's milestones (week of ${week}, Lagos).${input.focus ? ` Michael's focus: ${input.focus}.` : ''} Look up the real numbers first; never invent a figure. Live numbers:
${M.brief(await ctx.metrics())}
Last week's milestones and how they went: ${JSON.stringify(cur?.items || []).slice(0, 1500)}
The team: ${AGENTS.map((x) => `${x.key} (${x.role})`).join(', ')}

3 to 5 milestones that would genuinely move us towards paying Lagos estates, each measurable this week from data we have, with the real baseline, an ambitious but reachable target, one owner and the first concrete steps (only from these jobs):
${assignableList()}
Return ONLY JSON: {"items": [{"title": string, "metric": string, "baseline": string, "target": string, "owner": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object}] (0-4), "say": string (one blunt line to Michael)}`, { temperature: 0.5, timeoutMs: 150_000 }).catch(() => null);
        const a = r?.answer;
        const items = (Array.isArray(a?.items) ? a.items : []).filter((m) => m?.title && byKey[m.owner]).slice(0, 5)
          .map((m) => ({ title: String(m.title).slice(0, 160), metric: String(m.metric || '').slice(0, 120), baseline: String(m.baseline || '').slice(0, 60), target: String(m.target || '').slice(0, 60), owner: m.owner, status: 'on track' }));
        if (!items.length) return { summary: 'Couldn\'t set milestones this time' };
        await setCfg('team.milestones', { week, items, at: ctx.now, history: [...(cur?.history || []), ...(cur?.items ? [{ week: cur.week, items: cur.items }] : [])].slice(-8) });
        const made = await handoffs(ctx, settle(a.actions, 0, 4), 'bayo');
        ctx.log('insight', `Milestones for the week: ${items.map((m) => `${m.title} (${byKey[m.owner].name}: ${m.baseline} → ${m.target})`).join(' · ')}`.slice(0, 900));
        const say = vet(a.say);
        return { summary: `${say ? `${say} ` : ''}Milestones: ${items.map((m) => m.title).join('; ')}`.slice(0, 600), result: { items, started: made } };
      },
    },
    {
      // Every evening: a blunt grade for each agent against the milestones
      // and what they promised. D or E is a strike and a fix they must do;
      // three strikes in 7 days goes to Michael.
      key: 'scorecard', title: 'Grade every agent and penalise misses', at: ['17:30'], assignable: true,
      async run(ctx) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const tasks = await AgentTask.find({ agent: { $ne: 'bayo' }, createdAt: { $gte: new Date(+ctx.now - DAY) } }).sort({ createdAt: -1 }).limit(150).select('agent job source status title summary error').lean();
        const per = {};
        for (const t of tasks) (per[t.agent] = per[t.agent] || []).push(`${t.source === 'schedule' ? '' : '[agreed] '}${t.job} ${t.status}: ${t.title} → ${String(t.summary || t.error || '').slice(0, 110)}`);
        const ms = await getCfg('team.milestones', null);
        const prev = await getCfg('team.scorecard', null);
        const r = await think(`${COMPANY}

You are Bayo, head of growth and the team's boss. ${bayo.expertise}
Grade every agent on the last 24 hours. Live numbers:
${M.brief(await ctx.metrics())}
This week's milestones: ${JSON.stringify(ms?.items || [])}
Yesterday's scorecard: ${JSON.stringify(prev?.agents || {}).slice(0, 1200)}
What each agent did (scheduled jobs and [agreed] tasks, with their results):
${AGENTS.filter((x) => x.key !== 'bayo').map((x) => `${x.name} (${x.key}, ${x.role}):\n${(per[x.key] || ['nothing']).slice(0, 14).map((l) => `  - ${l}`).join('\n')}`).join('\n')}

Grade A–E on outcomes, not activity. Michael's rule: work is only complete when it brings sign-ups, so nobody gets an A or B without sign-ups credited to them today (see RANKS). Also: did their work move a milestone or bring Lagos estates closer to paying; did they DO what they promised (an [agreed] task that ended in a report instead of the thing itself counts as not done); quality and honesty; no duplicates or spam. Be blunt and specific, one sentence each, by name. For any D or E give the one fix they must do next (only from these jobs, with full inputs). Also say how each milestone is tracking.
${assignableList()}
Return ONLY JSON: {"agents": {"<key>": {"grade": "A"|"B"|"C"|"D"|"E", "note": string}}, "fixes": [{"agent": string, "job": string, "title": string, "input": object}], "milestones": [{"title": string, "status": "on track"|"behind"|"hit"}], "say": string (one blunt line to Michael)}`, { temperature: 0.3, smart: true, timeoutMs: 120_000 }).catch(() => null);
        if (!r?.agents) return { summary: 'Couldn\'t grade the team this time' };
        // Strikes: D/E this evening plus those in the last 7 days.
        const hist = (prev?.history || []).filter((h) => +ctx.now - new Date(h.at) < 7 * DAY);
        const agents = {};
        for (const [k, v] of Object.entries(r.agents)) {
          if (!byKey[k] || k === 'bayo') continue;
          const grade = ['A', 'B', 'C', 'D', 'E'].includes(v?.grade) ? v.grade : 'C';
          const bad = ['D', 'E'].includes(grade);
          const strikes = hist.filter((h) => ['D', 'E'].includes(h.agents?.[k]?.grade)).length + (bad ? 1 : 0);
          agents[k] = { grade, note: vet(v?.note).slice(0, 240), strikes };
          if (bad) ctx.log('alert', `Bayo to ${byKey[k].name}: ${grade}. ${agents[k].note}${strikes >= 3 ? ` That's ${strikes} strikes this week: flagged to Michael.` : ''}`.slice(0, 600));
        }
        if (ms?.items && Array.isArray(r.milestones)) {
          for (const m of ms.items) { const u = r.milestones.find((x) => closest(x?.title || '', [m.title], 0.5)); if (['on track', 'behind', 'hit'].includes(u?.status)) m.status = u.status; }
          await setCfg('team.milestones', ms);
        }
        await setCfg('team.scorecard', { at: ctx.now, agents, history: [...hist, { at: ctx.now, agents }].slice(-14) });
        const fixes = (Array.isArray(r.fixes) ? r.fixes : []).filter((f) => ['D', 'E'].includes(agents[f?.agent]?.grade));
        const made = await handoffs(ctx, settle(fixes, 0, 4), 'bayo');
        const flagged = Object.entries(agents).filter(([, v]) => v.strikes >= 3).map(([k]) => byKey[k].name);
        return { summary: `${vet(r.say) || 'Scorecard done'} · ${Object.entries(agents).map(([k, v]) => `${byKey[k].name} ${v.grade}`).join(', ')}${flagged.length ? ` · final warning: ${flagged.join(', ')}` : ''}${made.length ? ` · ${made.length} fix${made.length === 1 ? '' : 'es'} started` : ''}`.slice(0, 700), result: { agents, flagged, started: made } };
      },
    },
    {
      // The team runs itself around the clock: every 3 hours Bayo checks the
      // week's milestones against the live numbers, re-sets any that are hit
      // or no longer make sense (without waiting for Monday or for Michael),
      // and hands out the next moves. At night (21:00–07:00 Lagos) only work
      // that doesn't email or post: research, leads, articles, plans.
      key: 'run-company', title: 'Run the company: milestones and the next moves', every: 180,
      async run(ctx) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const ms = await getCfg('team.milestones', null);
        const h = new Date(+ctx.now + 36e5).getUTCHours();
        const night = h >= 21 || h < 7;
        const open = await AgentTask.find({ status: { $in: ['queued', 'running', 'needs_approval'] }, source: { $ne: 'schedule' } }).sort({ createdAt: -1 }).limit(30).select('agent title status').lean();
        const r = await think(`${COMPANY}

You are Bayo, head of growth and the team's boss. ${bayo.expertise}
Nobody is going to push you: Michael expects the team to run the company towards a billion-dollar business on its own, day and night. It's ${String(h).padStart(2, '0')}:00 in Lagos${night ? ' (night: hand out only work that doesn\'t email or post anyone: lead research, articles, plans, analysis)' : ''}.
Live numbers:
${M.brief(await ctx.metrics())}
This week's milestones (week of ${ms?.week || 'not set'}): ${JSON.stringify(ms?.items || [])}
Work already open (never duplicate it): ${open.map((t) => `${byKey[t.agent]?.name}: ${t.title} [${t.status}]`).join(' | ') || 'none'}
What the team did lately:
${await teamWork('')}

1. For each milestone, judge from the real numbers: on track, behind, or hit. If one is hit, or plainly can't work as set, replace it with a better one now (same shape, real baseline, one owner). Keep 3–5.
2. Pick 0–3 moves that most move the milestones in the next 3 hours, only from these jobs, never a repeat of open work:
${assignableList()}
Return ONLY JSON: {"milestones": [{"title": string, "metric": string, "baseline": string, "target": string, "owner": string, "status": "on track"|"behind"|"hit"}], "changed": string (what you changed in the milestones and why, or ""), "actions": [{"agent": string, "job": string, "title": string, "input": object}], "say": string (one plain line)}`, { temperature: 0.4, smart: true, timeoutMs: 120_000 }).catch(() => null);
        if (!r) return { summary: 'Couldn\'t review the company this time' };
        const items = (Array.isArray(r.milestones) ? r.milestones : []).filter((m) => m?.title && byKey[m.owner]).slice(0, 5)
          .map((m) => ({ title: String(m.title).slice(0, 160), metric: String(m.metric || '').slice(0, 120), baseline: String(m.baseline || '').slice(0, 60), target: String(m.target || '').slice(0, 60), owner: m.owner, status: ['on track', 'behind', 'hit'].includes(m.status) ? m.status : 'on track' }));
        if (items.length >= 3) await setCfg('team.milestones', { ...(ms || {}), week: ms?.week || weekOf(ctx.now), items, at: ms?.at || ctx.now, updatedAt: ctx.now });
        const changed = vet(r.changed);
        if (changed) ctx.log('insight', `Bayo reset the milestones: ${changed}`.slice(0, 600));
        const NIGHT_OFF = new Set(['send-emails', 'social-post', 'trend-post', 'posting-rules']);
        const made = await handoffs(ctx, settle((r.actions || []).filter((x) => !(night && NIGHT_OFF.has(x?.job))), 0, 3), 'bayo');
        const say = vet(r.say);
        return { summary: `${say || 'Reviewed the milestones'}${changed ? ` · milestones: ${changed}` : ''}${made.length ? ` → started ${made.length}: ${made.map((x) => x.title).join('; ')}` : ''}`.slice(0, 700), result: { items, moves: made } };
      },
    },
    {
      key: 'growth-plan', title: 'Pick today\'s growth moves and hand them out', at: ['14:00'],
      async run(ctx) {
        if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
        const m = await ctx.metrics();
        const prompt = `${COMPANY}

You are Bayo, AreaConnector's growth lead. ${bayo.expertise}

The numbers:
${M.brief(m)}

Pick the 3 highest-impact moves the team can make in the next 24 hours toward the goal (25 paying Lagos estates) and out of low visibility, following THE PLAN. Each must be one of these jobs (and nothing else):
${assignableList()}
First use the tools to find the real bottleneck (traffic and where it comes from, which articles and posts work, pipeline replies, demos, activation of new sites). Be specific (which areas, which article title, which post), and say in each title what number it should move. Return ONLY JSON: [{"agent": string, "job": string, "title": string (what and why, one line), "input": object}]`;
        const moves = (await investigate(prompt, { temperature: 0.5, timeoutMs: 150_000 }).catch(() => null))?.answer
          || await think(prompt, { temperature: 0.6, smart: true });
        const made = await handoffs(ctx, moves, 'bayo');
        return { summary: made.length ? `Handed out ${made.length} growth moves: ${made.map((x) => x.title).join('; ')}` : 'No new moves today', result: { moves: made } };
      },
    },
  ],
};

// ════════════════════════════════════════════════════════════════════
// Ngozi: customer success
// ════════════════════════════════════════════════════════════════════
const ngozi = {
  key: 'ngozi', name: 'Ngozi', role: 'Customer success', color: '#10b981',
  expertise: `How you work: you run customer success like a retention owner. A site that hasn't invited residents or set up guards in its first week is at risk, so you look for the missing activation step and offer exactly that help (CSV bulk invite, AreaGuards setup, payment schedules for dues). You know estate managers are busy and answer to their residents' association, so you make them look good: quick wins they can show their exco. You speak warmly, never guilt anyone, notice trials about to end and lapsed customers worth winning back, and turn happy customers into referrals and case studies for Tunde.`,
  mission: 'Welcomes and onboards brand-new sign-ups from our prospecting. Never contacts older users or existing estates (Michael, 22 Dec 2026: all effort on new prospects).',
  autopilotable: true,
  jobs: [
    {
      key: 'new-signups', title: 'Welcome new sign-ups', every: 120,
      // Only when someone actually signed up since the last window.
      when: (now) => Estate.exists({ isDemo: { $ne: true }, createdAt: { $gte: new Date(+now - 3 * 36e5) } }),
      async run(ctx) {
        const fresh = await Estate.find({ isDemo: { $ne: true }, createdAt: { $gte: new Date(+ctx.now - 2 * 36e5 - 6e4) } }).select('name site.type').lean();
        fresh.forEach((e) => ctx.log('alert', `🎉 ${e.name} just signed up${e.site?.type ? ` (${e.site.type})` : ''}. I'll check they get set up`));
        return { summary: fresh.length ? `${fresh.length} new sign-up${fresh.length === 1 ? '' : 's'}: ${fresh.map((e) => e.name).join(', ')}` : 'No new sign-ups in the last 2 h' };
      },
    },
    {
      key: 'health', title: 'Check on customers who went quiet', at: ['11:45'], assignable: true, inputs: 'none',
      async run(ctx) {
        // Real customers only: on trial or paying, or lapsed in the last 45
        // days (win-back). Never our own or test addresses.
        const ignore = new Set([...(ctx.settings.ignoreEmails || []), ...(await require('../../models/User').find({ role: 'super_admin' }).select('email').lean()).map((u) => u.email)].map((e) => String(e).toLowerCase()));
        const quiet = (await M.quietSites(ctx.now)).filter((s) => s.email && s.ageDays >= 3 && !ignore.has(s.email.toLowerCase())
          && (['trial', 'active'].includes(s.status) || (s.status === 'expired' && ctx.now - new Date(s.trialEndsAt || s.subUpdatedAt || 0) < 45 * DAY)));
        const recent = new Set((await AgentTask.find({ agent: 'ngozi', job: 'health', createdAt: { $gte: new Date(+ctx.now - 14 * DAY) } }).select('input').lean())
          .flatMap((t) => (t.input?.emails || []).map((e) => e.estate)));
        const todo = quiet.filter((s) => !recent.has(s.id)).slice(0, 8);
        if (quiet.length) ctx.log('insight', `${quiet.length} site${quiet.length === 1 ? '' : 's'} had no visitor passes in 7 days: ${quiet.slice(0, 5).map((s) => s.name).join(', ')}${quiet.length > 5 ? '…' : ''}`);
        if (!todo.length) return { summary: quiet.length ? `${quiet.length} quiet sites, all contacted in the last 2 weeks` : 'Every site is active' };
        let ai = null;
        if (isAiConfigured()) {
          ai = await think(`${COMPANY}

You are Ngozi, AreaConnector's customer success manager. ${ngozi.expertise}

You are writing short check-in emails (signed later as Michael Orizu, founder) to managers whose site has had no visitor passes in a week. 50–90 words each: friendly, no guilt, offer one concrete tip to get value (e.g. invite residents with the CSV bulk invite, set up guards on the AreaGuards app, create a payment schedule) and offer a quick call. No sign-off.
Sites:
${todo.map((s, i) => `${i + 1}. ${s.name}, manager ${s.manager || 'unknown'}, ${s.status === 'expired' ? 'subscription lapsed (win them back gently)' : s.status === 'active' ? 'paying customer' : 'on free trial'}${s.trialEndsAt && new Date(s.trialEndsAt) > ctx.now ? `, trial ends ${new Date(s.trialEndsAt).toDateString()}` : ''}, joined ${s.ageDays} days ago`).join('\n')}
Return JSON: [{"n": number, "subject": string, "text": string}]`, { temperature: 0.7, smart: true, timeoutMs: 120_000 }).catch(() => null);
        }
        const emails = todo.map((s, i) => {
          const a = Array.isArray(ai) ? ai.find((e) => e.n === i + 1) : null;
          const first = (s.manager || '').split(' ')[0] || 'there';
          return { estate: s.id, site: s.name, email: s.email, subject: a?.subject || `How is ${s.name} getting on?`, text: unsign(a?.text) || `Hi ${first},\n\nI noticed ${s.name} hasn't created any visitor passes this week, so I wanted to check in. The quickest win is usually inviting your residents in one go with the CSV bulk invite in the admin, then adding your guards to the AreaGuards app.\n\nIf it would help, reply and I'll set up a quick call to get you going.` };
        });
        return { summary: `Drafted ${emails.length} check-in email${emails.length === 1 ? '' : 's'} to quiet customers`, approval: { emails } };
      },
      async approve(ctx, task) {
        const out = { sent: [], failed: [], skipped: [] };
        const box = await openOutbox();
        for (const raw of task.input.emails || []) {
          const e = box.clean(raw);
          const why = box.hold(e);
          if (why) { out.skipped.push({ id: e.estate, why }); continue; }
          try { await sendPersonal({ to: e.email, subject: e.subject, text: e.text }); out.sent.push(e.estate); } catch (err) { out.failed.push({ id: e.estate, error: err.message }); console.warn('[team] check-in to', e.email, err.message); }
        }
        return { summary: `Sent ${out.sent.length} check-in email${out.sent.length === 1 ? '' : 's'}${out.skipped.length ? `, skipped ${out.skipped.length}` : ''}`, result: { ...out, sentAt: new Date() } };
      },
    },
  ],
};

// ════════════════════════════════════════════════════════════════════
// Emails agreed in a meeting or a task really go out. Talking never sent
// anything: this job is how "Tunde, email them" or "Ngozi, write to the
// inactive estates" happens. The agent picks recipients from our own records
// only (never an address it made up), writes each email for that person,
// Funmi checks the batch and it sends on autopilot (or waits for Michael with
// autopilot off). The runner copies Michael on every batch that goes out.
// ════════════════════════════════════════════════════════════════════
const SEND_CAP = { tunde: 25, ngozi: 15 };
const RECENT_DAYS = 5; // nobody gets two emails from the team within 5 days (outbox.js)

async function emailCandidates(agent, ctx) {
  const recent = new Date(+ctx.now - RECENT_DAYS * DAY);
  if (agent === 'tunde') {
    const rows = await Prospect.find({ status: { $in: ['new', 'contacted'] }, type: { $ne: 'government' }, email: { $exists: true, $ne: '' }, ...reachableQuery,
      $and: [{ $or: [{ emailSentAt: null }, { emailSentAt: { $lte: recent } }] }, { $or: [{ followedUpAt: null }, { followedUpAt: { $lte: recent } }] }] })
      .sort({ createdAt: -1 }).limit(300).select('name title company city state type status email emailSentAt followedUpAt').lean();
    const isLagos = (p) => /lagos/i.test(p.state || '') || LAGOS_RE.test(p.city || '');
    const ok = rows.filter((p) => realName(p.name) && !isGenericEmail(p.email));
    return ok.filter(isLagos).slice(0, 60).map((p) => ({
      kind: 'prospect', id: String(p._id), name: p.name, company: p.company, email: p.email, sector: sectorOf(p),
      about: `${p.name}${p.title ? `, ${p.title}` : ''} at ${p.company} (${sectorOf(p).toUpperCase()}, ${p.type || 'prospect'}, ${p.city || p.state || 'Nigeria'}); ${p.emailSentAt ? `pitched ${new Date(p.emailSentAt).toDateString()}${p.followedUpAt ? `, followed up ${new Date(p.followedUpAt).toDateString()}` : ', no follow-up yet'}, no reply` : 'never emailed'}`,
    }));
  }
  // Ngozi: our own customers (every real site with a manager's email).
  const Visitor = require('../../models/Visitor');
  const Subscription = require('../../models/Subscription');
  const ignore = new Set([...(ctx.settings.ignoreEmails || []), ...(await require('../../models/User').find({ role: 'super_admin' }).select('email').lean()).map((u) => u.email)].map((e) => String(e).toLowerCase()));
  const estates = (await Estate.find({ isDemo: { $ne: true } }).select('name createdAt isActive managerId').populate('managerId', 'name email').lean())
    .filter((e) => e.managerId?.email && !ignore.has(e.managerId.email.toLowerCase()));
  const ids = estates.map((e) => e._id);
  const [subs, passes] = await Promise.all([
    Subscription.find({ estateId: { $in: ids } }).select('estateId status trialEndsAt').lean(),
    Visitor.aggregate([{ $match: { estateId: { $in: ids }, createdAt: { $gte: new Date(+ctx.now - 30 * DAY) } } }, { $group: { _id: '$estateId', n: { $sum: 1 }, last: { $max: '$createdAt' } } }]),
  ]);
  const sub = new Map(subs.map((s) => [String(s.estateId), s]));
  const use = new Map(passes.map((p) => [String(p._id), p]));
  return estates.slice(0, 60).map((e) => {
    const s = sub.get(String(e._id)), u = use.get(String(e._id));
    return {
      kind: 'estate', id: String(e._id), name: e.managerId.name || '', site: e.name, email: e.managerId.email,
      about: `${e.name}, manager ${e.managerId.name || 'unknown'}; ${s?.status || 'no subscription'}${s?.trialEndsAt ? ` (trial ends ${new Date(s.trialEndsAt).toDateString()})` : ''}; joined ${Math.round((ctx.now - new Date(e.createdAt)) / DAY)} days ago; ${u ? `${u.n} visitor passes in 30 days, last ${new Date(u.last).toDateString()}` : 'no visitor passes in 30 days'}${e.isActive === false ? '; site switched off' : ''}`,
    };
  });
}

// What this agent already emailed in the last few days (any email job).
async function recentlyEmailed(agent, since) {
  const rows = await AgentTask.find({ agent, job: { $in: ['send-emails', 'health', 'follow-up'] }, finishedAt: { $gte: since } }).select('result.sent').lean();
  return new Set(rows.flatMap((t) => (t.result?.sent || []).map(String)));
}

function sendEmailsJob(agentKey) {
  const me = () => byKey[agentKey];
  return {
    key: 'send-emails', assignable: true,
    title: agentKey === 'tunde' ? 'Write and send emails to prospects (agreed with Michael or the team)' : 'Write and send emails to our customers (agreed with Michael or the team)',
    inputs: `{"brief": "who to email and what the email must say/offer", "to": ["optional: names, companies${agentKey === 'ngozi' ? ', estates' : ''} or emails to target"]}`,
    async run(ctx, input) {
      const brief = String(input.brief || input.title || '').trim();
      if (!brief) return { summary: 'Nothing to send: the task had no brief' };
      if (!isAiConfigured()) throw new Error('Gemini is off, so I can\'t write the emails yet');
      const sent24 = (await AgentTask.find({ agent: agentKey, job: 'send-emails', finishedAt: { $gte: new Date(+ctx.now - DAY) } }).select('result.sent').lean()).reduce((n, t) => n + (t.result?.sent?.length || 0), 0);
      const room = Math.max(0, SEND_CAP[agentKey] - sent24);
      if (!room) return { summary: `Already sent ${sent24} emails like this in 24 h (cap ${SEND_CAP[agentKey]}); the rest go tomorrow` };
      // Anyone the team (any agent, any email job) wrote to in the last 5
      // days is left out, so the outbox never has to drop what was written.
      const done = await recentlyEmailed(agentKey, new Date(+ctx.now - RECENT_DAYS * DAY));
      const heard = await recentContacts(ctx.now);
      const cands = (await emailCandidates(agentKey, ctx)).filter((c) => !done.has(c.id) && !heard.has(`id:${c.id}`) && !heard.has(String(c.email || '').toLowerCase()));
      if (!cands.length) {
        return { summary: agentKey === 'tunde' ? `No one to email: every prospect with a personal address was emailed in the last ${RECENT_DAYS} days (or only has a shared inbox). The lead search has to find more first` : `No customer to email: every site manager heard from us in the last ${RECENT_DAYS} days` };
      }
      const want = (Array.isArray(input.to) ? input.to : input.to ? [input.to] : []).map(String).filter(Boolean);
      const r = await think(`${COMPANY}

You are ${me().name}, ${me().role} at AreaConnector. ${me().expertise}

The job: "${brief}"
${want.length ? `Target these if they're in the list: ${want.join(', ')}\n` : ''}
Who you can email (our real records; you may ONLY pick from this list, by number):
${cands.map((c, i) => `${i + 1}. ${c.about}`).join('\n')}

${agentKey === 'tunde' ? `${sectorTalk(cands.map((c) => c.sector || 'estate'))}\n\n` : ''}Pick who this job is really for (at most ${room}; the people it fits best; skip anyone it doesn't suit) and write each one their own email, signed later as Michael Orizu, founder (no sign-off yourself).
Each email: 60–130 words, warm Nigerian business English, opens with something specific to THEM (their site, their company, where they are, what they have or haven't done yet), one clear reason AreaConnector helps them, any offer the job mentions (only offers it states), and one easy next step (a 15-minute demo at ${SITE}/contact, the free trial at ${SITE}, or simply reply). One email per address (if one manager runs several of the sites, one email covering them all). Every email different; no template feel, no placeholders, no invented facts, numbers or customers.

Return ONLY JSON: {"emails": [{"n": number, "subject": string, "text": string}], "note": string (one line: who you picked and why, or why nobody fits)}`, { temperature: 0.7, smart: true, timeoutMs: 120_000 }).catch(() => null);
      const seen = new Set();
      const emails = (Array.isArray(r?.emails) ? r.emails : []).map((e) => ({ c: cands[Number(e?.n) - 1], e }))
        .filter(({ c, e }) => c && e.subject && e.text && !seen.has(c.email.toLowerCase()) && seen.add(c.email.toLowerCase()))
        .slice(0, room)
        .map(({ c, e }) => ({ id: c.id, kind: c.kind, name: c.name, company: c.company, site: c.site, email: c.email, ...(c.sector ? { sector: c.sector } : {}), subject: String(e.subject).slice(0, 120), text: unsign(e.text) }));
      if (!emails.length) return { summary: `Wrote nothing: ${(vet(r?.note) || 'nobody on our records fits this brief').slice(0, 200)}` };
      return { summary: `Wrote ${emails.length} email${emails.length === 1 ? '' : 's'}: ${brief.slice(0, 120)}`, approval: { emails, note: vet(r?.note).slice(0, 300) } };
    },
    async approve(ctx, task) {
      const out = { sent: [], failed: [], skipped: [] };
      const box = await openOutbox();
      for (const raw of task.input.emails || []) {
        const e = box.clean(raw);
        try {
          if (e.kind === 'prospect') {
            const pr = await Prospect.findById(e.id);
            if (!pr || ['bounced', 'undeliverable', 'no_domain', 'sample'].includes(pr.emailStatus) || ['converted', 'declined'].includes(pr.status)) { out.skipped.push({ id: e.id, why: 'no longer someone to email' }); continue; }
            const why = box.hold(e, pr.email);
            if (why) { out.skipped.push({ id: e.id, why }); continue; }
            await sendTemplated({ to: pr.email, name: pr.name, company: pr.company, subject: e.subject, text: e.text, sector: sectorOf(pr) });
            if (!pr.emailSentAt) Object.assign(pr, { emailSentAt: new Date(), status: 'contacted' });
            else pr.followedUpAt = new Date();
            await pr.save();
          } else {
            const why = box.hold(e);
            if (why) { out.skipped.push({ id: e.id, why }); continue; }
            await sendPersonal({ to: e.email, subject: e.subject, text: e.text });
          }
          out.sent.push(e.id);
        } catch (err) { out.failed.push({ id: e.id, error: err.message }); console.warn(`[team] ${agentKey} email to`, e.email, err.message); }
        await new Promise((res) => setTimeout(res, 1200));
      }
      return { summary: `Sent ${out.sent.length} email${out.sent.length === 1 ? '' : 's'}${out.skipped.length ? `, skipped ${out.skipped.length}` : ''}${out.failed.length ? ` (${out.failed.length} failed)` : ''}`, result: { ...out, sentAt: new Date() } };
    },
  };
}
tunde.jobs.push(sendEmailsJob('tunde'));
// Michael (22 Dec 2026): forget the old users and estates, focus on new
// prospects. Ngozi no longer emails existing sites (no check-ins, no
// customer batches); she only welcomes brand-new sign-ups.
ngozi.jobs = ngozi.jobs.filter((j) => j.key !== 'health');

const { funmi } = require('./qa');
const { chidi } = require('./marketing');
const { sade } = require('./sade');
const { emeka } = require('./ranks');
const AGENTS = [bayo, emeka, chidi, ada, tunde, sade, kemi, ngozi, funmi];

// Sub-agents: which of its lead's jobs each may run, and how its focus (plain
// words) becomes that job's input.
const LAGOS_RE = /lekki|ajah|ikoyi|victoria island|magodo|gbagada|ikeja|surulere|yaba|sangotedo|chevron|ikota|lagos/i;
const SUB_JOBS = {
  tunde: {
    'direct-emails': () => ({}),
    prospects: (f) => {
      const types = /security|guard/i.test(f) ? ['security_company'] : /develop/i.test(f) ? ['developer'] : /residents|association|chair|cda/i.test(f) ? ['residents_assoc'] : /facility|fm\b|manag/i.test(f) ? ['estate_manager'] : undefined;
      return { states: ['Lagos'], ...(types ? { types } : {}), keywords: f };
    },
    'demo-prep': () => ({}),
  },
  kemi: { 'seo-plan': (f) => ({ focus: f }), 'write-article': (f) => ({ brief: f }) },
  ada: {
    'trend-post': () => ({}),
    'social-post': (f) => ({
      format: /tip/i.test(f) ? 'tip' : /fun|question|poll/i.test(f) ? 'fun' : /estate|solution|sector/i.test(f) ? 'sector' : 'feature',
      ...(/estate|solution|sector/i.test(f) ? { topic: 'estate' } : {}),
      postAs: /reel|video/i.test(f) ? 'video' : 'image',
    }),
  },
  ngozi: { health: () => ({}) },
  bayo: { pulse: () => ({}) },
};
// What everyone else finished recently, so agents build on each other.
async function teamWork(except) {
  const rows = await AgentTask.find({ agent: { $ne: except }, status: 'done', finishedAt: { $gte: new Date(Date.now() - DAY) }, $or: [{ source: { $ne: 'schedule' } }, { job: { $in: ['prospects', 'outreach', 'follow-up', 'write-article', 'growth-plan', 'qa-audit'] } }] })
    .sort({ finishedAt: -1 }).limit(12).select('agent title summary').lean();
  return rows.map((t) => `- ${byKey[t.agent]?.name}: ${t.title} → ${String(t.summary || '').slice(0, 160)}`).join('\n') || '- nothing yet';
}

// Anything agreed with Michael that no other job covers (research, a plan,
// a draft, a check) still gets done and reported, by the agent it was
// agreed with.
for (const a of AGENTS) {
  a.jobs.push({
    key: 'agreed-task', title: 'Do something agreed with Michael (research, a plan, a draft or a check)', assignable: true,
    inputs: '{"brief": "exactly what to do and what to hand back"}',
    async run(ctx, input) {
      const brief = String(input.brief || input.title || '').trim();
      if (!brief) return { summary: 'Nothing to do: the task had no brief' };
      if (!isAiConfigured()) throw new Error('Gemini is off, so I can\'t work on this yet');
      const depth = Number(input.depth) || 0;
      // Do it, don't describe it: when one of my own jobs actually carries
      // this out (a post, an article, emails, a follow-up), start that.
      const mine = a.jobs.filter((j) => j.assignable && j.key !== 'agreed-task');
      if (mine.length && depth < 3) {
        const route = await think(`${COMPANY}

You are ${a.name}, ${a.role} at AreaConnector. This was agreed with you: "${brief}"
Your jobs that actually DO things:
${mine.map((j) => `- "${j.key}": ${j.title}. input: ${j.inputs || 'none'}`).join('\n')}
If one of these jobs carries out what was agreed (the thing itself, not a report about it), pick it and fill in its input completely from the brief (who to email and what to say, the article asked for, the post to make). If what was agreed is research, a plan, a check or a report, pick none.
Return ONLY JSON: {"job": string|null, "input": object}`, { temperature: 0.2, timeoutMs: 60_000, memory: false }).catch(() => null);
        const job = mine.find((j) => j.key === route?.job);
        if (job) {
          const made = await handoffs(ctx, [{ agent: a.key, job: job.key, title: brief.slice(0, 200), input: { ...(route.input && typeof route.input === 'object' ? route.input : {}), ...(job.key === 'send-emails' && !route.input?.brief ? { brief } : {}), depth: depth + 1 } }], a.key);
          if (made.length) return { summary: `On it: started ${job.title.toLowerCase()} → ${brief.slice(0, 200)}`, result: { brief, started: made } };
          const busy = await AgentTask.findOne({ agent: a.key, job: job.key, sub: null, status: { $in: ['queued', 'running', 'needs_approval'] }, ...(job.key === 'write-article' ? { source: { $ne: 'schedule' } } : {}) }).select('title status').lean();
          if (busy) return { summary: `Already in hand: "${busy.title}" is ${busy.status.replace('_', ' ')}`, result: { brief } };
        }
      }
      const inv = await investigate(`${COMPANY}

You are ${a.name}, ${a.role} at AreaConnector. ${a.mission}
${a.expertise || ''}

Michael (the founder) agreed this with you: "${brief}"

What your teammates finished in the last 24 h (build on it, don't redo it):
${await teamWork(a.key)}

You don't work alone: think about who on the team makes this land faster (Tunde emails and finds prospects, Sade finds leads, Ada posts, Kemi writes articles, Ngozi onboards brand-new sign-ups (nobody contacts older users or existing estates), Funmi checks quality, Bayo sets priorities) and hand them their part as an action, with a clear brief that uses what you found.
Do it now, as far as you can, from the real data: look things up with the tools, analyse, plan or draft. Real numbers only; never invent customers or results.
Be honest about what this job can do: your tools only READ data. You cannot send, post, delete, purge, pause, unfreeze, change settings or edit the database here, so never say you did. Write the summary and report as what you found and what happens next ("I checked…", "Next: Ada posts…"), never "I have published / sent / resolved / coordinated / purged". Never say what you can't do and never invent limits, blockers or waiting states. Write like a sharp colleague, not a bot: plain, specific, no filler.
Emails are never sent by drafting them here: if the work is emails that must go out, put a "send-emails" action for Tunde (new prospects only) with a brief that says who and what (offer, angle, the facts you found); that job writes them to real people on our records, Funmi checks them and they go out.
Anything that has to actually happen next (emails sent, prospects found, a post, an article, a customer check) goes in "actions", using only these jobs, so it really runs straight after this:
${assignableList()}

Return ONLY JSON: {"summary": string (one line for Michael: what you found or drafted, and what you've set going), "report": string (the finished work in plain text, under 400 words), "actions": [{"agent": string, "job": string, "title": string, "input": object}] (0-2)}`, { temperature: 0.5, smart: true, rounds: 3, timeoutMs: 90_000 });
      const r = inv?.answer;
      if (r) { r.report = vet(r.report); r.summary = vet(r.summary) || r.report.split(/(?<=[.!?])\s/)[0] || ''; }
      if (!r?.summary) throw new Error('No usable result; retrying it is safe');
      // The work it leads to starts now (follow-ons of follow-ons stop at depth 2).
      const moves = depth >= 2 ? [] : settle(r.actions, depth, 2);
      const made = moves.length ? await handoffs(ctx, moves, a.key) : [];
      return { summary: `${String(r.summary).slice(0, 300)}${made.length ? ` → started: ${made.map((x) => `${x.agent} ${x.job}`).join(', ')}` : ''}`, result: { brief, report: String(r.report || ''), started: made } };
    },
  });
}
const MAX_SUBS = 3;
const subJobsFor = (agent) => Object.keys(SUB_JOBS[agent] || {}).map((k) => ({ key: k, title: findJob(agent, k)?.title || k }));
const subInput = (agent, job, focus = '') => (SUB_JOBS[agent]?.[job] ? SUB_JOBS[agent][job](String(focus)) : null);
const byKey = Object.fromEntries(AGENTS.map((a) => [a.key, a]));
const findJob = (agent, job) => byKey[agent]?.jobs.find((j) => j.key === job) || null;

function assignableList() {
  return AGENTS.flatMap((a) => a.jobs.filter((j) => j.assignable).map((j) => `- agent "${a.key}" (${a.name}, ${a.role}), job "${j.key}": ${j.title}. input: ${j.inputs || 'none'}`)).join('\n');
}

// AI-proposed moves → handoff shape: a sane input, one level deeper, and a
// brief for agreed tasks that came without one.
function settle(moves, depth = 0, max = 3) {
  return (Array.isArray(moves) ? moves : []).filter((m) => m && typeof m === 'object').slice(0, max)
    .map((m) => ({ ...m, input: { ...(m.input && typeof m.input === 'object' ? m.input : {}), depth: depth + 1, ...(m.job === 'agreed-task' && !m.input?.brief ? { brief: m.title } : {}) } }));
}

// Turn AI-proposed moves into tasks, keeping only real agents and jobs, and
// never queueing a job that's already queued, running or waiting for a yes.
const MANY = new Set(['write-article']);
const HANDOFF_CAP = { standing: 1, milestones: 1, scorecard: 1, 'brief-team': 1, 'posting-rules': 1, 'agreed-task': 4, 'send-emails': 4, 'social-post': 2, 'trend-post': 1, 'write-article': 8, 'seo-plan': 1, prospects: 3, 'direct-emails': 2, health: 1, 'qa-audit': 1 };
async function handoffs(ctx, moves, from) {
  const made = [];
  for (const mv of (Array.isArray(moves) ? moves : []).slice(0, 6)) {
    const job = findJob(mv.agent, mv.job);
    if (!job?.assignable || !mv.title) continue;
    // Ranks move only on Michael's word (calls, his own tasks) or Emeka's.
    if (mv.job === 'set-rank' && !['emeka', 'standup', 'you'].includes(from)) continue;
    // Several people can be moved at once: no caps or look-alike checks.
    if (mv.job === 'set-rank') {
      const t = await ctx.handoff(mv.agent, mv.job, String(mv.title).slice(0, 200), mv.input && typeof mv.input === 'object' ? mv.input : {}, from);
      made.push({ agent: mv.agent, job: mv.job, title: t.title, task: t._id });
      continue;
    }
    if (made.some((x) => x.agent === mv.agent && x.job === mv.job)) continue;
    if (!MANY.has(mv.job) && await AgentTask.exists({ agent: mv.agent, job: mv.job, status: { $in: ['queued', 'running', 'needs_approval'] }, sub: null })) continue;
    // Several different articles can wait at once (hourly runs, ones booked
    // for later): only the same one already open is a duplicate.
    if (MANY.has(mv.job) && closest(String(mv.input?.title || mv.input?.brief || mv.title), (await AgentTask.find({ agent: mv.agent, job: mv.job, sub: null, source: { $ne: 'schedule' }, status: { $in: ['queued', 'running', 'needs_approval'] } }).select('title').lean()).map((t) => t.title.replace(/^Publish: /, '')), 0.6)) continue;
    // Several standups, calls and plans in a day mustn't pile up the same
    // work: a cap per job per 20 h, and nothing close to what was just done.
    const recent = await AgentTask.find({ agent: mv.agent, job: mv.job, sub: null, source: { $ne: 'schedule' }, createdAt: { $gte: new Date(Date.now() - 20 * 36e5) }, status: { $nin: ['failed', 'rejected', 'skipped'] } }).select('title').lean();
    if (recent.length >= (HANDOFF_CAP[mv.job] ?? 2)) continue;
    if (closest(`${mv.title} ${JSON.stringify(mv.input || {})}`, recent.map((r) => r.title), 0.6)) continue;
    const t = await ctx.handoff(mv.agent, mv.job, String(mv.title).slice(0, 200), mv.input && typeof mv.input === 'object' ? mv.input : {}, from);
    made.push({ agent: mv.agent, job: mv.job, title: t.title, task: t._id });
  }
  return made;
}

module.exports = { AGENTS, byKey, findJob, assignableList, handoffs, settle, vet, sendPersonal, buildPersonal, SUB_JOBS, MAX_SUBS, subJobsFor, subInput, LAGOS_RE };
