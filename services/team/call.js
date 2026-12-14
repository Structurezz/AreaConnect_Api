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
const { think, isAiConfigured, COMPANY } = require('./brain');
const M = require('./metrics');

const keys = AGENTS.map((a) => a.key);
const cleanLines = (lines) => (Array.isArray(lines) ? lines : [])
  .filter((l) => byKey[l?.agent] && l.text)
  .map((l) => ({ agent: l.agent, text: String(l.text).replace(/\s+/g, ' ').trim().slice(0, 700), at: new Date() }));
const cleanActions = (acts, by) => (Array.isArray(acts) ? acts : [])
  .filter((a) => findJob(a?.agent, a?.job)?.assignable && a.title)
  .slice(0, 4)
  .map((a) => ({ agent: a.agent, job: a.job, title: String(a.title).slice(0, 200), input: a.input && typeof a.input === 'object' ? a.input : {}, by: byKey[a.by] ? a.by : by || a.agent }));

// What the team knows walking into the call.
async function briefing(now = new Date()) {
  const { lastDay, factsFor, instructions } = require('./meetings');
  const [m, work, asks, waiting, qa] = await Promise.all([
    M.snapshot(now), lastDay(now), instructions(now),
    AgentTask.find({ status: 'needs_approval' }).select('agent summary').limit(10).lean(),
    AgentActivity.find({ agent: 'funmi', kind: { $in: ['alert', 'insight'] }, at: { $gte: new Date(+now - 864e5) } }).sort({ at: -1 }).limit(8).lean(),
  ]);
  const team = AGENTS.map((a) => `- "${a.key}": ${a.name}, ${a.role}. ${a.mission}`).join('\n');
  return `The team on the call:
${team}

Live numbers:
${M.brief(m)}

Each agent's last 24 hours:
${factsFor(work)}

Waiting for Michael's OK: ${waiting.map((t) => `${byKey[t.agent]?.name}: ${t.summary}`).join(' | ') || 'nothing'}
What Funmi (quality) flagged in 24 h: ${qa.map((r) => r.text).join(' | ') || 'nothing'}
${asks ? `Michael's recent instructions:\n${asks}` : ''}`;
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

Return ONLY JSON: {"lines": [{"agent": "${keys.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`, { temperature: 0.8, timeoutMs: 50_000 }).catch(() => null);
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

async function reply(id, text, to = 'team') {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const addressed = byKey[to] ? to : 'team';
  const mine = { agent: 'you', to: addressed, text: String(text).trim().slice(0, 1000), at: new Date() };
  call.transcript.push(mine);
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

You are the AI team on a live standup call with Michael, the founder. ${VOICE}

${await briefing()}

The call so far:
${say(call.transcript.slice(-30))}

Michael just said ${addressed === 'team' ? 'to everyone' : `to ${byKey[addressed].name}`}: "${mine.text}"

Answer as the call would: ${addressed === 'team' ? 'the one to three agents it concerns answer, most relevant first' : `${byKey[addressed].name} answers first; another agent only chips in if they really add something`}. Bayo steers when it's about priorities or the goal. Funmi speaks up whenever accuracy, risk or quality is involved, and pushes back if something is a bad idea. Agents may respond to each other. If Michael asks for something done, the right agent confirms what they'll do and when. 1–4 lines in total.

${ACTIONS()}

Return ONLY JSON: {"lines": [{"agent": "${keys.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`, { temperature: 0.7, timeoutMs: 45_000 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines);
  if (!lines.length) {
    const a = byKey[addressed] || byKey.bayo;
    lines = [{ agent: a.key, text: isAiConfigured() ? 'Sorry Michael, I lost you for a second there. Could you say that again?' : `I can't think out loud right now (Gemini is off), but I've noted it and we'll pick it up at the next standup.`, at: new Date() }];
  }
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

Bayo wraps up in one or two spoken lines (what was decided, who does what), thanks Michael. Return ONLY JSON: {"headline": string (one-line summary of the call), "lines": [{"agent": "bayo", "text": string}]}`, { temperature: 0.6, timeoutMs: 30_000 }).catch(() => null);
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

module.exports = { start, reply, decide, end };
