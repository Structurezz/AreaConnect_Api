// The live standup call: Michael joins a call with the whole AI team, the
// team gives its round (Bayo chairs, Funmi says what she caught), then
// Michael asks anything, to everyone or to one agent, and they answer in
// character from the real numbers and the last 24 hours of work. Anything
// they offer to do becomes a proposal on the call: Michael starts or skips
// it, and whatever is left starts when the call ends.

const TeamCall = require('../../models/TeamCall');
const AgentActivity = require('../../models/AgentActivity');
const AgentTask = require('../../models/AgentTask');
const { AGENTS, byKey, assignableList, handoffs, findJob } = require('./agents');
const { think, investigate, isAiConfigured, COMPANY, remember } = require('./brain');
const M = require('./metrics');

const keys = AGENTS.map((a) => a.key);
const cleanLines = (lines) => (Array.isArray(lines) ? lines : [])
  .filter((l) => byKey[l?.agent] && l.text)
  .map((l) => ({ agent: l.agent, text: String(l.text).replace(/\s+/g, ' ').trim().slice(0, 700), at: new Date() }));
const cleanActions = (acts, by) => (Array.isArray(acts) ? acts : [])
  .filter((a) => findJob(a?.agent, a?.job)?.assignable && a.title)
  .slice(0, 4)
  .map((a) => ({ agent: a.agent, job: a.job, title: String(a.title).slice(0, 200), input: a.input && typeof a.input === 'object' ? a.input : {}, by: byKey[a.by] ? a.by : by || a.agent }));

// What the team knows walking into the call. Built once and reused for a
// few minutes, so each answer doesn't wait on the database.
const BRIEF_TTL = 4 * 6e4;
let briefCache = { at: 0, text: '' };
async function briefing(now = new Date()) {
  if (Date.now() - briefCache.at < BRIEF_TTL && briefCache.text) return briefCache.text;
  briefCache = { at: Date.now(), text: await buildBriefing(now) };
  return briefCache.text;
}
// The facts the call asks about most, looked up ahead so most answers need
// no tool round trip.
async function dataPack() {
  const T = require('./tools');
  const [p, emails, arts, social, demos, cust] = await Promise.all(['prospects', 'emails_sent', 'articles', 'social_posts', 'demos', 'customers'].map((n) => T.call(n, n === 'prospects' ? { limit: 1 } : {})));
  const j = (o) => JSON.stringify(o);
  return `Data already looked up (use it; only use a tool for something more specific):
- Pipeline: ${p.total} prospects; by status ${j(p.byStatus)}; by type ${j(p.byType)}; by city ${j(p.byCity)}
- Emails in 7 days by agent:job: ${j(emails)}
- Articles (recent, with 30-day views): ${j((arts.recent || []).slice(0, 8))}; best 30 days: ${j(arts.top)}
- Social, 7 days: ${social.posted} posted, ${social.failed} failed; best: ${j((social.posts || []).slice(0, 5).map((x) => ({ format: x.format, as: x.as, engagement: x.engagement })))}
- Demos: ${j((Array.isArray(demos) ? demos : []).slice(-8))}
- Customers: ${cust.total}; ${j((cust.rows || []).slice(0, 12).map((c) => `${c.name} ${c.status}${c.activeThisWeek ? ' active' : ' quiet'}`))}`;
}
async function buildBriefing(now) {
  const { lastDay, factsFor, instructions } = require('./meetings');
  const [m, work, asks, waiting, qa] = await Promise.all([
    M.snapshot(now), lastDay(now), instructions(now),
    AgentTask.find({ status: 'needs_approval' }).select('agent summary').limit(10).lean(),
    AgentActivity.find({ agent: 'funmi', kind: { $in: ['alert', 'insight'] }, at: { $gte: new Date(+now - 864e5) } }).sort({ at: -1 }).limit(8).lean(),
  ]);
  const team = AGENTS.map((a) => `- "${a.key}": ${a.name}, ${a.role}. ${a.mission}\n  ${a.expertise || ''}`).join('\n');
  const pack = await dataPack().catch(() => '');
  return `The team on the call:
${team}

Live numbers:
${M.brief(m)}

Each agent's last 24 hours:
${factsFor(work)}

Waiting for Michael's OK: ${waiting.map((t) => `${byKey[t.agent]?.name}: ${t.summary}`).join(' | ') || 'nothing'}
What Funmi (quality) flagged in 24 h: ${qa.map((r) => r.text).join(' | ') || 'nothing'}
${asks ? `Michael's recent instructions:\n${asks}` : ''}

${pack}`;
}

const VOICE = 'It is a live voice call, so every line is spoken: short (1–3 sentences, under 55 words), first person, natural, warm Lagos professional, specific, no lists or markdown. Real numbers only; if someone doesn\'t know, they say so and how they\'ll find out. Never invent customers, results or numbers.';
const ACTIONS = () => `When someone commits to doing something concrete, add it as an action using only these jobs (else leave actions empty):\n${assignableList()}`;
const say = (lines) => lines.map((l) => `${l.agent === 'you' ? 'Michael' : byKey[l.agent]?.name || l.agent}: ${l.text}`).join('\n');

async function start(who) {
  const brief = await briefing();
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

Michael, the founder, has just joined the AI team's standup call. ${VOICE}
Write the opening round: Bayo welcomes Michael and gives the headline numbers against the goal; then Ada, Tunde, Kemi and Ngozi each give their update (done, next, blocker); Funmi, the quality lead, says honestly what she checked, what she held back or doubts; Bayo closes the round by handing over to Michael for questions. 7–9 lines.

${brief}

${ACTIONS()}

Make it insightful, not a status read-out: each agent says what the numbers MEAN for the goal, what they're changing because of it, and what they need. Bayo names the single biggest bottleneck.

Return ONLY JSON: {"lines": [{"agent": "${keys.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`, { temperature: 0.8, timeoutMs: 40_000, thinking: 2048 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines);
  if (!lines.length) {
    const m = await M.snapshot();
    lines = [
      { agent: 'bayo', text: `Welcome, Michael. We're at ${m.goal.payingLagos} of ${m.goal.target} paying Lagos estates with ${m.goal.daysLeft} days left. ${m.site.visitors7} visitors this week, ${m.demos.upcoming} demos ahead.` },
      ...AGENTS.filter((a) => !['bayo'].includes(a.key)).map((a) => ({ agent: a.key, text: `${a.mission} Ask me anything about it.` })),
      { agent: 'bayo', text: 'Over to you, Michael. What would you like to know?' },
    ].map((l) => ({ ...l, at: new Date() }));
  }
  const call = await TeamCall.create({ startedBy: who, transcript: lines, proposals: cleanActions(r?.actions), ai: Boolean(r) });
  return call;
}

const replyPrompt = (transcript, mine, addressed, brief) => {
  return `${COMPANY}

You are the AI team on a live standup call with Michael, the founder. ${VOICE}

${brief}

The call so far:
${say(transcript.slice(-30))}

Michael just said ${addressed === 'team' ? 'to everyone' : `to ${byKey[addressed].name}`}: "${mine.text}"

Think like the expert you are before you speak: check the real data for anything factual (who, how many, which, why), reason about cause and effect, and give a specific, useful answer with a recommendation, not a generic one. If Michael's idea is weak, say so and offer a better one.

Answer as the call would: ${addressed === 'team' ? 'the one to three agents it concerns answer, most relevant first' : `${byKey[addressed].name} answers first; another agent only chips in if they really add something`}. Bayo steers when it's about priorities or the goal. Funmi speaks up whenever accuracy, risk or quality is involved, and pushes back if something is a bad idea. Agents may respond to each other. If Michael asks for something done, the right agent confirms what they'll do and when. 1–4 lines in total.

${ACTIONS()}

Return ONLY JSON: {"lines": [{"agent": "${keys.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`;
};

async function reply(id, text, to = 'team') {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const addressed = byKey[to] ? to : 'team';
  const mine = { agent: 'you', to: addressed, text: String(text).trim().slice(0, 1000), at: new Date() };
  call.transcript.push(mine);
  let r = null;
  let checked = [];
  if (isAiConfigured()) {
    const prompt = replyPrompt(call.transcript, mine, addressed, await briefing());
    // A call has to feel live: the fast model with a little thinking, the
    // data already in the briefing, tools only for something more specific.
    const inv = await investigate(prompt, { temperature: 0.6, timeoutMs: 35_000, smart: false, rounds: 2, thinking: 1024 }).catch((err) => { console.warn('[team call] investigate failed:', err.message); return null; });
    r = inv?.answer || await think(prompt, { temperature: 0.7, timeoutMs: 25_000, thinking: 512 }).catch(() => null);
    checked = (inv?.lookups || []).map((l) => `${l.name}${l.args && Object.keys(l.args).length ? ` (${Object.entries(l.args).map(([k, v]) => `${k}: ${v}`).join(', ')})` : ''}`);
  }
  let lines = cleanLines(r?.lines);
  if (!lines.length) {
    const a = byKey[addressed] || byKey.bayo;
    lines = [{ agent: a.key, text: isAiConfigured() ? 'Sorry Michael, I lost you for a second there. Could you say that again?' : `I can't think out loud right now (Gemini is off), but I've noted it and we'll pick it up at the next standup.`, at: new Date() }];
  }
  if (checked.length) lines[0].checked = checked.slice(0, 6);
  const proposals = cleanActions(r?.actions);
  call.transcript.push(...lines);
  call.proposals.push(...proposals);
  await call.save();
  await AgentActivity.create({ agent: 'you', kind: 'note', text: mine.text.slice(0, 600), data: { to: addressed, call: String(call._id) } }).catch(() => {});
  return { call, lines, proposals: call.proposals.slice(call.proposals.length - proposals.length) };
}

async function startProposal(call, p, team) {
  const made = await handoffs({ handoff: (a, j, t, i) => team.handoff(a, j, t, i, 'standup') }, [p], 'standup');
  p.status = 'started';
  p.task = made[0]?.task || null;
  if (made.length) await team.log(p.agent, 'note', `From the call: ${p.title}`, { task: p.task });
}

async function decide(id, pid, go, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  const p = call.proposals.id(pid);
  if (!p || p.status !== 'proposed') throw Object.assign(new Error('That action was already handled'), { status: 409 });
  if (go) await startProposal(call, p, team); else p.status = 'skipped';
  await call.save();
  return call;
}

async function end(id, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status === 'ended') return call;
  // Whatever wasn't skipped was agreed on the call.
  for (const p of call.proposals.filter((x) => x.status === 'proposed')) await startProposal(call, p, team);
  const started = call.proposals.filter((p) => p.status === 'started');
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

The AI team's standup call with Michael is ending. ${VOICE}
The call:
${say(call.transcript.slice(-40))}
Agreed actions now starting: ${started.map((p) => `${byKey[p.agent].name}: ${p.title}`).join(' | ') || 'none'}

Bayo wraps up in one or two spoken lines (what was decided, who does what), thanks Michael.
Also list what the team must REMEMBER from this call for every future day: Michael's decisions, preferences, corrections and rules, and lessons learned (0–5 items, each one self-contained sentence, e.g. "Michael wants WhatsApp follow-ups for facility managers who open the pitch twice"). Only lasting things, not today's tasks.
Return ONLY JSON: {"headline": string (one-line summary of the call), "lines": [{"agent": "bayo", "text": string}], "remember": [{"text": string, "agent": string|null}]}`, { temperature: 0.5, timeoutMs: 30_000, thinking: 1024 }).catch(() => null);
    if (r?.remember?.length) await remember(r.remember.map((x) => ({ text: x.text, agent: byKey[x.agent] ? x.agent : null })), 'call').catch(() => {});
  }
  const lines = cleanLines(r?.lines);
  call.transcript.push(...(lines.length ? lines : [{ agent: 'bayo', text: `Thanks, Michael. ${started.length ? `${started.length} action${started.length === 1 ? '' : 's'} starting now.` : 'We\'ll keep going on the plan.'} Talk soon.`, at: new Date() }]));
  call.headline = r?.headline ? String(r.headline).slice(0, 200) : `Call with Michael · ${call.transcript.filter((l) => l.agent === 'you').length} questions · ${started.length} actions`;
  call.status = 'ended';
  call.endedAt = new Date();
  await call.save();
  await team.log('bayo', 'done', `Standup call with you: ${call.headline}`);
  return call;
}

module.exports = { start, reply, decide, end, replyPrompt, briefing };
