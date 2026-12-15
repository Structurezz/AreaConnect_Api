// Read-only lookups the AI team can make while it thinks (Gemini function
// calling, brain.investigate): instead of guessing from a one-line summary,
// an agent checks the real prospects, emails, articles, traffic, posts,
// demos, customers and tasks before it answers or decides. Every result is
// small and plain so it fits in a prompt.

const Prospect = require('../../models/Prospect');
const Article = require('../../models/Article');
const SocialPost = require('../../models/SocialPost');
const DemoBooking = require('../../models/DemoBooking');
const AgentTask = require('../../models/AgentTask');
const Visit = require('../../models/Visit');

const DAY = 864e5;
const since = (days, max = 90) => new Date(Date.now() - Math.min(max, Math.max(1, Number(days) || 7)) * DAY);
const lim = (n, d = 15, max = 40) => Math.min(max, Math.max(1, Number(n) || d));
const rx = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const group = async (Model, match, field) => Object.fromEntries((await Model.aggregate([{ $match: match }, { $group: { _id: `$${field}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 15 }])).map((x) => [x._id || '(none)', x.n]));

const S = (type, description, extra = {}) => ({ type, description, ...extra });
const TOOLS = [
  {
    name: 'prospects',
    description: 'Search the sales pipeline. Returns counts (by status, type and city for the filter) and matching prospects with when they were emailed and followed up. Use it to answer anything about who we have found, emailed, who replied (status interested/converted/declined) and where.',
    parameters: { type: 'object', properties: {
      status: S('string', 'new | contacted | interested | converted | declined'),
      type: S('string', 'developer | estate_manager | property_company | residents_assoc | security_company | investment_firm | government'),
      area: S('string', 'city or area text, e.g. Lekki'),
      q: S('string', 'free text matched against name, company, title, email'),
      limit: S('number', 'max rows, default 15'),
    } },
    async run(a) {
      const m = {};
      if (a.status) m.status = a.status;
      if (a.type) m.type = a.type;
      if (a.area) m.$or = [{ city: rx(a.area) }, { state: rx(a.area) }];
      if (a.q) m.$and = [{ $or: ['name', 'company', 'title', 'email'].map((f) => ({ [f]: rx(a.q) })) }];
      const [total, byStatus, byType, byCity, rows] = await Promise.all([
        Prospect.countDocuments(m), group(Prospect, m, 'status'), group(Prospect, m, 'type'), group(Prospect, m, 'city'),
        Prospect.find(m).sort({ updatedAt: -1 }).limit(lim(a.limit)).select('name title company email city type status emailSentAt followedUpAt createdAt').lean(),
      ]);
      return { total, byStatus, byType, byCity, rows: rows.map((p) => ({ name: p.name, title: p.title, company: p.company, email: p.email, city: p.city, type: p.type, status: p.status, found: day(p.createdAt), emailed: day(p.emailSentAt), followedUp: day(p.followedUpAt) })) };
    },
  },
  {
    name: 'emails_sent',
    description: 'What the team emailed in the last N days: pitches, follow-ups and customer check-ins, how many sent, failed, held by Funmi (with reasons) or turned down, by agent.',
    parameters: { type: 'object', properties: { days: S('number', 'default 7') } },
    async run(a) {
      const tasks = await AgentTask.find({ job: { $in: ['outreach', 'follow-up', 'health', 'send-emails'] }, createdAt: { $gte: since(a.days) } }).select('agent job status result input.qa summary createdAt').lean();
      const out = {};
      for (const t of tasks) {
        const k = `${t.agent}:${t.job}`;
        const o = (out[k] = out[k] || { sent: 0, failed: 0, waitingForMichael: 0, turnedDown: 0, heldReasons: [] });
        o.sent += t.result?.sent?.length || 0;
        o.failed += t.result?.failed?.length || 0;
        if (t.status === 'needs_approval') o.waitingForMichael += 1;
        if (t.status === 'rejected') o.turnedDown += 1;
        if (t.input?.qa?.heldBatch) o.heldReasons.push(...Object.values(t.input.qa.held || {}).slice(0, 4));
      }
      for (const o of Object.values(out)) o.heldReasons = [...new Set(o.heldReasons)].slice(0, 8);
      return out;
    },
  },
  {
    name: 'articles',
    description: 'Blog articles published in the last N days with how many page views each got (from the site analytics), plus the best performing articles of the last 30 days.',
    parameters: { type: 'object', properties: { days: S('number', 'default 14'), limit: S('number', 'default 15') } },
    async run(a) {
      const rows = await Article.find({ status: 'published', publishedAt: { $gte: since(a.days || 14) } }).sort({ publishedAt: -1 }).limit(lim(a.limit)).select('title slug category sector publishedAt').lean();
      const views = Object.fromEntries((await Visit.aggregate([{ $match: { kind: 'pageview', pathname: /^\/blog\//, timestamp: { $gte: since(30) } } }, { $group: { _id: '$pathname', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 200 }])).map((x) => [x._id, x.n]));
      const top = Object.entries(views).slice(0, 8).map(([p, n]) => ({ path: p, views30d: n }));
      return { recent: rows.map((r) => ({ title: r.title, category: r.category, sector: r.sector, published: day(r.publishedAt), views30d: views[`/blog/${r.slug}`] || 0 })), top };
    },
  },
  {
    name: 'traffic',
    description: 'Website analytics for the last N days: visits per day, top pages, channels, referrers, countries, cities, and the landing pages that led to the contact/demo/sign-up pages.',
    parameters: { type: 'object', properties: { days: S('number', 'default 7') } },
    async run(a) {
      const m = { kind: 'pageview', timestamp: { $gte: since(a.days) } };
      const agg = (f, n = 8) => Visit.aggregate([{ $match: m }, { $group: { _id: `$${f}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: n }]).then((r) => r.map((x) => `${x._id || '(none)'} ${x.n}`));
      const [perDay, pages, channels, referrers, countries, cities, intent] = await Promise.all([
        Visit.aggregate([{ $match: m }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } }, n: { $sum: 1 } } }, { $sort: { _id: 1 } }]).then((r) => r.map((x) => `${x._id} ${x.n}`)),
        agg('pathname', 12), agg('channel'), agg('refHost'), agg('country'), agg('geo.city'),
        Visit.countDocuments({ ...m, pathname: /contact|get-started|signup|register|demo|pricing/i }),
      ]);
      return { perDay, pages, channels, referrers, countries, cities, intentPageViews: intent };
    },
  },
  {
    name: 'social_posts',
    description: 'Instagram/Facebook posts in the last N days: format, picture or Reel, status, errors and engagement (reactions, comments, shares), best first.',
    parameters: { type: 'object', properties: { days: S('number', 'default 7') } },
    async run(a) {
      const rows = await SocialPost.find({ updatedAt: { $gte: since(a.days) }, status: { $in: ['posted', 'failed'] } }).select('format topic postAs status error engagement postedAt caption').lean();
      const score = (r) => (r.engagement?.reactions || 0) + 3 * (r.engagement?.comments || 0) + 5 * (r.engagement?.shares || 0);
      return {
        posted: rows.filter((r) => r.status === 'posted').length, failed: rows.filter((r) => r.status === 'failed').length,
        posts: rows.sort((x, y) => score(y) - score(x)).slice(0, 15).map((r) => ({ format: r.format, topic: r.topic, as: r.postAs, status: r.status, posted: day(r.postedAt), engagement: r.engagement || null, error: r.error ? String(r.error).slice(0, 120) : undefined, caption: String(r.caption || '').slice(0, 120) })),
      };
    },
  },
  {
    name: 'demos',
    description: 'Demo bookings: upcoming and recent, with the person, company and their note.',
    parameters: { type: 'object', properties: { days: S('number', 'how far back for recent ones, default 30') } },
    async run(a) {
      const rows = await DemoBooking.find({ start: { $gte: since(a.days || 30) } }).sort({ start: 1 }).limit(30).select('start name company email notes status').lean();
      return rows.map((d) => ({ when: new Date(d.start).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' }), upcoming: d.start > new Date(), name: d.name, company: d.company, notes: d.notes, status: d.status }));
    },
  },
  {
    name: 'customers',
    description: 'Signed-up sites (customers): name, subscription status (trial/active/expired), when they joined, and whether they used AreaConnector in the last 7 days. Optional status filter.',
    parameters: { type: 'object', properties: { status: S('string', 'trial | active | expired | quiet (no visitor passes in 7 days)') } },
    async run(a) {
      const Estate = require('../../models/Estate');
      const Subscription = require('../../models/Subscription');
      const Visitor = require('../../models/Visitor');
      const estates = await Estate.find({ isDemo: { $ne: true } }).sort({ createdAt: -1 }).limit(200).select('name createdAt site.type address').lean();
      const subs = new Map((await Subscription.find({ estateId: { $in: estates.map((e) => e._id) } }).select('estateId status trialEndsAt').lean()).map((s) => [String(s.estateId), s]));
      const busy = new Set((await Visitor.distinct('estateId', { createdAt: { $gte: since(7) } })).map(String));
      let rows = estates.map((e) => ({ name: e.name, type: e.site?.type || 'estate', joined: day(e.createdAt), status: subs.get(String(e._id))?.status || 'none', trialEnds: day(subs.get(String(e._id))?.trialEndsAt), activeThisWeek: busy.has(String(e._id)) }));
      if (a.status === 'quiet') rows = rows.filter((r) => !r.activeThisWeek);
      else if (a.status) rows = rows.filter((r) => r.status === a.status);
      return { total: rows.length, rows: rows.slice(0, 30) };
    },
  },
  {
    name: 'tasks',
    description: "The team's work log: tasks by agent and status in the last N days with summaries and errors. Use it to check what someone actually did or why something failed.",
    parameters: { type: 'object', properties: { agent: S('string', 'bayo | ada | tunde | kemi | ngozi | funmi'), status: S('string', 'done | failed | needs_approval | queued | running'), days: S('number', 'default 2'), limit: S('number', 'default 20') } },
    async run(a) {
      const m = { updatedAt: { $gte: since(a.days || 2) } };
      if (a.agent) m.agent = a.agent;
      if (a.status) m.status = a.status;
      const rows = await AgentTask.find(m).sort({ updatedAt: -1 }).limit(lim(a.limit, 20)).select('agent job title status summary error source updatedAt').lean();
      return rows.map((t) => ({ agent: t.agent, job: t.job, title: t.title, status: t.status, from: t.source, when: new Date(t.updatedAt).toISOString().slice(0, 16), summary: t.summary ? String(t.summary).slice(0, 200) : undefined, error: t.error ? String(t.error).slice(0, 160) : undefined }));
    },
  },
];

const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
async function call(name, args = {}) {
  const t = byName[name];
  if (!t) return { error: `No tool called ${name}` };
  try { return await t.run(args || {}); } catch (err) { return { error: err.message }; }
}
const declarations = () => TOOLS.map(({ name, description, parameters }) => ({ name, description, parameters }));

module.exports = { TOOLS, call, declarations };
