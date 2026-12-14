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
const KINDS = ['position', 'challenge', 'rebuttal', 'decision'];
const cleanLines = (lines, members = keys) => (Array.isArray(lines) ? lines : [])
  .filter((l) => byKey[l?.agent] && members.includes(l.agent) && l.text)
  .map((l) => ({ agent: l.agent, text: String(l.text).replace(/\s+/g, ' ').trim().slice(0, 700), at: new Date(), ...(KINDS.includes(l.kind) ? { kind: l.kind } : {}) }));
const membersOf = (call) => (call.members?.length ? call.members : keys);
const names = (ks) => ks.map((k) => byKey[k].name).join(', ').replace(/, ([^,]*)$/, ' and $1');
const onCall = (ks) => (ks.length === keys.length ? 'the whole team' : names(ks));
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

// members: which agents Michael called (default: everyone). One agent is a
// one-to-one; two or more hold their own round, and argue it out.
async function start(who, members = keys) {
  const crew = keys.filter((k) => members.includes(k));
  if (!crew.length) throw Object.assign(new Error('Pick at least one agent to call'), { status: 400 });
  const brief = await briefing();
  const solo = crew.length === 1;
  const full = crew.length === keys.length;
  const opening = solo
    ? `Michael has called ${byKey[crew[0]].name} (${byKey[crew[0]].role}) for a one-to-one. ${byKey[crew[0]].name} opens: a sharp, honest briefing on their area against the goal (what's working, what isn't, the one thing they'd change to convert faster), then asks what Michael wants to dig into. 2–3 lines, all by ${byKey[crew[0]].name}.`
    : full
      ? 'Write the opening of the war room: Bayo welcomes Michael with the headline numbers against the goal and names the single biggest bottleneck to conversions. Ada, Tunde, Kemi and Ngozi each say in one line what the numbers mean for them and what they\'re changing. Then the team ARGUES about the single best move this week to get paying estates: at least two agents disagree and say why with data, Funmi challenges the weakest idea, and Bayo calls the decision with an owner and a deadline. Bayo then reads out today\'s agenda in one line and says he\'ll run it, Michael can jump in any time. 10–14 lines; mark each line\'s kind: "position", "challenge", "rebuttal" or "decision" (the opening updates are "position").'
      : `Michael has called ${names(crew)} into a meeting. Each gives a sharp update on their area against the goal, then they argue about the best move this week to convert faster, challenge each other with data, and agree a decision with an owner and a deadline. ${crew.includes('bayo') ? 'Bayo' : byKey[crew[0]].name} reads out the agenda in one line and says they'll run it, Michael can jump in any time. 5–9 lines; mark each line's kind: "position", "challenge", "rebuttal" or "decision". Only ${names(crew)} speak.`;
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

${opening}
${VOICE}

${brief}

${ACTIONS()}

Make it insightful, not a status read-out. Real disagreement is welcome when it's backed by the numbers: the point is the best decision, not politeness.

${solo ? '' : `Also set today's agenda for the chair to run: 3–5 items, each a sharp question that moves conversions this week (e.g. "Why did none of our 176 pitched prospects reply, and what do we send instead?"), with the agent who must answer it.`}

Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]${solo ? '' : ', "agenda": [{"title": string, "owner": string (agent key)}]'}}`, { temperature: 0.85, timeoutMs: 45_000, thinking: 2048 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, crew);
  if (!lines.length) {
    const m = await M.snapshot();
    const lead = crew.includes('bayo') ? 'bayo' : crew[0];
    lines = [
      { agent: lead, text: `Welcome, Michael. We're at ${m.goal.payingLagos} of ${m.goal.target} paying Lagos estates with ${m.goal.daysLeft} days left. ${m.site.visitors7} visitors this week, ${m.demos.upcoming} demos ahead.` },
      ...crew.filter((k) => k !== lead).map((k) => ({ agent: k, text: `${byKey[k].mission} Ask me anything about it.` })),
    ].map((l) => ({ ...l, at: new Date() }));
  }
  const chair = solo ? null : crew.includes('bayo') ? 'bayo' : crew[0];
  const agenda = (Array.isArray(r?.agenda) ? r.agenda : []).filter((x) => x?.title).slice(0, 5).map((x) => ({ title: String(x.title).slice(0, 200), owner: crew.includes(x.owner) ? x.owner : chair }));
  if (chair && !agenda.length) agenda.push({ title: 'What is the fastest way to our next paying Lagos estates this week?', owner: chair });
  return TeamCall.create({ startedBy: who, members: crew, chair, agenda, transcript: lines, proposals: cleanActions(r?.actions), ai: Boolean(r) });
}

// The chair runs the meeting: the next part of the agenda, without waiting
// for Michael. Pointed questions to named agents, answers with data,
// challenges, a decision, and work handed out on the spot (it starts
// straight away). If Michael just spoke, the chair deals with that first.
async function next(id, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') return { call, lines: [], done: true };
  const crew = membersOf(call);
  const chair = call.chair || (crew.includes('bayo') ? 'bayo' : crew[0]);
  const items = call.agenda || [];
  const at = items.findIndex((x) => !x.done);
  const last = call.transcript[call.transcript.length - 1];
  const michaelSpoke = last?.agent === 'you'; // and nobody has answered him yet
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

${byKey[chair].name} is chairing a live meeting with ${names(crew.filter((k) => k !== chair))}. Michael, the founder, is listening and may interrupt. ${VOICE}

${await briefing()}

Agenda:
${items.map((x, i) => `${i + 1}. ${x.done ? '[done] ' : i === at ? '[NOW] ' : ''}${x.title} (owner: ${byKey[x.owner]?.name || x.owner})`).join('\n') || '(none)'}

The meeting so far:
${say(call.transcript.slice(-24))}

Write the next part of the meeting (4–8 lines):
${michaelSpoke ? `- Michael just spoke: ${byKey[chair].name} deals with what he said first (answer it, or have the right agent answer), then steers back to the agenda.\n` : ''}- ${at >= 0 ? `${byKey[chair].name} drives item ${at + 1}: asks the owner a pointed question by name, pushes for specifics and numbers; another agent challenges if it's weak` : `The agenda is done: ${byKey[chair].name} sums up what was decided and who does what, and closes the meeting`}.
- ${byKey[chair].name} closes the item with a decision and puts people to work: every commitment becomes an action from the job list, starting now.
- Keep it moving like a real war room: no small talk, no repeating what was already said, real disagreement when it's warranted.
Set "itemDone": true when item ${at + 1} has been settled. Set "meetingDone": true only when the agenda is finished and the chair has closed.

${ACTIONS()}

Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"|null}], "itemDone": boolean, "meetingDone": boolean, "decision": {"summary": string, "why": string, "owner": string, "metric": string, "deadline": string} | null, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`, { temperature: 0.8, timeoutMs: 45_000, thinking: 1536 }).catch(() => null);
  }
  const lines = cleanLines(r?.lines, crew);
  if (!lines.length) return { call, lines: [], done: false, error: 'The meeting stalled for a moment' };
  call.transcript.push(...lines);
  if (at >= 0 && r?.itemDone) call.agenda[at].done = true;
  const d = r?.decision;
  if (d?.summary) call.decisions.push({ topic: at >= 0 ? items[at].title : 'Meeting', summary: String(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
  // The chair puts people to work: actions start now.
  const fresh = cleanActions(r?.actions, chair);
  call.proposals.push(...fresh);
  for (const p of call.proposals.slice(call.proposals.length - fresh.length)) await startProposal(call, p, team);
  await call.save();
  const done = Boolean(r?.meetingDone) || at < 0;
  return { call, lines, done, started: fresh.length };
}

// A debate: the agents on the call argue a question out and land on the
// best decision. Positions with data, challenges, rebuttals, then a call.
// On a one-to-one, Funmi and Bayo join to argue with them.
async function debate(id, topic) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const crew = membersOf(call);
  const q = String(topic || '').trim().slice(0, 500) || 'What is the single fastest way to get our next paying Lagos estates this week?';
  const debaters = crew.length >= 2 ? crew : [...new Set([...crew, 'funmi', 'bayo'])].slice(0, 3);
  if (debaters.length !== crew.length) {
    call.members = debaters;
    call.transcript.push({ agent: 'you', to: 'team', text: `Debate it: ${q} (bringing in ${names(debaters.filter((k) => !crew.includes(k)))})`, at: new Date() });
  } else call.transcript.push({ agent: 'you', to: 'team', text: `Debate it: ${q}`, at: new Date() });
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

War room. Michael wants ${onCall(debaters)} to fight this out and give him the best decision, fast:
"${q}"
${VOICE}

${await briefing()}

The call so far:
${say(call.transcript.slice(-20))}

How the debate runs:
1. Each relevant agent states a clear position from their own expertise, backed by a real number from the data (kind "position").
2. They attack each other's positions where they're weak: wrong audience, too slow to convert, no evidence, too costly (kind "challenge"); the challenged agent defends or concedes (kind "rebuttal"). Funmi, if present, stress-tests the leading idea. People may change their minds.
3. ${debaters.includes('bayo') ? 'Bayo' : byKey[debaters[0]].name} calls the decision: what we do, who owns it, the number it must move and by when (within 7 days) (kind "decision").
No fake consensus and no fence-sitting: the winner must be the move most likely to produce demos, trials or paying estates soonest. 7–12 lines. Only ${names(debaters)} speak.

${ACTIONS()}

Return ONLY JSON: {"lines": [{"agent": "${debaters.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"}], "decision": {"summary": string, "why": string, "owner": string (agent key), "metric": string, "deadline": string}, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`, { temperature: 0.8, timeoutMs: 45_000, thinking: 2048 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, debaters);
  if (!lines.length) lines = [{ agent: debaters[0], text: isAiConfigured() ? 'We couldn\'t get the debate going just now, Michael. Ask again and we\'ll go at it.' : 'Gemini is off, so we can\'t debate right now.', at: new Date() }];
  const proposals = cleanActions(r?.actions);
  call.transcript.push(...lines);
  call.proposals.push(...proposals);
  const d = r?.decision;
  if (d?.summary) call.decisions.push({ topic: q, summary: String(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
  await call.save();
  return { call, lines, decision: d?.summary ? call.decisions[call.decisions.length - 1] : null, proposals: call.proposals.slice(call.proposals.length - proposals.length) };
}

const replyPrompt = (transcript, mine, addressed, brief, crew = keys) => {
  return `${COMPANY}

You are ${crew.length === keys.length ? 'the AI team on a live standup call' : crew.length === 1 ? `${byKey[crew[0]].name} on a one-to-one call` : `${names(crew)} in a meeting`} with Michael, the founder. Only ${names(crew)} ${crew.length === 1 ? 'is' : 'are'} on the call: nobody else speaks. ${VOICE}

${brief}

The call so far:
${say(transcript.slice(-30))}

Michael just said ${addressed === 'team' ? 'to everyone' : `to ${byKey[addressed].name}`}: "${mine.text}"

Think like the expert you are before you speak: check the real data for anything factual (who, how many, which, why), reason about cause and effect, and give a specific, useful answer with a recommendation, not a generic one. If Michael's idea is weak, say so and offer a better one.

Answer as the call would: ${addressed === 'team' ? 'the one to three agents it concerns answer, most relevant first' : `${byKey[addressed].name} answers first; another agent only chips in if they really add something`}. Bayo steers when it's about priorities or the goal. Funmi speaks up whenever accuracy, risk or quality is involved, and pushes back if something is a bad idea. Agents may respond to each other. If Michael asks for something done, the right agent confirms what they'll do and when. 1–4 lines in total.

${ACTIONS()}

When agents disagree, they say so and argue it briefly with data; the best idea wins, not the politest.

Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]}`;
};

async function reply(id, text, to = 'team') {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const crew = membersOf(call);
  const addressed = byKey[to] && crew.includes(to) ? to : crew.length === 1 ? crew[0] : 'team';
  const mine = { agent: 'you', to: addressed, text: String(text).trim().slice(0, 1000), at: new Date() };
  call.transcript.push(mine);
  let r = null;
  let checked = [];
  if (isAiConfigured()) {
    const prompt = replyPrompt(call.transcript, mine, addressed, await briefing(), crew);
    // A call has to feel live: the fast model with a little thinking, the
    // data already in the briefing, tools only for something more specific.
    const inv = await investigate(prompt, { temperature: 0.6, timeoutMs: 35_000, smart: false, rounds: 2, thinking: 1024 }).catch((err) => { console.warn('[team call] investigate failed:', err.message); return null; });
    r = inv?.answer || await think(prompt, { temperature: 0.7, timeoutMs: 25_000, thinking: 512 }).catch(() => null);
    checked = (inv?.lookups || []).map((l) => `${l.name}${l.args && Object.keys(l.args).length ? ` (${Object.entries(l.args).map(([k, v]) => `${k}: ${v}`).join(', ')})` : ''}`);
  }
  let lines = cleanLines(r?.lines, crew);
  if (!lines.length) {
    const a = byKey[addressed] || byKey[crew.includes('bayo') ? 'bayo' : crew[0]];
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

async function end(id, team, { quiet = false } = {}) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status === 'ended') return call;
  // Whatever wasn't skipped was agreed on the call.
  for (const p of call.proposals.filter((x) => x.status === 'proposed')) await startProposal(call, p, team);
  const started = call.proposals.filter((p) => p.status === 'started');
  const crew = membersOf(call);
  const lead = crew.includes('bayo') ? 'bayo' : crew[0];
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

The AI team's standup call with Michael is ending.${quiet ? ' (The chair has already closed it; the lines you write are not used, but the headline and what to remember are.)' : ''} ${VOICE}
The call:
${say(call.transcript.slice(-40))}
Agreed actions now starting: ${started.map((p) => `${byKey[p.agent].name}: ${p.title}`).join(' | ') || 'none'}

${byKey[lead].name} wraps up in one or two spoken lines (what was decided, who does what), thanks Michael.
Also list what the team must REMEMBER from this call for every future day: Michael's decisions, preferences, corrections and rules, and lessons learned (0–5 items, each one self-contained sentence, e.g. "Michael wants WhatsApp follow-ups for facility managers who open the pitch twice"). Only lasting things, not today's tasks.
Return ONLY JSON: {"headline": string (one-line summary of the call), "lines": [{"agent": "${lead}", "text": string}], "remember": [{"text": string, "agent": string|null}]}`, { temperature: 0.5, timeoutMs: 30_000, thinking: 1024 }).catch(() => null);
    if (r?.remember?.length) await remember(r.remember.map((x) => ({ text: x.text, agent: byKey[x.agent] ? x.agent : null })), 'call').catch(() => {});
  }
  const lines = quiet ? [] : cleanLines(r?.lines, crew);
  if (!quiet) call.transcript.push(...(lines.length ? lines : [{ agent: lead, text: `Thanks, Michael. ${started.length ? `${started.length} action${started.length === 1 ? '' : 's'} starting now.` : 'We\'ll keep going on the plan.'} Talk soon.`, at: new Date() }]));
  call.headline = r?.headline ? String(r.headline).slice(0, 200) : `Call with Michael · ${call.transcript.filter((l) => l.agent === 'you').length} questions · ${started.length} actions`;
  call.status = 'ended';
  call.endedAt = new Date();
  await call.save();
  await team.log('bayo', 'done', `Standup call with you: ${call.headline}`);
  return call;
}

module.exports = { start, next, reply, debate, decide, end, replyPrompt, briefing };
