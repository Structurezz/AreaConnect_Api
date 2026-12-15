// The team learns from results. Every morning Bayo reads what actually
// happened to the work: which emails led to a demo, a sign-up, an
// "interested" or a bounce; which posts got engagement; which articles got
// read; whether customers Ngozi wrote to started using the app. He turns it
// into the PLAYBOOK (what works, what doesn't, what to test next, and the
// moves with the most naira behind them), which every agent reads in every
// prompt, and hands out the work it points to.

const AgentTask = require('../../models/AgentTask');
const Prospect = require('../../models/Prospect');
const DemoBooking = require('../../models/DemoBooking');
const Estate = require('../../models/Estate');
const SocialPost = require('../../models/SocialPost');
const Article = require('../../models/Article');
const Visit = require('../../models/Visit');
const Visitor = require('../../models/Visitor');
const Subscription = require('../../models/Subscription');
const AppConfig = require('../../models/AppConfig');
const { think, isAiConfigured, COMPANY } = require('./brain');
const M = require('./metrics');

const DAY = 864e5;
const PLAYBOOK_KEY = 'team.playbook';
const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const firstLine = (c) => String(c || '').split('\n').find((l) => l.trim()) || '';
const rate = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '–');

// Every email the team sent in the window, with what came of it.
async function emailOutcomes(since) {
  const tasks = await AgentTask.find({ job: { $in: ['outreach', 'follow-up', 'send-emails', 'health'] }, finishedAt: { $gte: since }, 'result.sent.0': { $exists: true } })
    .select('agent job title input result finishedAt').lean();
  const sends = [];
  for (const t of tasks) {
    const sent = new Set((t.result.sent || []).map(String));
    for (const e of [...(t.input?.prospects || []), ...(t.input?.emails || [])]) {
      const id = String(e.id ?? e.estate);
      if (!sent.has(id)) continue;
      sends.push({ agent: t.agent, job: t.job, at: new Date(t.result.sentAt || t.finishedAt), id, kind: e.kind || (t.job === 'health' ? 'estate' : 'prospect'), subject: e.subject || '(standard pitch)', open: firstLine(e.text).slice(0, 120), email: String(e.email || '').toLowerCase(), company: e.company || e.site || '' });
    }
  }
  const pIds = sends.filter((s) => s.kind === 'prospect').map((s) => s.id);
  const eIds = sends.filter((s) => s.kind === 'estate').map((s) => s.id);
  const [prospects, demos, estates, passes, subs] = await Promise.all([
    Prospect.find({ _id: { $in: pIds } }).select('name company type city status emailStatus email').lean(),
    DemoBooking.find({ createdAt: { $gte: since } }).select('email company createdAt').lean(),
    Estate.find({ isDemo: { $ne: true }, createdAt: { $gte: since } }).select('name createdAt managerId').populate('managerId', 'email').lean(),
    Visitor.aggregate([{ $match: { estateId: { $in: eIds.map((x) => new (require('mongoose').Types.ObjectId)(x)) }, createdAt: { $gte: since } } }, { $group: { _id: '$estateId', at: { $push: '$createdAt' } } }]),
    Subscription.find({ estateId: { $in: eIds } }).select('estateId status comp lastSuccessfulRenewalAt').lean(),
  ]);
  const P = new Map(prospects.map((p) => [String(p._id), p]));
  const used = new Map(passes.map((x) => [String(x._id), x.at]));
  const S = new Map(subs.map((x) => [String(x.estateId), x]));
  const near = (a, b) => { const x = norm(a), y = norm(b); return x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x)); };
  for (const s of sends) {
    if (s.kind === 'prospect') {
      const p = P.get(s.id) || {};
      Object.assign(s, { type: p.type || '?', city: p.city || '?', name: p.name });
      const demo = demos.find((d) => new Date(d.createdAt) > s.at && (d.email === (p.email || s.email) || near(d.company, p.company)));
      const signup = estates.find((e) => new Date(e.createdAt) > s.at && (e.managerId?.email?.toLowerCase() === (p.email || s.email) || near(e.name, p.company)));
      s.outcome = signup ? 'signed up' : demo ? 'booked a demo' : ['interested', 'converted'].includes(p.status) ? p.status : ['bounced', 'undeliverable', 'no_domain'].includes(p.emailStatus) ? 'bounced' : p.status === 'declined' ? 'declined' : 'no response yet';
    } else {
      const after = (used.get(s.id) || []).filter((d) => new Date(d) > s.at).length;
      const sub = S.get(s.id);
      const paid = sub?.status === 'active' && !(sub.comp?.isActive) && sub.lastSuccessfulRenewalAt && new Date(sub.lastSuccessfulRenewalAt) > s.at;
      s.outcome = paid ? 'paid' : after ? `used the app (${after} passes since)` : 'no change yet';
      s.type = 'customer';
    }
  }
  return sends;
}

function tally(sends, key) {
  const g = {};
  for (const s of sends) {
    const k = typeof key === 'function' ? key(s) : s[key];
    const o = (g[k] = g[k] || { n: 0, won: 0, bounced: 0 });
    o.n += 1;
    if (/demo|signed|interested|converted|paid|used/.test(s.outcome)) o.won += 1;
    if (s.outcome === 'bounced') o.bounced += 1;
  }
  return Object.entries(g).sort((a, b) => b[1].n - a[1].n).map(([k, o]) => `${k}: ${o.n} sent, ${o.won} positive (${rate(o.won, o.n)}), ${o.bounced} bounced`).join('; ');
}

async function socialOutcomes(since) {
  const posts = await SocialPost.find({ status: 'posted', postedAt: { $gte: since } }).select('format topic postAs caption postedAt engagement instagram.likes instagram.comments').lean();
  const score = (r) => (r.engagement?.reactions || 0) + (r.instagram?.likes || 0) + 3 * ((r.engagement?.comments || 0) + (r.instagram?.comments || 0)) + 2 * (r.engagement?.shares || 0);
  const rows = posts.map((p) => ({ what: `${p.postAs === 'video' ? 'Reel' : 'Picture'} ${p.format}${p.topic ? `:${p.topic}` : ''}`, hour: new Date(p.postedAt).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit' }), score: score(p), hook: firstLine(p.caption).slice(0, 90) }));
  const by = {};
  rows.forEach((r) => { const o = (by[r.what] = by[r.what] || { n: 0, s: 0 }); o.n += 1; o.s += r.score; });
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  return `Posts: ${rows.length}. Average score by kind (likes + reactions + 3×comments + 2×shares): ${Object.entries(by).map(([k, o]) => `${k} ${(o.s / o.n).toFixed(1)} (n=${o.n})`).join(', ') || 'none'}.
Best: ${sorted.slice(0, 4).map((r) => `[${r.score}] ${r.what} at ${r.hour}h "${r.hook}"`).join(' | ') || 'none'}
Worst: ${sorted.slice(-4).reverse().map((r) => `[${r.score}] ${r.what} at ${r.hour}h "${r.hook}"`).join(' | ') || 'none'}`;
}

async function articleOutcomes(since) {
  const arts = await Article.find({ status: 'published', publishedAt: { $gte: since } }).select('title slug category').lean();
  const views = Object.fromEntries((await Visit.aggregate([{ $match: { kind: 'pageview', pathname: /^\/blog\//, timestamp: { $gte: since } } }, { $group: { _id: '$pathname', n: { $sum: 1 } } }])).map((x) => [x._id, x.n]));
  const rows = arts.map((a) => ({ t: a.title, c: a.category || '', v: views[`/blog/${a.slug}`] || 0 })).sort((a, b) => b.v - a.v);
  return `Articles: ${rows.length}, ${rows.reduce((n, r) => n + r.v, 0)} views in total. Most read: ${rows.slice(0, 4).map((r) => `"${r.t}" ${r.v}`).join(' | ') || 'none'}. Least read: ${rows.slice(-3).map((r) => `"${r.t}" ${r.v}`).join(' | ') || 'none'}.`;
}

let cache = { at: 0, p: null };
async function playbookText() {
  if (Date.now() - cache.at > 60_000) cache = { at: Date.now(), p: (await AppConfig.findOne({ key: PLAYBOOK_KEY }).lean().catch(() => null))?.value || null };
  const p = cache.p;
  if (!p?.at) return '';
  const l = (xs) => (xs || []).map((x) => `- ${x}`).join('\n');
  return `THE PLAYBOOK (what our own results say, ${new Date(p.at).toISOString().slice(0, 10)}; do more of what works, stop what doesn't):
${p.wins?.length ? `Works:\n${l(p.wins)}\n` : ''}${p.losses?.length ? `Doesn't work:\n${l(p.losses)}\n` : ''}${p.tests?.length ? `Testing next:\n${l(p.tests)}\n` : ''}${p.money?.length ? `Biggest naira moves now:\n${l(p.money)}\n` : ''}\n`;
}

// The morning lesson: results → playbook → work.
async function learn(ctx, input = {}) {
  if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
  const { assignableList, handoffs } = require('./agents');
  const since = new Date(+ctx.now - (Number(input.days) || 30) * DAY);
  const [sends, social, articles, prev] = await Promise.all([
    emailOutcomes(since), socialOutcomes(new Date(+ctx.now - 21 * DAY)), articleOutcomes(since),
    AppConfig.findOne({ key: PLAYBOOK_KEY }).lean().then((d) => d?.value || null),
  ]);
  const wins = sends.filter((s) => /demo|signed|interested|converted|paid|used/.test(s.outcome));
  const lagos = (c) => (/lekki|ajah|ikoyi|victoria|ikeja|magodo|gbagada|surulere|yaba|lagos/i.test(c || '') ? 'Lagos' : 'outside Lagos');
  const emails = `Emails sent in ${Math.round((ctx.now - since) / DAY)} days: ${sends.length}; positive outcomes: ${wins.length}; bounced: ${sends.filter((s) => s.outcome === 'bounced').length}. (Replies land in Michael's inbox and only count once he marks a prospect "interested".)
By job: ${tally(sends, (s) => `${s.agent}:${s.job}`) || 'none'}
By audience: ${tally(sends.filter((s) => s.kind === 'prospect'), 'type') || 'none'}
By place: ${tally(sends.filter((s) => s.kind === 'prospect'), (s) => lagos(s.city)) || 'none'}
What worked (each one): ${wins.slice(0, 10).map((s) => `${s.agent}:${s.job} → ${s.name || s.company} (${s.type}, ${s.city || ''}) ${s.outcome}; subject "${s.subject}"`).join(' | ') || 'nothing yet'}
Sample subjects that got nothing: ${[...new Set(sends.filter((s) => s.outcome === 'no response yet').map((s) => s.subject))].slice(0, 8).join(' | ') || 'none'}`;

  const r = await think(`${COMPANY}

You are Bayo, growth lead, running the team's morning lesson: what our OWN results say, so the whole team gets smarter every day. Live numbers:
${M.brief(await ctx.metrics())}

RESULTS
${emails}

Social (21 days): ${social}

Content (30 days): ${articles}

Yesterday's playbook: ${prev ? JSON.stringify({ wins: prev.wins, losses: prev.losses, tests: prev.tests }) : 'none yet'}

Write the playbook like a sharp growth analyst:
- "wins": what demonstrably works (2–5), each with its evidence in numbers;
- "losses": what demonstrably doesn't and must stop (2–5), with numbers;
- "tests": 1–3 specific experiments to run next to learn the most, each with the number that decides it;
- "money": the 3 moves with the most naira behind them right now toward ₦2bn in 2027 (e.g. converting comps before they end, multi-site deals, upsells, annual prepay, dues through Paystack), each with a rough naira value and owner.
Small samples (under ~5) are hints, not proof: say so. Never invent results; if there's no data on something, say what we must measure. Keep what still holds from yesterday's playbook, drop what the new data overturns.
Then hand out 0–3 tasks that put the playbook to work now (only these jobs; not what's already running):
${assignableList()}

Return ONLY JSON: {"headline": string (one line for Michael), "wins": [string], "losses": [string], "tests": [string], "money": [string], "actions": [{"agent": string, "job": string, "title": string, "input": object}]}`, { temperature: 0.4, smart: true, timeoutMs: 120_000 }).catch(() => null);
  if (!r?.headline) return { summary: 'Couldn\'t write the playbook this time; I\'ll try again tomorrow' };
  const clip = (xs, n = 5) => (Array.isArray(xs) ? xs : []).slice(0, n).map((x) => String(x).slice(0, 260));
  const playbook = { at: ctx.now, headline: String(r.headline).slice(0, 300), wins: clip(r.wins), losses: clip(r.losses), tests: clip(r.tests, 3), money: clip(r.money, 3), stats: { emails: sends.length, positive: wins.length } };
  await AppConfig.updateOne({ key: PLAYBOOK_KEY }, { $set: { value: playbook } }, { upsert: true });
  cache = { at: Date.now(), p: playbook };
  const moves = (Array.isArray(r.actions) ? r.actions : []).slice(0, 3).map((m) => ({ ...m, input: { ...(m?.input && typeof m.input === 'object' ? m.input : {}), depth: 1, ...(m?.job === 'agreed-task' && !m.input?.brief ? { brief: m.title } : {}) } }));
  const made = await handoffs(ctx, moves, 'bayo');
  await ctx.log('insight', `Today's playbook: ${playbook.headline}`.slice(0, 600));
  return {
    summary: `${playbook.headline}${made.length ? ` → started ${made.length}: ${made.map((x) => x.title).join('; ')}` : ''}`.slice(0, 500),
    result: { report: `${playbook.headline}\n\nWorks:\n${playbook.wins.map((x) => `• ${x}`).join('\n')}\n\nDoesn't work:\n${playbook.losses.map((x) => `• ${x}`).join('\n')}\n\nTesting next:\n${playbook.tests.map((x) => `• ${x}`).join('\n')}\n\nBiggest naira moves:\n${playbook.money.map((x) => `• ${x}`).join('\n')}`, moves: made },
  };
}

module.exports = { learn, playbookText, emailOutcomes, PLAYBOOK_KEY };
