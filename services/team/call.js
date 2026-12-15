// A meeting Michael calls with the AI team (not the 09:00 standup): the
// chair greets him for the time of day and works on what he called it
// about, or asks. Michael asks anything, to everyone or to one agent, and
// they answer in character from the real numbers and the last 24 hours of
// work. Every task agreed on the call is logged and started at once
// (Michael can cancel it); when they're all finished, the chair reports
// back to him.

const TeamCall = require('../../models/TeamCall');
const AgentActivity = require('../../models/AgentActivity');
const AgentTask = require('../../models/AgentTask');
const { AGENTS, byKey, assignableList, handoffs, findJob } = require('./agents');
const { closest } = require('./similar');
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
  if (!(Date.now() - briefCache.at < BRIEF_TTL && briefCache.text)) briefCache = { at: Date.now(), text: await buildBriefing(now) };
  return `${briefCache.text}\n\n${await reality().catch(() => '')}\n\n${await liveWork().catch(() => '')}`;
}

// The receipts: what really went out, how the last meetings' promises
// turned out, and what was already said (so nobody says it again). Meetings
// kept replaying the same plan ("50 verified emails, 4 inactive estates")
// because nothing told them it hadn't happened.
const EMAIL_JOBS = ['outreach', 'follow-up', 'health', 'send-emails'];
let realityCache = { at: 0, text: '' };
async function reality() {
  if (Date.now() - realityCache.at < 45_000) return realityCache.text;
  const AppConfig = require('../../models/AppConfig');
  const now = Date.now();
  const [settings, calls, sends, waiting] = await Promise.all([
    AppConfig.findOne({ key: 'team.settings' }).lean().then((d) => d?.value || {}),
    TeamCall.find({ status: 'ended', createdAt: { $gte: new Date(now - 3 * 864e5) } }).sort({ createdAt: -1 }).limit(3).select('createdAt endedAt decisions transcript topic').lean(),
    AgentTask.find({ job: { $in: EMAIL_JOBS }, finishedAt: { $gte: new Date(now - 3 * 864e5) } }).select('agent job status result finishedAt').lean(),
    AgentTask.find({ job: { $in: EMAIL_JOBS }, status: 'needs_approval' }).select('agent job summary input.qa.heldBatch').lean(),
  ]);
  const sentSince = (t0, agent) => sends.filter((t) => new Date(t.finishedAt) >= t0 && (!agent || t.agent === agent)).reduce((n, t) => n + (t.result?.sent?.length || 0), 0);
  const day = new Date(now - 864e5);
  const byJob = {};
  for (const t of sends.filter((x) => new Date(x.finishedAt) >= day)) byJob[`${byKey[t.agent]?.name}:${t.job}`] = (byJob[`${byKey[t.agent]?.name}:${t.job}`] || 0) + (t.result?.sent?.length || 0);
  const ap = settings.autopilot || {};
  const fmt = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const lines = [
    'THE RECEIPTS (what really happened; this overrides anything anyone said before):',
    `- Emails really sent in the last 24 h: ${sentSince(day)}${Object.keys(byJob).length ? ` (${Object.entries(byJob).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}.`,
    `- Email autopilot: Tunde ${ap.tunde === false ? 'OFF (his emails wait for Michael\'s OK)' : 'ON'}, Ngozi ${ap.ngozi === false ? 'OFF (her emails wait for Michael\'s OK)' : 'ON'}. Waiting for Michael: ${waiting.length ? waiting.map((t) => `${byKey[t.agent]?.name} ${t.job}${t.input?.qa?.heldBatch ? ' (held by Funmi)' : ''}`).join(', ') : 'nothing'}.`,
  ];
  const last = calls[0];
  if (last) {
    const t0 = new Date(last.endedAt || last.createdAt);
    lines.push(`- Last meeting ${fmt(last.createdAt)}${last.topic ? ` about "${last.topic}"` : ''}. Since then ${sentSince(t0)} emails went out. Its decisions and what came of them:`);
    for (const d of (last.decisions || []).slice(0, 4)) {
      const owner = byKey[d.owner]?.name || 'the team';
      const emails = /email|dispatch|send|outreach|pitch|reactivat|re-engag/i.test(d.summary) ? `${sentSince(t0, d.owner || undefined)} emails sent by ${owner} since` : '';
      lines.push(`  · ${owner}: ${d.summary}${d.metric ? ` (target: ${d.metric})` : ''} → ${emails || 'check the live numbers'}`);
    }
  }
  const said = [...calls].reverse().flatMap((c) => (c.transcript || []).filter((l) => l.agent !== 'you')).slice(-14);
  if (said.length) lines.push(`\nALREADY SAID IN RECENT MEETINGS (never repeat these lines, plans or numbers as if new; if they didn't happen, say so plainly, say why from the receipts, and change the approach):\n${said.map((l) => `- ${byKey[l.agent]?.name}: ${String(l.text).slice(0, 170)}`).join('\n')}`);
  realityCache = { at: Date.now(), text: lines.join('\n') };
  return realityCache.text;
}
// What is really running and queued this minute (never cached): the call
// may only say someone is "on it" when it shows here.
async function liveWork() {
  const rows = await AgentTask.find({ status: { $in: ['running', 'queued', 'approved'] } }).sort({ createdAt: 1 }).limit(20).select('agent title status source').lean();
  return `HAPPENING RIGHT NOW (the only work really in progress): ${rows.map((t) => `${byKey[t.agent]?.name || t.agent}: ${t.title} (${t.status})`).join(' | ') || 'nothing: every agent is idle until something is started'}`;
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
  const { lastDay, instructions } = require('./meetings');
  const [m, work, asks, waiting, qa] = await Promise.all([
    M.snapshot(now), lastDay(now), instructions(now),
    AgentTask.find({ status: 'needs_approval' }).select('agent summary').limit(10).lean(),
    AgentActivity.find({ agent: 'funmi', kind: { $in: ['alert', 'insight'] }, at: { $gte: new Date(+now - 864e5) } }).sort({ at: -1 }).limit(8).lean(),
  ]);
  // Kept tight (it was ~63k characters, re-read on every answer): roles,
  // not full CVs; each agent's headline work, clipped; the latest asks only.
  const team = AGENTS.map((a) => `- "${a.key}": ${a.name}, ${a.role}. ${a.mission}`).join('\n');
  const pack = await dataPack().catch(() => '');
  const clip = (t, n = 160) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
  const work24 = AGENTS.map((a) => {
    const w = work[a.key];
    return `## ${a.name}: done ${w.done.slice(0, 5).map((x) => clip(x)).join(' | ') || 'nothing finished'}${w.failed.length ? `\n  failed: ${w.failed.slice(0, 2).map((x) => clip(x, 120)).join(' | ')}` : ''}${w.agreed.length ? `\n  agreed work finished: ${w.agreed.slice(0, 3).map((x) => clip(x)).join(' | ')}` : ''}${w.open.length ? `\n  agreed work open: ${w.open.slice(0, 4).map((x) => clip(x, 110)).join(' | ')}` : ''}${w.notes.length ? `\n  noticed: ${w.notes.slice(0, 3).map((x) => clip(x, 140)).join(' | ')}` : ''}`;
  }).join('\n');
  return `The team on the call:
${team}

Live numbers:
${M.brief(m)}

Each agent's last 24 hours:
${work24}

Waiting for Michael's OK: ${waiting.map((t) => `${byKey[t.agent]?.name}: ${clip(t.summary, 140)}`).join(' | ') || 'nothing'}
What Funmi (quality) flagged in 24 h: ${qa.slice(0, 5).map((r) => clip(r.text, 160)).join(' | ') || 'nothing'}
${asks ? `Michael's recent instructions (latest last):\n${asks.split('\n').slice(-10).map((x) => clip(x, 200)).join('\n')}` : ''}

${pack}`;
}

// The team must know when it is: no "good morning" at ten at night.
function clock(d = new Date()) {
  const t = d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const h = Number(d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false })) % 24;
  const part = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
  return `It is ${t} in Lagos, so it's ${part}: any greeting must fit (never "good morning" in the ${part === 'morning' ? 'afternoon' : part}).`;
}
const VOICE_RULES = `It is a live voice call, so every line is spoken: short (1–3 sentences, under 55 words), first person, natural, warm Lagos professional, specific, no lists or markdown. Real numbers only; if someone doesn't know, they say so and how they'll find out. Never invent customers, results or numbers. Never say anyone is doing something "right now" unless it is listed under HAPPENING RIGHT NOW; if it isn't, either add it as an action so it really starts, or say plainly it isn't running and why (e.g. no prospects left to email).
Talking sends nothing. Emails only go out through the email jobs (Tunde: outreach, follow-up, send-emails; Ngozi: health, send-emails), after Funmi's automatic check, and Michael automatically gets a copy of every batch (nobody needs to promise to copy him, and nobody spells his address). To get emails out, add a send-emails action with a precise brief and say "I've queued it"; never "sent", "dispatching" or "firing off" unless THE RECEIPTS show it went.
Be a different meeting from the last one: start from THE RECEIPTS. If a promise didn't deliver, the owner owns it in one line (the number, the real reason) and proposes a changed approach; never re-announce the same plan. Every line adds something new: a fresh number, a named prospect or estate, a specific angle, a risk, or a decision. No war-footing slogans, no "nobody is resting", no filler.`;
const voice = () => `${clock()} This is a meeting Michael called, not the daily standup: no round of updates unless he asks. ${VOICE_RULES}`;
const ACTIONS = () => `When someone commits to doing something concrete, add it as an action using only these jobs (else leave actions empty):\n${assignableList()}`;
const say = (lines) => lines.map((l) => `${l.agent === 'you' ? 'Michael' : byKey[l.agent]?.name || l.agent}: ${l.text}`).join('\n');

// members: which agents Michael called (default: everyone). topic: what
// he called the meeting about; without one, the chair asks him.
// Quick prompts under the call: what Michael would most likely tap next,
// written from where the conversation is now (not fixed questions).
const PROMPTS_RULE = `"prompts": what Michael would most likely want next, from where THIS conversation is now. "debate": 2 sharp questions (≤70 chars) worth the team arguing out next; "ask": 2 short follow-ups (≤60 chars) he'd ask, e.g. "Who owns that, and by when?" or "Show me the numbers on X". Specific to what was just said, written as Michael, never generic.`;
function setPrompts(call, r) {
  const pick = (a, n) => (Array.isArray(a) ? a : []).map((x) => String(x || '').trim()).filter((x) => x.length > 3).slice(0, 2).map((x) => x.slice(0, n));
  const debate = pick(r?.prompts?.debate, 90), ask = pick(r?.prompts?.ask, 80);
  if (debate.length || ask.length) call.prompts = { debate, ask };
}

async function start(who, members = keys, topic = '') {
  const crew = keys.filter((k) => members.includes(k));
  if (!crew.length) throw Object.assign(new Error('Pick at least one agent to call'), { status: 400 });
  const about = String(topic || '').trim().slice(0, 500);
  const brief = await briefing();
  const solo = crew.length === 1;
  const lead = crew.includes('bayo') ? 'bayo' : crew[0];
  const L = byKey[lead].name;
  const opening = solo
    ? `Michael has called ${L} (${byKey[lead].role}) for a one-to-one. ${L} greets him (right for the time of day) and ${about ? `gets straight into what he called about: "${about}". A sharp, honest take from the real numbers and a recommendation. 1–3 lines.` : 'gives a one-sentence headline on their area, then asks what he wants to talk about. 1–2 lines.'} All lines by ${L}.`
    : about
      ? `Michael has called ${onCall(crew)} into a meeting about: "${about}". ${L} greets him (right for the time of day) and frames the question in a sentence. Then the agents it concerns give their take with real numbers, challenge each other where it's weak, and ${L} says how they'll work through it. 3–8 lines; mark each line's kind: "position", "challenge", "rebuttal" or "decision". Only ${names(crew)} speak.`
      : `Michael has called ${onCall(crew)} into a meeting. ${L} greets him (right for the time of day), gives the state of play in one short sentence, and ENDS by asking Michael what he wants to cover in this meeting (the last line must be that question). Nobody else speaks yet. 1–2 lines, all by ${L}.`;
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

${opening}
${voice()}

${brief}

${ACTIONS()}
Only add an action when someone clearly commits to it on the call.

${!solo && about ? `Also set the agenda for this meeting, built around Michael's topic: 2–4 sharp questions, each with the agent who must answer it.` : ''}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]${!solo && about ? ', "agenda": [{"title": string, "owner": string (agent key)}]' : ''}, "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.8, timeoutMs: 45_000, thinking: 1024 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, crew);
  if (!lines.length) {
    const h = Number(new Date().toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false })) % 24;
    const hi = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    lines = [{ agent: lead, text: `${hi}, Michael. ${about ? `Let's get into it: ${about}.` : 'What would you like to cover?'}`, at: new Date() }];
  }
  const chair = solo ? null : lead;
  const agenda = (Array.isArray(r?.agenda) ? r.agenda : []).filter((x) => x?.title).slice(0, 4).map((x) => ({ title: String(x.title).slice(0, 200), owner: crew.includes(x.owner) ? x.owner : chair }));
  if (chair && about && !agenda.length) agenda.push({ title: about.slice(0, 200), owner: chair });
  const call = new TeamCall({ startedBy: who, topic: about, members: crew, chair, agenda, transcript: lines, ai: Boolean(r) });
  setPrompts(call, r);
  await call.save();
  return call;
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
  const needAgenda = !items.length; // Michael hasn't given a topic yet: build it from what he said
  const at = needAgenda ? 0 : items.findIndex((x) => !x.done);
  const last = call.transcript[call.transcript.length - 1];
  const michaelSpoke = last?.agent === 'you'; // and nobody has answered him yet
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

${byKey[chair].name} is chairing a live meeting with ${names(crew.filter((k) => k !== chair))}. Michael, the founder, is listening and may interrupt. ${voice()}

${await briefing()}

Agenda:
${needAgenda ? '(none yet: from what Michael has said, set 2–4 sharp agenda items, each with the agent who must answer it, and start on item 1)' : items.map((x, i) => `${i + 1}. ${x.done ? '[done] ' : i === at ? '[NOW] ' : ''}${x.title} (owner: ${byKey[x.owner]?.name || x.owner})`).join('\n')}

The meeting so far:
${say(call.transcript.slice(-24))}

Write the next part of the meeting (4–8 lines):
${michaelSpoke ? `- Michael just spoke: ${byKey[chair].name} deals with what he said first (answer it, or have the right agent answer), then steers back to the agenda.\n` : ''}- ${at >= 0 ? `${byKey[chair].name} drives ${needAgenda ? 'the first item' : `item ${at + 1}`}: asks the owner a pointed question by name, pushes for specifics and numbers; another agent challenges if it's weak` : `The agenda is done: ${byKey[chair].name} sums up what was decided and who does what, and closes the meeting`}.
- ${byKey[chair].name} closes the item with a decision and puts people to work: every commitment becomes an action from the job list, starting now.
- Keep it moving like a real war room: no small talk, no repeating what was already said, real disagreement when it's warranted.
Set "itemDone": true when item ${at + 1} has been settled. Set "meetingDone": true only when the agenda is finished and the chair has closed.

${ACTIONS()}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"|null}], "itemDone": boolean, "meetingDone": boolean, "decision": {"summary": string, "why": string, "owner": string, "metric": string, "deadline": string} | null, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]${needAgenda ? ', "agenda": [{"title": string, "owner": string (agent key)}]' : ''}, "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.8, timeoutMs: 45_000, thinking: 1536 }).catch(() => null);
  }
  const lines = cleanLines(r?.lines, crew);
  if (!lines.length) return { call, lines: [], done: false, error: 'The meeting stalled for a moment' };
  call.transcript.push(...lines);
  if (needAgenda) {
    call.agenda = (Array.isArray(r?.agenda) ? r.agenda : []).filter((x) => x?.title).slice(0, 4).map((x) => ({ title: String(x.title).slice(0, 200), owner: crew.includes(x.owner) ? x.owner : chair }));
    if (!call.agenda.length) call.agenda.push({ title: 'What Michael raised', owner: chair });
  }
  if (at >= 0 && r?.itemDone && call.agenda[at]) call.agenda[at].done = true;
  const d = r?.decision;
  if (d?.summary) call.decisions.push({ topic: call.agenda[at]?.title || 'Meeting', summary: String(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
  // The chair puts people to work: agreed tasks are logged and start now.
  const started = await logAgreed(call, cleanActions(r?.actions, chair), team);
  setPrompts(call, r);
  await call.save();
  const done = Boolean(r?.meetingDone) || (!needAgenda && at < 0);
  return { call, lines, done, started: started.length };
}

// A debate: the agents on the call argue a question out and land on the
// best decision. Positions with data, challenges, rebuttals, then a call.
// On a one-to-one, Funmi and Bayo join to argue with them.
async function debate(id, topic, team) {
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
${voice()}

${await briefing()}

The call so far:
${say(call.transcript.slice(-20))}

How the debate runs:
1. Each relevant agent states a clear position from their own expertise, backed by a real number from the data (kind "position").
2. They attack each other's positions where they're weak: wrong audience, too slow to convert, no evidence, too costly (kind "challenge"); the challenged agent defends or concedes (kind "rebuttal"). Funmi, if present, stress-tests the leading idea. People may change their minds.
3. ${debaters.includes('bayo') ? 'Bayo' : byKey[debaters[0]].name} calls the decision: what we do, who owns it, the number it must move and by when (within 7 days) (kind "decision").
No fake consensus and no fence-sitting: the winner must be the move most likely to produce demos, trials or paying estates soonest. 7–12 lines. Only ${names(debaters)} speak.

${ACTIONS()}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${debaters.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"}], "decision": {"summary": string, "why": string, "owner": string (agent key), "metric": string, "deadline": string}, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}], "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.8, timeoutMs: 45_000, thinking: 2048 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, debaters);
  if (!lines.length) lines = [{ agent: debaters[0], text: isAiConfigured() ? 'We couldn\'t get the debate going just now, Michael. Ask again and we\'ll go at it.' : 'Gemini is off, so we can\'t debate right now.', at: new Date() }];
  call.transcript.push(...lines);
  const proposals = await logAgreed(call, cleanActions(r?.actions), team);
  const d = r?.decision;
  setPrompts(call, r);
  if (d?.summary) call.decisions.push({ topic: q, summary: String(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
  await call.save();
  return { call, lines, decision: d?.summary ? call.decisions[call.decisions.length - 1] : null, proposals };
}

const replyPrompt = (transcript, mine, addressed, brief, crew = keys) => {
  return `${COMPANY}

You are ${crew.length === keys.length ? 'the whole AI team in a meeting Michael called' : crew.length === 1 ? `${byKey[crew[0]].name} on a one-to-one call` : `${names(crew)} in a meeting`} with Michael, the founder. Only ${names(crew)} ${crew.length === 1 ? 'is' : 'are'} on the call: nobody else speaks. ${voice()}

${brief}

The call so far:
${say(transcript.slice(-30))}

Michael just said ${addressed === 'team' ? 'to everyone' : `to ${byKey[addressed].name}`}: "${mine.text}"

Think like the expert you are before you speak: check the real data for anything factual (who, how many, which, why), reason about cause and effect, and give a specific, useful answer with a recommendation, not a generic one. If Michael's idea is weak, say so and offer a better one.

Answer as the call would: ${addressed === 'team' ? 'the one to three agents it concerns answer, most relevant first' : `${byKey[addressed].name} answers first; another agent only chips in if they really add something`}. Bayo steers when it's about priorities or the goal. Funmi speaks up whenever accuracy, risk or quality is involved, and pushes back if something is a bad idea. Agents may respond to each other. If Michael asks for something done, the right agent confirms what they'll do and when. 1–4 lines in total.

${ACTIONS()}

When agents disagree, they say so and argue it briefly with data; the best idea wins, not the politest.

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}], "prompts": {"debate": [string, string], "ask": [string, string]}}`;
};

async function reply(id, text, to = 'team', team) {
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
    const inv = await investigate(prompt, { area: 'calls', temperature: 0.6, timeoutMs: 35_000, smart: false, rounds: 2, thinking: 1024 }).catch((err) => { console.warn('[team call] investigate failed:', err.message); return null; });
    r = inv?.answer || await think(prompt, { area: 'calls', temperature: 0.7, timeoutMs: 25_000, thinking: 512 }).catch(() => null);
    checked = (inv?.lookups || []).map((l) => `${l.name}${l.args && Object.keys(l.args).length ? ` (${Object.entries(l.args).map(([k, v]) => `${k}: ${v}`).join(', ')})` : ''}`);
  }
  let lines = cleanLines(r?.lines, crew);
  if (!lines.length) {
    const a = byKey[addressed] || byKey[crew.includes('bayo') ? 'bayo' : crew[0]];
    lines = [{ agent: a.key, text: isAiConfigured() ? 'Sorry Michael, I lost you for a second there. Could you say that again?' : `I can't think out loud right now (Gemini is off), but I've noted it and we'll pick it up at the next standup.`, at: new Date() }];
  }
  if (checked.length) lines[0].checked = checked.slice(0, 6);
  call.transcript.push(...lines);
  const proposals = await logAgreed(call, cleanActions(r?.actions), team);
  setPrompts(call, r);
  await call.save();
  await AgentActivity.create({ agent: 'you', kind: 'note', text: mine.text.slice(0, 600), data: { to: addressed, call: String(call._id) } }).catch(() => {});
  return { call, lines, proposals };
}

// Everything agreed on the call is logged as a task straight away (and
// starts); the same thing agreed twice on one call is logged once.
async function logAgreed(call, acts, team) {
  const out = [];
  for (const a of acts) {
    const same = call.proposals.filter((x) => x.agent === a.agent && x.status !== 'skipped').map((x) => x.title);
    if (closest(a.title, same, 0.55)) continue;
    call.proposals.push(a);
    const p = call.proposals[call.proposals.length - 1];
    await startProposal(call, p, team);
    out.push(p);
  }
  return out;
}

async function startProposal(call, p, team) {
  const input = { ...(p.input || {}) };
  if (p.job === 'agreed-task' && !input.brief) input.brief = p.title;
  const made = await handoffs({ handoff: (a, j, t, i) => team.handoff(a, j, t, i, 'standup') }, [{ agent: p.agent, job: p.job, title: p.title, input }], 'standup');
  let task = made[0]?.task || null;
  // Michael agreed it, so it's always logged: the same work already waiting
  // is linked rather than queued twice; otherwise it's queued regardless of
  // the daily caps.
  if (!task) task = (await AgentTask.findOne({ agent: p.agent, job: p.job, sub: null, status: { $in: ['queued', 'running'] } }).sort({ createdAt: -1 }).select('_id').lean())?._id || null;
  if (!task) task = (await team.handoff(p.agent, p.job, p.title, input, 'standup'))._id;
  await AgentTask.updateOne({ _id: task, call: null }, { $set: { call: call._id } });
  p.status = 'started';
  p.task = task;
  await team.log(p.agent, 'note', `Logged from the meeting: ${p.title}`, { task });
}

// Start a proposal from an older call, or cancel a logged one (only if it
// hasn't started running yet).
async function decide(id, pid, go, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  const p = call.proposals.id(pid);
  if (!p || p.status === 'skipped' || (go && p.status !== 'proposed')) throw Object.assign(new Error('That task was already handled'), { status: 409 });
  if (go) await startProposal(call, p, team);
  else {
    if (p.task) {
      const t = await AgentTask.findOneAndUpdate({ _id: p.task, call: call._id, status: 'queued' }, { $set: { status: 'skipped', summary: 'Cancelled by Michael on the call', finishedAt: new Date() } });
      if (!t && p.status === 'started' && await AgentTask.exists({ _id: p.task, call: call._id, status: { $ne: 'queued' } })) throw Object.assign(new Error('Too late to cancel: they have already started it'), { status: 409 });
    }
    p.status = 'skipped';
    await team.log(p.agent, 'note', `Cancelled by you: ${p.title}`, { task: p.task });
  }
  await call.save();
  await reportIfDone(call._id, team).catch(() => {});
  return call;
}

// Michael brings more agents into a live meeting. They say hello and give
// their take on where the meeting is now; a one-to-one becomes a meeting.
async function addMembers(id, add, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const crew = membersOf(call);
  const fresh = keys.filter((k) => (Array.isArray(add) ? add : []).includes(k) && !crew.includes(k));
  if (!fresh.length) throw Object.assign(new Error('They are already on the call'), { status: 400 });
  const members = keys.filter((k) => crew.includes(k) || fresh.includes(k));
  call.members = members;
  if (!call.chair && members.length > 1) call.chair = members.includes('bayo') ? 'bayo' : crew[0];
  call.transcript.push({ agent: 'you', to: 'team', text: `Bringing in ${names(fresh)}.`, at: new Date() });
  let r = null;
  if (isAiConfigured()) {
    const now = (call.agenda || []).find((x) => !x.done);
    r = await think(`${COMPANY}

Michael has just brought ${names(fresh)} into a live meeting with ${names(crew)}${call.topic ? ` about "${call.topic}"` : ''}. ${voice()}

${await briefing()}

${now ? `The meeting is on: ${now.title}\n` : ''}The meeting so far:
${say(call.transcript.slice(-20))}

Each newcomer says a quick hello and adds what their own area brings to what's being discussed right now, with a real number (1–2 lines each). Only ${names(fresh)} speak.

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${fresh.join('"|"')}", "text": string}], "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.7, timeoutMs: 40_000, thinking: 512 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, fresh);
  if (!lines.length) lines = fresh.map((k) => ({ agent: k, text: `${byKey[k].name} here, Michael. I'm caught up and ready.`, at: new Date() }));
  call.transcript.push(...lines);
  setPrompts(call, r);
  await call.save();
  await team.log(fresh[0], 'note', `Joined your meeting: ${call.topic || 'call with Michael'}`).catch(() => {});
  return { call, lines };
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

The meeting Michael called with the AI team is ending.${quiet ? ' (The chair has already closed it; the lines you write are not used, but the headline and what to remember are.)' : ''} ${voice()}
The call:
${say(call.transcript.slice(-40))}
Tasks agreed and logged: ${started.map((p) => `${byKey[p.agent].name}: ${p.title}`).join(' | ') || 'none'}

${byKey[lead].name} wraps up in one or two spoken lines (what was decided, who does what), thanks Michael.
Also list what the team must REMEMBER from this call for every future day: Michael's decisions, preferences, corrections and rules, and lessons learned (0–5 items, each one self-contained sentence, e.g. "Michael wants WhatsApp follow-ups for facility managers who open the pitch twice"). Only lasting things, not today's tasks, not slogans or mood ("war footing", "nobody rests"), not email addresses, and nothing the team already knows.
Return ONLY JSON: {"headline": string (one-line summary of the call), "lines": [{"agent": "${lead}", "text": string}], "remember": [{"text": string, "agent": string|null}]}`, { area: 'calls', temperature: 0.5, timeoutMs: 30_000, thinking: 1024 }).catch(() => null);
    if (r?.remember?.length) await remember(r.remember.map((x) => ({ text: x.text, agent: byKey[x.agent] ? x.agent : null })), 'call').catch(() => {});
  }
  const lines = quiet ? [] : cleanLines(r?.lines, crew);
  if (!quiet) call.transcript.push(...(lines.length ? lines : [{ agent: lead, text: `Thanks, Michael. ${started.length ? `${started.length} action${started.length === 1 ? '' : 's'} starting now.` : 'We\'ll keep going on the plan.'} Talk soon.`, at: new Date() }]));
  call.headline = r?.headline ? String(r.headline).slice(0, 200) : `Call with Michael · ${call.transcript.filter((l) => l.agent === 'you').length} questions · ${started.length} actions`;
  call.status = 'ended';
  call.endedAt = new Date();
  await call.save();
  await team.log(lead, 'done', `Meeting with you: ${call.headline}${started.length ? ` · ${started.length} task${started.length === 1 ? '' : 's'} logged` : ''}`);
  await reportIfDone(call._id, team).catch(() => {});
  return call;
}

// When every task agreed on a call is finished, the chair tells Michael:
// in the feed, live in the admin, and by email with what each one produced.
const OPEN = ['queued', 'running', 'needs_approval', 'approved'];
async function reportIfDone(callId, team) {
  const call = await TeamCall.findById(callId);
  if (!call || call.status !== 'ended' || call.tasksReportedAt) return;
  const ids = call.proposals.filter((p) => p.status === 'started' && p.task).map((p) => p.task);
  if (!ids.length) return;
  const tasks = await AgentTask.find({ _id: { $in: ids } }).lean();
  if (!tasks.length || tasks.some((t) => OPEN.includes(t.status))) return;
  const claimed = await TeamCall.updateOne({ _id: call._id, tasksReportedAt: null }, { $set: { tasksReportedAt: new Date() } });
  if (!claimed.modifiedCount) return;
  const lead = call.chair || (membersOf(call).includes('bayo') ? 'bayo' : membersOf(call)[0]);
  const done = tasks.filter((t) => t.status === 'done');
  const failed = tasks.filter((t) => t.status === 'failed');
  const text = `All ${tasks.length} task${tasks.length === 1 ? '' : 's'} from your meeting are finished${call.headline ? ` (${call.headline})` : ''}: ${done.length} done${failed.length ? `, ${failed.length} failed` : ''}${tasks.length - done.length - failed.length ? `, ${tasks.length - done.length - failed.length} cancelled` : ''}.`;
  await team.log(lead, 'done', text, { data: { call: String(call._id) } });
  team.emit?.('call-tasks-done', { call: String(call._id), text, agent: lead });
  await emailTasksDone(call, tasks, lead, team).catch((err) => team.log(lead, 'error', `Couldn't email you the meeting follow-up: ${err.message}`));
}

async function emailTasksDone(call, tasks, lead, team) {
  const { sendEmail, FROM } = require('../emailService');
  if (!process.env.RESEND_API_KEY) return;
  const to = await require('./meetings').recipients(team.settings);
  if (!to.length) return;
  const esc = (x) => String(x || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const TONE = { done: ['Done', '#067647'], failed: ['Failed', '#B42318'], skipped: ['Cancelled', '#475467'], rejected: ['Turned down', '#475467'] };
  const rows = tasks.map((t) => {
    const a = byKey[t.agent] || { name: t.agent, color: '#98A2B3' };
    const [label, tone] = TONE[t.status] || [t.status, '#475467'];
    const report = t.result?.report ? `<p style="margin:8px 0 0;font-size:13px;line-height:1.55;color:#334155;white-space:pre-wrap">${esc(String(t.result.report).slice(0, 1500))}</p>` : '';
    return `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #e2e8f0;border-left:4px solid ${a.color};border-radius:10px">
      <div style="font-size:14px;font-weight:700">${esc(a.name)}: ${esc(t.title)} <span style="font-size:12px;color:${tone}">· ${label}</span></div>
      <div style="margin-top:4px;font-size:13px;color:#475569">${esc(t.error || t.summary || '')}</div>${report}</div>`;
  }).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;color:#0f172a">
    <div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#059669">AREACONNECTOR AI TEAM</div>
    <h1 style="font-size:20px;margin:6px 0 4px">Everything from your meeting is done</h1>
    <p style="font-size:14px;color:#475569;margin:0 0 16px">${esc(byKey[lead]?.name || 'The team')} here. ${esc(call.headline || call.topic || '')}</p>
    ${rows}
    <p style="font-size:13px;color:#64748b">See every task: <a href="https://admin.area-connector.com/team" style="color:#059669">admin → AI team</a></p></div>`;
  await sendEmail({ from: FROM(), to, subject: `✅ All tasks from your meeting are done${call.topic ? `: ${call.topic}` : ''}`.slice(0, 180), html });
}

module.exports = { start, next, reply, debate, decide, addMembers, end, reportIfDone, replyPrompt, briefing };
