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
    else if (task.job !== 'health' && isGenericEmail(addr)) flag(e, `${addr.split('@')[0]}@ is a shared inbox: it would only get a generic reply`);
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

Return ONLY JSON: {"verdicts": [{"n": number, "ok": boolean, "why": string (short, only when not ok)}], "note": string (one line on the batch overall)}`, { temperature: 0.2, timeoutMs: 45_000 }).catch(() => null);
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

Return ONLY JSON: {"issues": [string] (empty if it's all fine; each names the piece and the problem)}`, { temperature: 0.2 }).catch(() => null);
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
  let res = null;
  if (isAiConfigured()) {
    const prompt = `${COMPANY}

You are Funmi, AreaConnector's quality lead. ${funmi.expertise}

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
  const made = await handoffs(ctx, res?.actions || [], 'funmi');
  return { summary: res?.headline ? `Daily audit: ${res.headline}` : `Daily audit: graded ${grades.length} agents`, result: { grades, actions: made } };
}

const funmi = {
  key: 'funmi', name: 'Funmi', role: 'Quality lead', color: '#e11d48',
  mission: 'Checks everything the team does: reads every email before it goes out, reviews articles and posts, chases failures, and grades the team every evening.',
  expertise: `How you work: you're a sceptical, fair quality lead. You check claims against the facts and the data, not against what people say they did. You look for the root cause, not the symptom (a failing job, a message that gets no replies, an article nobody reads), and you name the one fix that matters most. You protect the brand: nothing goes out that is wrong, generic, pushy or embarrassing, and nothing goes to the wrong person. You praise what works with evidence, push back on bad ideas even from Michael (politely, with reasons), and you keep the team honest about the goal.`,
  jobs: [
    { key: 'qa-sweep', title: 'Check the last hour\'s work', every: 60, run: sweep },
    { key: 'qa-audit', title: 'Audit the team\'s day', at: ['17:30'], assignable: true, inputs: 'focus (optional: what to look at closely)', run: audit },
  ],
};

module.exports = { funmi, reviewEmails, reviewPublic, listKey, itemKey };
