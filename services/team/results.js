// What the AI team's work actually produced, over the last N days: emails
// sent and what became of them, prospects found, pitched and won, demos and
// sign-ups from people the team emailed, posts and articles and how they
// did, and how fast each agent gets work done. Shown in admin → AI team →
// Results and fed into every prompt (brain.memoryText), so the team talks
// about outcomes, not activity.

const AgentTask = require('../../models/AgentTask');
const Prospect = require('../../models/Prospect');
const Article = require('../../models/Article');
const SocialPost = require('../../models/SocialPost');
const DemoBooking = require('../../models/DemoBooking');
const Estate = require('../../models/Estate');
const Visit = require('../../models/Visit');

const DAY = 864e5;
const SITE = 'https://area-connector.com';
const EMAIL_JOBS = ['outreach', 'follow-up', 'health', 'send-emails'];
const JOB_LABEL = { outreach: 'Pitches to new prospects', 'follow-up': 'Prospect follow-ups', health: 'Customer check-ins', 'send-emails': 'Agreed email batches' };
const median = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

async function results(days = 7, now = new Date()) {
  const since = new Date(+now - days * DAY);
  const [sends, prospects, demos, sites, posts, tasks, articles] = await Promise.all([
    AgentTask.find({ job: { $in: EMAIL_JOBS }, finishedAt: { $gte: since }, 'result.sent.0': { $exists: true } }).select('agent job input.emails input.prospects result.sent finishedAt').lean(),
    Prospect.find({ $or: [{ createdAt: { $gte: since } }, { emailSentAt: { $gte: since } }, { followedUpAt: { $gte: since } }, { updatedAt: { $gte: since } }] }).select('email status emailStatus createdAt emailSentAt followedUpAt').lean(),
    DemoBooking.find({ createdAt: { $gte: since } }).select('email status createdAt').lean(),
    Estate.find({ isDemo: { $ne: true }, createdAt: { $gte: since } }).select('name createdAt managerId').populate('managerId', 'email').lean(),
    SocialPost.find({ $or: [{ postedAt: { $gte: since } }, { status: 'failed', updatedAt: { $gte: since } }] }).select('status engagement instagram.likes instagram.comments').lean(),
    AgentTask.find({ createdAt: { $gte: since } }).select('agent job status source createdAt startedAt finishedAt').lean(),
    Article.find({ status: 'published', publishedAt: { $gte: since } }).select('title slug').lean(),
  ]);

  // ── Emails, by job (bounces from Resend, via Prospect.emailStatus) ──
  const bounced = new Set(prospects.filter((p) => ['bounced', 'undeliverable'].includes(p.emailStatus)).map((p) => String(p._id)));
  const byJob = {};
  const emailed = new Map(); // address → first time the team emailed it
  for (const t of sends) {
    const o = (byJob[t.job] = byJob[t.job] || { job: t.job, label: JOB_LABEL[t.job] || t.job, agent: t.agent, sent: 0, delivered: 0, bounced: 0 });
    const rows = [...(t.input?.emails || []), ...(t.input?.prospects || [])];
    for (const id of (t.result?.sent || []).map(String)) {
      o.sent++;
      if (bounced.has(id)) o.bounced++; else o.delivered++;
      const addr = String(rows.find((e) => String(e.id ?? e.estate) === id)?.email || '').toLowerCase();
      if (addr && !emailed.has(addr)) emailed.set(addr, t.finishedAt || since);
    }
  }
  const total = Object.values(byJob).reduce((n, j) => n + j.sent, 0);

  // ── Demos and sign-ups, and which came from someone the team emailed ──
  const fromEmailed = (email, at) => { const t = emailed.get(String(email || '').toLowerCase()); return Boolean(t && new Date(at) >= new Date(t)); };
  const booked = demos.filter((d) => d.status === 'booked');
  const outcomes = {
    demos: booked.length,
    signups: sites.length,
    fromEmailed: { demos: booked.filter((d) => fromEmailed(d.email, d.createdAt)).length, signups: sites.filter((s) => fromEmailed(s.managerId?.email, s.createdAt)).length },
  };

  // ── Sales ──
  const sales = {
    found: prospects.filter((p) => p.createdAt >= since).length,
    emailed: prospects.filter((p) => p.emailSentAt && p.emailSentAt >= since).length,
    followedUp: prospects.filter((p) => p.followedUpAt && p.followedUpAt >= since).length,
    interested: prospects.filter((p) => p.status === 'interested').length,
    converted: prospects.filter((p) => p.status === 'converted').length,
  };

  // ── Customers ──
  const customers = { checkIns: (byJob.health?.sent || 0) + sends.filter((t) => t.agent === 'ngozi' && t.job === 'send-emails').reduce((n, t) => n + (t.result?.sent?.length || 0), 0), newSites: sites.length };

  // ── Social and content ──
  const posted = posts.filter((p) => p.status === 'posted');
  const social = {
    posted: posted.length, failed: posts.filter((p) => p.status === 'failed').length,
    reactions: posted.reduce((n, p) => n + (p.engagement?.reactions || 0), 0),
    comments: posted.reduce((n, p) => n + (p.engagement?.comments || 0) + (p.instagram?.comments || 0), 0),
    likes: posted.reduce((n, p) => n + (p.instagram?.likes || 0), 0),
  };
  const views = articles.length ? Object.fromEntries((await Visit.aggregate([{ $match: { kind: 'pageview', pathname: { $in: articles.map((a) => `/blog/${a.slug}`) }, timestamp: { $gte: since } } }, { $group: { _id: '$pathname', n: { $sum: 1 } } }])).map((x) => [x._id, x.n])) : {};
  const content = { articles: articles.map((a) => ({ title: a.title, views: views[`/blog/${a.slug}`] || 0, url: `${SITE}/blog/${a.slug}` })), views: Object.values(views).reduce((n, v) => n + v, 0) };

  // ── Speed and reliability, per agent ──
  const agents = {};
  for (const t of tasks) {
    const a = (agents[t.agent] = agents[t.agent] || { done: 0, failed: 0, open: 0, agreedDone: 0, agreedOpen: 0, waits: [], durations: [] });
    if (t.status === 'done') a.done++;
    else if (t.status === 'failed') a.failed++;
    else if (['queued', 'running', 'needs_approval', 'approved'].includes(t.status)) a.open++;
    if (t.source !== 'schedule') {
      if (t.status === 'done') a.agreedDone++;
      else if (['queued', 'running', 'needs_approval'].includes(t.status)) a.agreedOpen++;
      if (t.startedAt) a.waits.push((+t.startedAt - +t.createdAt) / 1000);
    }
    if (t.startedAt && t.finishedAt) a.durations.push((+t.finishedAt - +t.startedAt) / 1000);
  }
  const speed = Object.fromEntries(Object.entries(agents).map(([k, a]) => [k, {
    done: a.done, failed: a.failed, open: a.open, agreedDone: a.agreedDone, agreedOpen: a.agreedOpen,
    successRate: a.done + a.failed ? Math.round((a.done / (a.done + a.failed)) * 100) : null,
    medianStartSec: median(a.waits) != null ? Math.round(median(a.waits)) : null,
    medianRunSec: median(a.durations) != null ? Math.round(median(a.durations)) : null,
  }]));

  return {
    days, since,
    emails: { total, delivered: Object.values(byJob).reduce((n, j) => n + j.delivered, 0), bounced: Object.values(byJob).reduce((n, j) => n + j.bounced, 0), byJob: Object.values(byJob) },
    sales, outcomes, customers, social, content, speed,
  };
}

// The same, as lines for a prompt.
function resultsBrief(r) {
  return [
    `RESULTS OF THE TEAM'S OWN WORK, last ${r.days} days (talk about these outcomes, not activity):`,
    `- Emails sent by the team: ${r.emails.total}, ${r.emails.bounced} bounced. By job: ${r.emails.byJob.map((j) => `${j.label} ${j.sent}`).join('; ') || 'none'}. Opens and clicks are NOT tracked: never quote an open rate or call an email ignored from opens; judge emails by replies, demos and sign-ups.`,
    `- Demos booked: ${r.outcomes.demos} (${r.outcomes.fromEmailed.demos} from people the team emailed); new sites signed up: ${r.outcomes.signups} (${r.outcomes.fromEmailed.signups} from people the team emailed)`,
    `- Sales: ${r.sales.found} prospects found, ${r.sales.emailed} pitched, ${r.sales.followedUp} followed up, ${r.sales.interested} interested, ${r.sales.converted} converted`,
    `- Customers: ${r.customers.checkIns} check-in emails to site managers`,
    `- Social: ${r.social.posted} posts went out (${r.social.failed} failed), ${r.social.reactions} reactions, ${r.social.likes} Instagram likes, ${r.social.comments} comments`,
    `- Articles: ${r.content.articles.length} published, ${r.content.views} views`,
  ].join('\n');
}

module.exports = { results, resultsBrief };
