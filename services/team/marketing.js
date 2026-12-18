// Chidi, marketing manager: supervises Ada (social) and lines her work up
// with Kemi's content and the goal. Twice a day he reviews what Ada posted
// (what got engagement, what failed, what Funmi held) and what's queued,
// grades it, and sets her direction: the brief below, which Ada reads every
// time she writes a caption or picks a trend, plus concrete posts for her to
// make. Once a week he sets the week's themes for Ada and Kemi, and at 09:00
// and 14:00 he briefs Ada and Kemi and chases what they owe (briefTeam).

const SocialPost = require('../../models/SocialPost');
const Article = require('../../models/Article');
const AgentTask = require('../../models/AgentTask');
const AppConfig = require('../../models/AppConfig');
const { think, isAiConfigured, COMPANY } = require('./brain');
const M = require('./metrics');

const DAY = 864e5;
const BRIEF_KEY = 'team.marketing.brief';
const getCfg = async (key, def) => (await AppConfig.findOne({ key }).lean())?.value ?? def;
const setCfg = (key, value) => AppConfig.updateOne({ key }, { $set: { value } }, { upsert: true });
const firstLine = (c) => String(c || '').split('\n').find((l) => l.trim()) || '';
const score = (r) => (r.engagement?.reactions || 0) + (r.instagram?.likes || 0) + 3 * ((r.engagement?.comments || 0) + (r.instagram?.comments || 0));

// Chidi's current direction, for Ada's prompts.
async function briefText() {
  const b = await getCfg(BRIEF_KEY, null).catch(() => null);
  if (!b) return '';
  return `YOUR MARKETING MANAGER'S DIRECTION (Chidi, ${new Date(b.at).toISOString().slice(0, 10)}; follow it):
${b.focus ? `- Focus: ${b.focus}\n` : ''}${(b.angles || []).map((x) => `- Angle that works: ${x}`).join('\n')}
${(b.avoid || []).map((x) => `- Avoid: ${x}`).join('\n')}${b.week ? `\n- This week's themes: ${b.week}` : ''}\n\n`;
}

async function socialFacts(now) {
  const [posted, queued, held] = await Promise.all([
    SocialPost.find({ status: { $in: ['posted', 'failed'] }, updatedAt: { $gte: new Date(+now - 3 * DAY) } }).sort({ updatedAt: -1 }).limit(20)
      .select('format topic postAs caption status error engagement updatedAt instagram.likes instagram.comments instagram.status instagram.error postedAt').lean(),
    SocialPost.find({ status: 'draft', scheduledFor: { $gte: now, $lte: new Date(+now + 30 * 36e5) } }).sort({ scheduledFor: 1 }).limit(12)
      .select('format topic postAs caption scheduledFor note').lean(),
    SocialPost.find({ status: 'draft', note: /funmi|held/i, updatedAt: { $gte: new Date(+now - 2 * DAY) } }).limit(6).select('caption note').lean(),
  ]);
  // A failure that later posts got past is history, not a live problem.
  const lastFail = posted.find((r) => r.status === 'failed');
  const okSince = lastFail ? posted.filter((r) => r.status === 'posted' && new Date(r.postedAt || 0) > new Date(lastFail.postedAt || lastFail.updatedAt || 0)).length : 0;
  const line = (r) => `${r.postAs === 'video' ? 'Reel' : 'Picture'} ${r.format}${r.topic ? `:${r.topic}` : ''} "${firstLine(r.caption).slice(0, 90)}"`;
  return `Posted or failed in the last 3 days (newest first, score = likes + reactions + 3×comments):
${posted.map((r) => `- ${line(r)} → ${r.status === 'failed' ? `FAILED: ${String(r.error || '').slice(0, 100)}` : `score ${score(r)}${r.instagram?.status === 'failed' ? ` (Instagram failed: ${String(r.instagram.error || '').slice(0, 80)})` : ''}`}`).join('\n') || '- nothing'}

${lastFail ? (okSince ? `NOTE: ${okSince} post${okSince === 1 ? ' has' : 's have'} gone out fine since the last failure, so those failures are FIXED (old problem, not a reason to stop or purge anything).` : 'NOTE: the most recent post failed, so the failure may still be live: flag it to Michael.') : ''}

Queued for the next 30 h:
${queued.map((r) => `- ${new Date(r.scheduledFor).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' })} ${line(r)}`).join('\n') || '- nothing queued'}

Held by Funmi lately: ${held.map((r) => `"${firstLine(r.caption).slice(0, 60)}" (${String(r.note).slice(0, 80)})`).join(' | ') || 'nothing'}`;
}

// Twice a day: review Ada's work, grade it, set her direction, hand her posts.
async function review(ctx, input = {}) {
  if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
  const { byKey, assignableList, handoffs } = require('./agents');
  const prev = await getCfg(BRIEF_KEY, null);
  const r = await think(`${COMPANY}

You are Chidi, AreaConnector's marketing manager. ${chidi.expertise}
You supervise Ada (social media manager): ${byKey.ada.expertise}

Live numbers:
${M.brief(await ctx.metrics())}

${await socialFacts(ctx.now)}

Your last direction to Ada: ${prev ? JSON.stringify({ focus: prev.focus, angles: prev.angles, avoid: prev.avoid }) : 'none yet'}
${input.focus ? `Michael asked you to look at: ${input.focus}\n` : ''}
Review Ada's work like a demanding but fair marketing manager:
1. Grade her last 3 days A–E against the goal (Lagos estate managers seeing us and booking demos), with the evidence: which posts worked and why, which flopped or failed and why.
2. Did she follow your last direction? Say so plainly.
3. Set her direction for the next half-day: one focus, 2–3 angles that are working or worth testing, 2–3 things to stop.
4. Give her 0–2 concrete posts to make now (only if the queue is thin or off-target), using only these jobs:
${assignableList().split('\n').filter((l) => /agent "ada"/.test(l)).join('\n')}
5. If something needs Kemi (an article to turn into posts) or Bayo, say who and what as an action too (their jobs: ${assignableList().split('\n').filter((l) => /agent "(kemi|bayo)"/.test(l)).map((l) => l.match(/job "([^"]+)"/)?.[1] && `${l.match(/agent "([^"]+)"/)[1]}:${l.match(/job "([^"]+)"/)[1]}`).filter(Boolean).join(', ')}).
Never invent numbers; if engagement data is thin, say so and judge on craft.
You direct WHAT Ada posts, never WHETHER: you can't pause or purge social (only Michael can) and you don't redo fixed problems. Judge her on the posts that went out since anything was fixed.

Return ONLY JSON: {"grade": "A"|"B"|"C"|"D"|"E", "verdict": string (one line for Michael), "followed": boolean, "focus": string, "angles": [string], "avoid": [string], "actions": [{"agent": string, "job": string, "title": string, "input": object}]}`, { temperature: 0.5, smart: true, timeoutMs: 90_000 }).catch(() => null);
  if (!r?.verdict) return { summary: 'Couldn\'t review Ada\'s work this time; I\'ll try at the next review' };
  const brief = { focus: String(r.focus || '').slice(0, 200), angles: (r.angles || []).slice(0, 3).map((x) => String(x).slice(0, 160)), avoid: (r.avoid || []).slice(0, 3).map((x) => String(x).slice(0, 160)), week: prev?.week || '', weekAt: prev?.weekAt || null, grade: r.grade, at: ctx.now };
  await setCfg(BRIEF_KEY, brief);
  const moves = (Array.isArray(r.actions) ? r.actions : []).filter((m) => ['ada', 'kemi', 'bayo'].includes(m?.agent)).slice(0, 3)
    .map((m) => ({ ...m, input: { ...(m.input && typeof m.input === 'object' ? m.input : {}), depth: 1, ...(m.job === 'agreed-task' && !m.input?.brief ? { brief: `${m.title} (from Chidi, your marketing manager)` } : {}) } }));
  const made = await handoffs(ctx, moves, 'chidi');
  await ctx.log('insight', `Ada's work: ${r.grade}. ${r.verdict}`.slice(0, 600));
  await ctx.log('handoff', `Ada, your direction: ${brief.focus}${brief.avoid.length ? `. Stop: ${brief.avoid.join('; ')}` : ''}`.slice(0, 600));
  return { summary: `Graded Ada ${r.grade}: ${String(r.verdict).slice(0, 220)}${made.length ? ` → ${made.length} task${made.length === 1 ? '' : 's'} handed out` : ''}`, result: { ...brief, followed: r.followed, moves: made, report: `Grade ${r.grade}. ${r.verdict}\nFocus: ${brief.focus}\nAngles: ${brief.angles.join('; ')}\nStop: ${brief.avoid.join('; ')}` } };
}

// 09:00 and 14:00: make sure today's social and content deliver the plan and
// that whatever Ada and Kemi promised gets done. 0–3 real jobs for them.
async function briefTeam(ctx, input = {}) {
  if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
  const { byKey, assignableList, handoffs, settle, vet } = require('./agents');
  const since = new Date(+ctx.now - DAY);
  const [tasks, posts, articles] = await Promise.all([
    AgentTask.find({ agent: { $in: ['ada', 'kemi'] }, source: { $ne: 'schedule' }, createdAt: { $gte: new Date(+ctx.now - 2 * DAY) } }).sort({ createdAt: -1 }).limit(20).select('agent job title status summary error').lean(),
    SocialPost.find({ $or: [{ status: 'posted', postedAt: { $gte: since } }, { status: 'draft', scheduledFor: { $gte: ctx.now, $lte: new Date(+ctx.now + DAY) } }] }).sort({ scheduledFor: 1 }).select('status format topic postAs idea.headline scheduledFor postedAt').lean(),
    Article.find({ status: 'published', publishedAt: { $gte: since } }).select('title').lean(),
  ]);
  const plan = await getCfg(BRIEF_KEY, {});
  const when = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const r = await think(`${COMPANY}

You are Chidi, AreaConnector's marketing manager. ${chidi.expertise}
You run Ada (social) and Kemi (content). It is ${when(ctx.now)} in Lagos. Make sure today's social and content actually deliver this week's plan, and that anything they promised gets done.
This week's plan and your direction: ${JSON.stringify(plan || {}).slice(0, 1200)}
${input.focus ? `Michael's focus: ${input.focus}\n` : ''}Their tasks (last 48 h, agreed in meetings or handed to them):
${tasks.map((t) => `- ${t.agent} ${t.job} [${t.status}]: ${t.title} → ${String(t.summary || t.error || '').slice(0, 140)}`).join('\n') || '- none'}
Social: posted in the last 24 h ${posts.filter((p) => p.status === 'posted').length}; lined up for the next 24 h: ${posts.filter((p) => p.status === 'draft').map((p) => `${when(p.scheduledFor)} ${p.postAs === 'video' ? 'Reel' : 'picture'} ${p.format}${p.idea?.headline ? ` (${String(p.idea.headline).slice(0, 60)})` : p.topic ? ` (${p.topic})` : ''}`).join(', ') || 'nothing'}
Articles published in the last 24 h: ${articles.map((a) => a.title).join('; ') || 'none'}

Give Ada and Kemi 0–3 concrete jobs that close the gaps (a promise not kept, the plan's angles not yet on social or the blog, a thin schedule). Only real jobs, with full inputs; never a repeat of what's open:
${assignableList().split('\n').filter((l) => /agent "(ada|kemi)"/.test(l) && !/job "agreed-task"/.test(l)).join('\n')}
Return ONLY JSON: {"note": string (one line: how they're doing), "actions": [{"agent": "ada"|"kemi", "job": string, "title": string, "input": object}]}`, { temperature: 0.4, smart: true, timeoutMs: 100_000 }).catch(() => null);
  const note = vet(r?.note);
  if (!note) return { summary: 'Team checked; nothing new to add' };
  const moves = settle((Array.isArray(r.actions) ? r.actions : []).filter((m) => ['ada', 'kemi'].includes(m?.agent) && m.job !== 'agreed-task'), 0, 3);
  const made = await handoffs(ctx, moves, 'chidi');
  await ctx.log('insight', `Team check: ${note}`.slice(0, 600));
  return { summary: `${note}${made.length ? ` → asked ${made.map((x) => `${byKey[x.agent]?.name} to ${x.job}`).join(', ')}` : ''}`.slice(0, 600), result: { started: made } };
}

// Once a week (or when asked): the week's themes for Ada and Kemi.
async function weekPlan(ctx, input = {}) {
  if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
  const prev = await getCfg(BRIEF_KEY, {}) || {};
  if (!input.force && !input.brief && prev.weekAt && +ctx.now - new Date(prev.weekAt) < 6 * DAY) return { summary: `This week's themes are set: ${prev.week}` };
  const { byKey } = require('./agents');
  const r = await think(`${COMPANY}

You are Chidi, AreaConnector's marketing manager. ${chidi.expertise}
Plan the next 7 days of marketing for Ada (social: ${byKey.ada.mission}) and Kemi (content: ${byKey.kemi.mission}).

Live numbers:
${M.brief(await ctx.metrics())}

${await socialFacts(ctx.now)}
${input.brief ? `\nMichael's ask: ${input.brief}\n` : ''}
Pick 2–3 themes for the week that Lagos estate managers care about now (season, news, pain points), each with how Ada and Kemi each play it, so social and articles push the same message and lead to a demo or trial. Specific, not generic.
Return ONLY JSON: {"week": string (the themes in one or two sentences), "ada": string (what Ada posts this week), "kemi": string (what Kemi writes this week)}`, { temperature: 0.7, smart: true, timeoutMs: 90_000 }).catch(() => null);
  if (!r?.week) return { summary: 'Couldn\'t plan the week this time' };
  await setCfg(BRIEF_KEY, { ...prev, week: `${r.week} Ada: ${r.ada || ''} Kemi: ${r.kemi || ''}`.slice(0, 700), weekAt: ctx.now, at: prev.at || ctx.now });
  await ctx.log('insight', `This week's marketing themes: ${r.week}`.slice(0, 600));
  return { summary: `Set the week's themes: ${String(r.week).slice(0, 250)}`, result: { report: `Themes: ${r.week}\nAda: ${r.ada}\nKemi: ${r.kemi}` } };
}

const chidi = {
  key: 'chidi', name: 'Chidi', role: 'Marketing manager', color: '#6366f1',
  expertise: `How you work: you're a hands-on B2B marketing manager who has built brands in Lagos. You manage by outcomes: reach among Lagos estate managers, saves, shares, comments, link clicks, and demos that came from social. You know the difference between content that entertains residents and content that makes an estate manager or facility manager book a demo, and you push Ada towards the second without losing the personality. You spot a winning angle early and tell her to double down; you kill formats that don't work, fast. You make social and content tell one story each week (Kemi's article becomes Ada's Reel and carousel). You give clear, specific direction with examples, never vague notes, and you praise good work with evidence.`,
  mission: 'Runs Ada (social) and Kemi (content): briefs them at 09:00 and chases what they promised at 14:00, reviews every post\'s results twice a day, grades Ada, sets the week\'s themes, and lines social up with Kemi\'s articles so marketing books demos.',
  jobs: [
    { key: 'ada-review', title: 'Review Ada\'s posts and set her direction', at: ['09:30', '16:30'], assignable: true, inputs: 'focus (optional: what to look at closely)', run: review },
    { key: 'brief-team', title: 'Brief Ada and Kemi and chase what they owe', at: ['09:00', '14:00'], assignable: true, inputs: 'focus (optional)', run: briefTeam },
    { key: 'week-plan', title: 'Set the week\'s marketing themes', at: ['08:15'], assignable: true, inputs: 'brief (optional: what Michael wants the week to be about)', run: weekPlan },
  ],
};

module.exports = { chidi, briefText, BRIEF_KEY };
