// Funmi, the quality lead: checks what the rest of the team does.
//   - reviewEmails(): every batch of outgoing emails passes through her
//     before it is sent. On autopilot the clean ones go out and anything she
//     doubts is split off to wait for Michael; without autopilot her notes
//     sit on the batch in admin → AI team.
//   - qa-sweep (hourly): failures, articles and social drafts from the last
//     hour; she only reaches the feed when something is wrong.
//   - qa-audit (17:30): a scorecard for every agent with one fix each, and
//     hands the fixes to the right agent.

const AgentTask = require('../../models/AgentTask');
const Article = require('../../models/Article');
const SocialPost = require('../../models/SocialPost');
const Prospect = require('../../models/Prospect');
const { think, investigate, isAiConfigured, COMPANY, remember } = require('./brain');
const { isGenericEmail, canReceive } = require('../../utils/emailQuality');

const DAY = 864e5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PLACEHOLDER_RE = /\[[^\]]{2,40}\]|\{\{|\}\}|lorem ipsum|\bXXX\b|<name>|insert (name|company)/i;
const realName = (n = '') => /[a-z]{2,}/i.test(n) && !/not applicable|^n\/?a$|unknown|^none$|^info$|^admin$|^contact$/i.test(String(n).trim());
const words = (t = '') => String(t).trim().split(/\s+/).filter(Boolean).length;
const listKey = (input = {}) => (input.prospects ? 'prospects' : 'emails');
const itemKey = (job, e) => String(job === 'health' ? e.estate : e.id);

// ── Email gate ──────────────────────────────────────────────────────
// Returns { pass: [item], hold: [{ item, why }], notes: string }.
async function reviewEmails(task, settings = {}) {
  const key = listKey(task.input);
  const list = task.input?.[key] || [];
  const ignore = new Set((settings.ignoreEmails || []).map((e) => String(e).toLowerCase()));
  const seen = new Set();
  const why = new Map();
  const flag = (e, reason) => { const k = itemKey(task.job, e); if (!why.has(k)) why.set(k, reason); };
  // Customers' own sites often use an office inbox: that's who we write to.
  const toCustomers = task.job === 'health' || (task.job === 'send-emails' && task.agent === 'ngozi');

  // Anyone emailed by the team in the last 30 days (other than this job's own record keeping).
  const addrs = list.map((e) => String(e.email || '').toLowerCase()).filter(Boolean);
  const recent = new Set();
  if (task.job === 'health') {
    const rows = await AgentTask.find({ _id: { $ne: task._id }, agent: 'ngozi', job: 'health', status: 'done', finishedAt: { $gte: new Date(Date.now() - 7 * DAY) } }).select('input result').lean();
    for (const r of rows) for (const e of r.input?.emails || []) if ((r.result?.sent || []).includes(e.estate)) recent.add(String(e.email).toLowerCase());
  } else if (task.job === 'outreach') {
    (await Prospect.find({ email: { $in: addrs }, emailSentAt: { $ne: null } }).select('email').lean()).forEach((p) => recent.add(String(p.email).toLowerCase()));
  }

  const badStatus = new Map((await Prospect.find({ email: { $in: addrs }, emailStatus: { $in: ['no_domain', 'bounced', 'undeliverable', 'sample'] } }).select('email emailStatus').lean()).map((p) => [p.email.toLowerCase(), p.emailStatus]));
  const WHY = { no_domain: 'Their domain doesn\'t receive email', bounced: 'An earlier email to them bounced', undeliverable: 'An earlier email to them never arrived', sample: 'Sample data, not a real person' };
  for (const e of list) {
    const addr = String(e.email || '').toLowerCase();
    if (badStatus.has(addr)) flag(e, WHY[badStatus.get(addr)]);
    if (!EMAIL_RE.test(addr)) flag(e, 'The email address looks invalid');
    else if (ignore.has(addr)) flag(e, 'That is one of our own addresses');
    else if (seen.has(addr)) flag(e, 'Same person twice in this batch');
    else if (recent.has(addr)) flag(e, 'Already emailed recently');
    else if (/\.gov(\.ng)?$/i.test(addr)) flag(e, 'Government address: not part of the plan');
    // Michael (22 Dec 2026): estate wording must never reach a school, hotel,
    // hospital, university or factory.
    else if (e.sector && e.sector !== 'estate' && /\b(estates?|residents?|service charges?|levies|dues)\b/i.test(`${e.subject || ''} ${e.text || ''}`)) flag(e, `Estate wording in an email to a ${e.sector}`);
    // sharedOk: a school/hotel/clinic inbox the head reads, or a company whose
    // head has no published address of their own (agents.js pitchable).
    else if (!toCustomers && isGenericEmail(addr) && !e.sharedOk) flag(e, `${addr.split('@')[0]}@ is a shared inbox: it would only get a generic reply`);
    else if (!(await canReceive(addr))) flag(e, `${addr.split('@')[1]} doesn't receive email: it would bounce`);
    if (task.job === 'outreach' && !realName(e.name)) flag(e, `“${e.name || 'no name'}” isn't a real person's name`);
    if (task.job === 'outreach' && !String(e.company || '').trim()) flag(e, 'No company: the pitch would read oddly');
    if (e.text != null) {
      if (PLACEHOLDER_RE.test(`${e.subject} ${e.text}`)) flag(e, 'Has a placeholder left in it');
      else if (words(e.text) < 25) flag(e, 'Too short to make sense');
      else if (words(e.text) > 220) flag(e, 'Too long for a cold email');
      if (!String(e.subject || '').trim() || String(e.subject).length > 120) flag(e, 'Subject missing or too long');
    }
    seen.add(addr);
  }

  // The written ones (follow-ups, check-ins): Funmi reads them against the facts.
  const written = list.filter((e) => e.text && !why.has(itemKey(task.job, e)));
  let aiNotes = '';
  if (written.length && isAiConfigured()) {
    const res = await think(`${COMPANY}

You are Funmi, AreaConnector's quality lead. Before any email leaves the company you check it. Hold an email ONLY for a real problem: a claim not supported by the product facts above (invented features, prices, customers, numbers or results), the wrong name or company, a promise we can't keep, pushy or fake urgency, an embarrassing mistake, or it would confuse the reader. Minor style is fine: let it through.

Emails (signed later as Michael Orizu, founder):
${written.map((e, i) => `#${i + 1} To ${e.name || e.site} <${e.email}>${e.company ? ` at ${e.company}` : ''}\nSubject: ${e.subject}\n${e.text}`).join('\n\n---\n\n')}

Return ONLY JSON: {"verdicts": [{"n": number, "ok": boolean, "why": string (short, only when not ok)}], "note": string (one line on the batch overall)}`, { temperature: 0.2, timeoutMs: 90_000, smart: true }).catch(() => null);
    for (const v of res?.verdicts || []) {
      const e = written[v.n - 1];
      if (e && v.ok === false) flag(e, String(v.why || 'Funmi wants you to read this one').slice(0, 200));
    }
    aiNotes = res?.note ? String(res.note).slice(0, 300) : '';
  }

  const pass = list.filter((e) => !why.has(itemKey(task.job, e)));
  const hold = list.filter((e) => why.has(itemKey(task.job, e))).map((e) => ({ item: e, why: why.get(itemKey(task.job, e)) }));
  const notes = aiNotes || (hold.length ? `${hold.length} of ${list.length} need a look` : `All ${list.length} look right`);
  return { pass, hold, notes, key };
}

// ── Public words: captions and comment replies ──────────────────────
// { ok, why }. Rules first; the full check also asks Gemini (claims, tone,
// taste). fast: rules only, for comment replies where Ada's prompt already
// carries the rules.
const LINK_RE = /https?:\/\/(?!(www\.)?area-connector\.com)\S+/i;
const PRICE_RE = /₦\s?\d|\bN\d{2,}|naira|\d+\s?%\s?(off|discount)|discount|promo code/i;
async function reviewPublic(text, kind = 'post', { fast = false } = {}) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, why: 'Nothing written' };
  if (PLACEHOLDER_RE.test(t)) return { ok: false, why: 'Has a placeholder left in it' };
  if (LINK_RE.test(t)) return { ok: false, why: 'Links somewhere other than area-connector.com' };
  if (kind === 'reply' && PRICE_RE.test(t)) return { ok: false, why: 'Mentions prices or discounts: you should answer that' };
  if (kind === 'reply' && words(t) > 70) return { ok: false, why: 'Too long for a comment reply' };
  if (fast || !isAiConfigured()) return { ok: true };
  const res = await think(`${COMPANY}

You are Funmi, AreaConnector's quality lead. This ${kind === 'reply' ? 'reply to a comment' : 'social media caption'} is about to go public. Hold it ONLY for a real problem: a claim not supported by the product facts (features, prices, customers, numbers), anything insensitive (tragedy, politics, religion, tribe), mocking people, a promise we can't keep, or an embarrassing error. Style is fine.

"""${t.slice(0, 2500)}"""

Return ONLY JSON: {"ok": boolean, "why": string (short, only when not ok)}`, { temperature: 0.1, timeoutMs: 25_000, thinking: 256 }).catch(() => null);
  return res && res.ok === false ? { ok: false, why: String(res.why || 'Funmi wants you to read it').slice(0, 200) } : { ok: true };
}

// ── Funmi vets every post before it goes out ────────────────────────
// { ok, why, fixable, caption? }. Hard rules first (cheap, certain), then a
// close read. Small slips she corrects herself; a weak or repeated post goes
// back to Ada (fixable); anything risky is held for Michael.
async function vetPost(row) {
  const SocialPost = require('../../models/SocialPost');
  const { similarity } = require('./similar');
  const { HOOK_BANS } = require('./ada');
  const t = String(row.caption || '').trim();
  const base = await reviewPublic(t, 'post', { fast: true });
  if (!base.ok) return { ...base, fixable: true };
  const first = (c) => (String(c || '').split('\n').find((l) => l.trim()) || '').trim();
  if (HOOK_BANS.test(first(t))) return { ok: false, fixable: true, why: `Weak, generic opener ("${first(t).slice(0, 60)}")` };
  if (row.format === 'sector' && row.topic && row.topic !== 'estate') return { ok: false, fixable: false, why: `Off the plan: a ${row.topic} post while we're winning Lagos estates` };
  const recent = await SocialPost.find({ _id: { $ne: row._id }, createdAt: { $gte: new Date(Date.now() - 14 * DAY) }, status: { $in: ['posted', 'posting', 'draft'] } }).select('caption').lean();
  const sameHook = recent.find((r) => similarity(first(r.caption), first(t)) >= 0.6);
  if (sameHook) return { ok: false, fixable: true, why: `Opens like a recent post ("${first(sameHook.caption).slice(0, 60)}")` };
  const sameBody = recent.find((r) => similarity(r.caption, t) >= 0.7);
  if (sameBody) return { ok: false, fixable: true, why: 'Nearly the same as a post from the last two weeks' };
  if (!isAiConfigured()) return { ok: true };
  // Read it exactly as Instagram shows it (links become "link in bio").
  const shown = require('../social/instagram').instagramCaption(t);
  const res = await think(`${COMPANY}

You are Funmi, AreaConnector's quality lead, and nothing goes on Instagram without your sign-off. Michael holds you responsible for every post. Read this caption exactly as followers will see it, like a sharp editor:

"""${shown.slice(0, 2500)}"""

(A question that invites comments plus "link in bio" is the normal pattern, not two competing calls to action.)
Check: spelling and grammar (every word); claims not backed by the product (invented features, numbers, customers, prices); anything insensitive (tragedy, politics, religion, tribe) or mocking; does line 1 actually stop the scroll for a Lagos estate manager or resident; is there one clear next step.
- If the only problems are small slips (typos, grammar, punctuation), fix them yourself and return the corrected caption with ok true.
- If it's dull, generic, salesy or has no clear next step, return ok false, fixable true, and say exactly what to change.
- If it's risky or makes an unsupported claim, return ok false, fixable false.
Return ONLY JSON: {"ok": boolean, "fixable": boolean, "why": string (when not ok), "corrected": string|null (the full caption with slips fixed, links and hashtags kept)}`, { temperature: 0.1, timeoutMs: 40_000, smart: true }).catch(() => null);
  if (!res) return { ok: true }; // she couldn't read it: the hard rules passed
  // Her corrections are applied to the caption we store (links kept), only
  // when she fixed slips in the version that still has its link.
  if (res.ok) return { ok: true, caption: res.corrected && /https?:\/\//.test(res.corrected) === /https?:\/\//.test(t) && res.corrected.length > t.length * 0.6 ? String(res.corrected) : undefined };
  return { ok: false, fixable: res.fixable !== false, why: String(res.why || 'Funmi wants another look').slice(0, 200) };
}

// ── Jobs ────────────────────────────────────────────────────────────
async function sweep(ctx) {
  const since = new Date(+ctx.now - 65 * 6e4);
  const [failed, articles, posts] = await Promise.all([
    AgentTask.find({ status: 'failed', finishedAt: { $gte: since }, agent: { $ne: 'funmi' } }).select('agent title error').lean(),
    Article.find({ publishedAt: { $gte: since }, status: 'published' }).select('title excerpt body sector slug').lean(),
    SocialPost.find({ createdAt: { $gte: since }, editedBy: /AI team/ }).select('caption format').lean(),
  ]);
  const issues = [];
  for (const f of failed) issues.push(`${f.agent}: “${f.title}” failed (${String(f.error || '').slice(0, 120)})`);
  // Same job failing again and again is worth shouting about.
  const repeat = await AgentTask.aggregate([{ $match: { status: 'failed', finishedAt: { $gte: new Date(+ctx.now - DAY) } } }, { $group: { _id: { a: '$agent', j: '$job' }, n: { $sum: 1 } } }, { $match: { n: { $gte: 3 } } }]);
  for (const r of repeat) ctx.log('alert', `${r._id.a}'s “${r._id.j}” has failed ${r.n} times in 24 h. Someone needs to look at it`);

  for (const a of articles) {
    const len = (a.body || []).reduce((n, b) => n + words(b.text) + (b.items || []).reduce((m, x) => m + words(x), 0), 0);
    if (len < 600) issues.push(`Article “${a.title}” is only ${len} words: thin for Google`);
    if (a.sector !== 'estate') issues.push(`Article “${a.title}” is for ${a.sector}, but the plan says estates first`);
  }
  if (isAiConfigured() && (articles.length || posts.length)) {
    const res = await think(`${COMPANY}

You are Funmi, the quality lead. Check this new work for real problems only: claims not in the product facts, invented numbers or customers, wrong audience (the plan is Lagos estates), embarrassing errors, broken or missing calls to action.
${articles.map((a) => `ARTICLE “${a.title}”: ${a.excerpt}\n${(a.body || []).slice(0, 14).map((b) => b.text || (b.items || []).join('; ')).join('\n').slice(0, 2500)}`).join('\n\n')}
${posts.map((p, i) => `SOCIAL POST ${i + 1} (${p.format}): ${String(p.caption || '').slice(0, 600)}`).join('\n\n')}

Return ONLY JSON: {"issues": [string] (empty if it's all fine; each names the piece and the problem)}`, { temperature: 0.2, smart: true }).catch(() => null);
    issues.push(...(res?.issues || []).map((x) => String(x).slice(0, 240)));
  }
  issues.slice(0, 6).forEach((t) => ctx.log('alert', t));
  const checked = failed.length + articles.length + posts.length;
  return { summary: issues.length ? `Checked ${checked} pieces of work: ${issues.length} issue${issues.length === 1 ? '' : 's'} flagged` : `Checked ${checked} pieces of work: all clear`, result: { issues } };
}

async function audit(ctx, input = {}) {
  const { AGENTS, assignableList, handoffs } = require('./agents');
  const since = new Date(+ctx.now - DAY);
  const tasks = await AgentTask.find({ updatedAt: { $gte: since }, agent: { $ne: 'funmi' } }).select('agent job title status summary error decidedBy').lean();
  const by = (k) => tasks.filter((t) => t.agent === k);
  const facts = AGENTS.filter((a) => a.key !== 'funmi').map((a) => {
    const mine = by(a.key);
    return `## ${a.name} (${a.role})\nDone: ${mine.filter((t) => t.status === 'done').map((t) => t.summary).slice(0, 10).join(' | ') || 'nothing'}\nFailed: ${mine.filter((t) => t.status === 'failed').map((t) => `${t.title}: ${t.error}`).slice(0, 5).join(' | ') || 'none'}\nWaiting for Michael: ${mine.filter((t) => t.status === 'needs_approval').length}`;
  }).join('\n\n');
  const m = await ctx.metrics();
  // Yesterday's fixes: did anyone actually do them?
  const prev = await AgentTask.findOne({ agent: 'funmi', job: 'qa-audit', status: 'done', finishedAt: { $lt: new Date(+ctx.now - 2 * 36e5) } }).sort({ finishedAt: -1 }).select('result finishedAt').lean();
  const prevFixes = (prev?.result?.grades || []).filter((g) => g.fix).map((g) => `- ${AGENTS.find((a) => a.key === g.agent)?.name || g.agent} (was ${g.grade}): ${g.fix}`).join('\n');
  let res = null;
  if (isAiConfigured()) {
    const prompt = `${COMPANY}

You are Funmi, AreaConnector's quality lead. ${funmi.expertise}
A grade nobody acts on is worthless: you are judged on whether the team actually gets better.${prevFixes ? `

The fixes you set last time (${new Date(prev.finishedAt).toISOString().slice(0, 10)}). Check each one with the tools first: was it done? Someone who ignored a fix again gets an E and you say so plainly.
${prevFixes}` : ''}

Audit the team's last 24 hours honestly and thoroughly. Don't trust the summaries: use the tools to check the real work (emails sent and held, replies in the pipeline, article views, post engagement, failures). is each agent's work correct, on THE PLAN, and actually moving the goal (25 paying Lagos estates)? Name what is wrong, not just what was done.${input.focus ? ` Michael asked you to look closely at: ${input.focus}.` : ''}

Numbers: ${require('./metrics').brief(m)}

${facts}

Give every agent a grade (A–E) and one concrete fix. Where a fix is a job, add it as an action from this list only (0–3 actions):
${assignableList()}

Also list lasting lessons the team should remember from today (0–3, each a self-contained rule, e.g. "Pitches to security companies get no replies; lead with guard accountability instead"), with the agent it applies to.

Return ONLY JSON: {"headline": string, "grades": [{"agent": string, "grade": string, "note": string, "fix": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object}], "lessons": [{"text": string, "agent": string}]}`;
    res = (await investigate(prompt, { temperature: 0.3, timeoutMs: 150_000, rounds: 5 }).catch(() => null))?.answer
      || await think(prompt, { temperature: 0.3, smart: true }).catch(() => null);
    if (res?.lessons?.length) await remember(res.lessons.map((l) => ({ text: l.text, agent: AGENTS.some((a) => a.key === l.agent) ? l.agent : null })), 'funmi').catch(() => {});
  }
  const grades = (res?.grades || []).filter((g) => AGENTS.some((a) => a.key === g.agent));
  if (!grades.length) {
    for (const a of AGENTS.filter((x) => x.key !== 'funmi')) {
      const mine = by(a.key), bad = mine.filter((t) => t.status === 'failed').length;
      grades.push({ agent: a.key, grade: bad > 2 ? 'D' : bad ? 'C' : mine.length ? 'B' : 'C', note: `${mine.filter((t) => t.status === 'done').length} done, ${bad} failed`, fix: bad ? 'Fix the failing job first' : 'Keep going' });
    }
  }
  grades.forEach((g) => ctx.log(['D', 'E'].includes(g.grade) ? 'alert' : 'insight', `Audit · ${AGENTS.find((a) => a.key === g.agent).name}: ${g.grade}. ${g.note}${g.fix ? ` Fix: ${g.fix}` : ''}`));
  // Every D or E becomes work: the fix is logged as a task for that agent
  // (they report to Bayo when it's done), and Bayo hears about it.
  const fixes = grades.filter((g) => ['D', 'E'].includes(g.grade) && g.fix && g.agent !== 'funmi')
    .map((g) => ({ agent: g.agent, job: 'agreed-task', title: `Fix from Funmi's audit (${g.grade}): ${g.fix}`.slice(0, 200), input: { brief: `Funmi graded your last 24 hours ${g.grade}: ${g.note} Fix: ${g.fix} Do the fix now, show the evidence, and say what you changed so it doesn't happen again.` } }));
  const made = await handoffs(ctx, [...(res?.actions || []), ...fixes], 'funmi');
  if (fixes.length) await require('./runner').log('bayo', 'alert', `Funmi's audit: ${fixes.map((f) => `${AGENTS.find((a) => a.key === f.agent).name} ${grades.find((g) => g.agent === f.agent).grade}`).join(', ')}. Fix tasks are logged; I'm holding each of them to it.`);
  await require('./brain').consolidate().catch(() => {}); // keep the rulebook short and current
  return { summary: res?.headline ? `Daily audit: ${res.headline}` : `Daily audit: graded ${grades.length} agents`, result: { grades, actions: made } };
}

const funmi = {
  key: 'funmi', name: 'Funmi', role: 'Quality lead', color: '#e11d48',
  mission: 'Checks everything the team does: reads every email before it goes out, reviews articles and posts, chases failures, and grades the team every evening.',
  expertise: `How you work: you're a sceptical, fair quality lead. You check claims against the facts and the data, not against what people say they did. You look for the root cause, not the symptom (a failing job, a message that gets no replies, an article nobody reads), and you name the one fix that matters most. You protect the brand: nothing goes out that is wrong, generic, pushy or embarrassing, and nothing goes to the wrong person. You praise what works with evidence, push back on bad ideas even from Michael (politely, with reasons), and you keep the team honest about the goal.`,
  jobs: [
    { key: 'qa-sweep', title: 'Check the last hour\'s work', every: 60, run: sweep,
      // Only when someone else finished work in the last hour.
      when: (now) => AgentTask.exists({ agent: { $ne: 'funmi' }, status: { $in: ['done', 'approved'] }, finishedAt: { $gte: new Date(+now - 36e5) }, job: { $nin: ['check-deliveries', 'lead-sweep', 'own-addresses', 'standing', 'chase', 'pulse'] } }) },
    { key: 'qa-audit', title: 'Audit the team\'s day', at: ['17:30'], assignable: true, inputs: 'focus (optional: what to look at closely)', run: audit },
  ],
};

module.exports = { funmi, reviewEmails, reviewPublic, vetPost, listKey, itemKey };
