// A meeting Michael calls with the AI team (not the 09:00 standup): the
// chair greets him for the time of day and works on what he called it
// about, or asks. Michael asks anything, to everyone or to one agent, and
// they answer in character from the real numbers and the last 24 hours of
// work. "Debate it" makes them argue a question out and land on a decision.
// Every task agreed on the call is logged and started at once (Michael can
// cancel it); when they're all finished, the chair reports back to him.
// Agents can also ring Michael (ring()): the standup after it's held, Bayo
// for something urgent only he can unblock.

const TeamCall = require('../../models/TeamCall');
const AgentActivity = require('../../models/AgentActivity');
const AgentTask = require('../../models/AgentTask');
const { AGENTS, byKey, assignableList, handoffs, findJob } = require('./agents');
const { closest, similarity } = require('./similar');
const { think, investigate, isAiConfigured, COMPANY, remember, vet } = require('./brain');
const M = require('./metrics');

const keys = AGENTS.map((a) => a.key);
const CHAIR = 'bayo';
const KINDS = ['position', 'challenge', 'rebuttal', 'decision'];
const cleanLines = (lines, members = keys) => (Array.isArray(lines) ? lines : [])
  .filter((l) => byKey[l?.agent] && members.includes(l.agent) && l.text)
  .map((l) => ({ agent: l.agent, text: vet(l.text).slice(0, 700), at: new Date(), ...(KINDS.includes(l.kind) ? { kind: l.kind } : {}) }))
  .filter((l) => l.text);
// Never the same thing twice: a line that says nearly what was already said
// (on this call, or in the last few meetings) is dropped. A turn that was
// mostly repeats is asked again, once, with the repeats spelled out.
let saidCache = { at: 0, lines: [] };
async function recentlySaid() {
  if (Date.now() - saidCache.at < 60_000) return saidCache.lines;
  const calls = await TeamCall.find({ createdAt: { $gte: new Date(Date.now() - 3 * 864e5) } }).sort({ createdAt: -1 }).limit(5).select('transcript').lean();
  saidCache = { at: Date.now(), lines: calls.flatMap((c) => (c.transcript || []).filter((l) => l.agent !== 'you').map((l) => l.text)).slice(-200) };
  return saidCache.lines;
}
async function novel(call, lines) {
  const before = [...(call.transcript || []).filter((l) => l.agent !== 'you').map((l) => l.text), ...await recentlySaid()];
  const kept = [], dropped = [];
  for (const l of lines) {
    const dup = before.find((t) => similarity(t, l.text) >= 0.6);
    if (dup) dropped.push(l.text); else { kept.push(l); before.push(l.text); }
  }
  return { kept, dropped };
}
const NO_REPEAT = (dropped) => `\n\nYOU JUST REPEATED WHAT WAS ALREADY SAID (these lines were thrown away):\n${dropped.map((t) => `- ${t}`).join('\n')}\nWrite it again with NEW substance only: a different number, a named estate, prospect or customer, a concrete next step, a disagreement, or a decision. Never restate.`;

const membersOf = (call) => (call.members?.length ? call.members : keys);
const names = (ks) => ks.map((k) => byKey[k].name).join(', ').replace(/, ([^,]*)$/, ' and $1');
const onCall = (ks) => (ks.length === keys.length ? 'the whole team' : names(ks));
const leadOf = (crew) => (crew.includes(CHAIR) ? CHAIR : crew[0]);
const lagosHour = (d = new Date()) => Number(d.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false })) % 24;
const hello = () => { const h = lagosHour(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const fmtLagos = (d) => new Date(d).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'short', hour: '2-digit', minute: '2-digit' });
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
    TeamCall.find({ status: 'ended', createdAt: { $gte: new Date(now - 14 * 864e5) } }).sort({ createdAt: -1 }).limit(4).select('createdAt endedAt decisions transcript topic headline proposals agenda').lean(),
    AgentTask.find({ job: { $in: EMAIL_JOBS }, finishedAt: { $gte: new Date(now - 3 * 864e5) } }).select('agent job status result finishedAt').lean(),
    AgentTask.find({ job: { $in: EMAIL_JOBS }, status: 'needs_approval' }).select('agent job summary input.qa.heldBatch').lean(),
  ]);
  const sentSince = (t0, agent) => sends.filter((t) => new Date(t.finishedAt) >= t0 && (!agent || t.agent === agent)).reduce((n, t) => n + (t.result?.sent?.length || 0), 0);
  const day = new Date(now - 864e5);
  const byJob = {};
  for (const t of sends.filter((x) => new Date(x.finishedAt) >= day)) byJob[`${byKey[t.agent]?.name}:${t.job}`] = (byJob[`${byKey[t.agent]?.name}:${t.job}`] || 0) + (t.result?.sent?.length || 0);
  const ap = settings.autopilot || {};
  const fmt = fmtLagos;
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
    // What became of every task agreed there: the team picks up from here.
    const ids = (last.proposals || []).filter((p) => p.task).map((p) => p.task);
    const tasks = ids.length ? await AgentTask.find({ _id: { $in: ids } }).select('agent title status summary error').lean() : [];
    if (tasks.length) {
      lines.push('- What came of the tasks agreed there (continue from these; report results, not plans):');
      for (const t of tasks) lines.push(`  · ${byKey[t.agent]?.name}: ${t.title} → ${t.status === 'done' ? `DONE: ${String(t.summary || '').slice(0, 200)}` : t.status === 'failed' ? `FAILED: ${String(t.error || '').slice(0, 120)}` : t.status.toUpperCase()}`);
    }
    // Where we left off: the team remembers the last meeting as colleagues
    // do, what Michael said in his own words, and what was left open.
    lines.push(`\nWHERE WE LEFT OFF (the last meeting, ${fmt(last.createdAt)}${last.headline ? `: ${last.headline}` : ''}). Carry on from here, as people who were in the room:`);
    for (const l of (last.transcript || []).slice(-24)) lines.push(`  ${l.agent === 'you' ? 'Michael' : byKey[l.agent]?.name || l.agent}: ${String(l.text).replace(/\s+/g, ' ').slice(0, l.agent === 'you' ? 400 : 220)}`);
    const open = (last.agenda || []).filter((a) => !a.done).map((a) => a.title);
    if (open.length) lines.push(`- Left open last time (pick these up): ${open.join('; ')}`);
  }
  const michael = [...calls].reverse().flatMap((c) => (c.transcript || []).filter((l) => l.agent === 'you').map((l) => ({ t: l.text, at: c.createdAt }))).slice(-12);
  if (michael.length) lines.push(`\nWHAT MICHAEL TOLD THE TEAM IN RECENT MEETINGS (his words; never ask him again, act on them):\n${michael.map((m) => `- (${fmt(m.at)}) ${String(m.t).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')}`);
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
  const team = AGENTS.map((a) => `- "${a.key}": ${a.name}, ${a.role}. ${a.mission} Can actually do: ${a.jobs.filter((j) => j.key !== 'agreed-task').map((j) => j.title.toLowerCase()).join('; ')}; plus research and drafts (read-only).`).join('\n');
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
Talking sends nothing. Emails only go out through the email jobs (Tunde: outreach, follow-up, send-emails, to new prospects only; nobody emails older users or existing estates), after Funmi's automatic check, and Michael automatically gets a copy of every batch (nobody needs to promise to copy him, and nobody spells his address). To get emails out, add a send-emails action with a precise brief and say "I've queued it"; never "sent", "dispatching" or "firing off" unless THE RECEIPTS show it went.
Only claim work that THE RECEIPTS, the results or a finished task shows. Never say you built, tested, deployed, changed, fixed or sent anything otherwise: say "I'll…" and add it as an action. What each agent can really do is its jobs (above); nobody can change prices, edit the website or the app, change email templates or run paid ads.
You are talking to Michael: address him as Michael.
You remember the last meeting (WHERE WE LEFT OFF) and everything Michael told you: talk like colleagues continuing yesterday's conversation, in real time ("Since we spoke at 3pm…", "You asked me to…, here's where it is"). Never act as if it's the first meeting, never re-explain what Michael already knows, never ask him something he already answered.
Be a different meeting from the last one: start from THE RECEIPTS. If a promise didn't deliver, the owner owns it in one line (the number, the real reason) and proposes a changed approach; never re-announce the same plan. Every line adds something new: a fresh number, a named prospect or estate, a specific angle, a risk, or a decision. No war-footing slogans, no "nobody is resting", no filler.`;
const voice = () => `${clock()} This is a meeting Michael called, not the daily standup: no round of updates unless he asks. ${VOICE_RULES}`;
const ACTIONS = () => `When someone commits to doing something concrete, add it as an action using only these jobs (else leave actions empty):\n${assignableList()}`;
// Bayo runs a real growth review, not a quick chat: the whole funnel, each
// department accountable with numbers, decisions with owners.
const MIN_TURNS = 2; // exchanges on an agenda item before it can be closed
const AGENDA_RULE = (crew) => `Set 4–6 agenda items that together make a full growth review around what Michael raised: where the numbers stand (visitors, demos, sign-ups, paying Lagos estates, revenue), the biggest bottleneck in the funnel (visitors → demo or sign-up → activated site → paying), what each department on the call is doing about it with real numbers (marketing and social, content and SEO, sales and prospects, customers and activation, quality), what isn't working and must stop, and the decisions with owners, a number each must move and a deadline. Each item has an owner who is ON the call (${names(crew)}).`;
const ONLY_ON_CALL = (crew) => `Only ${names(crew)} ${crew.length === 1 ? 'is' : 'are'} on this call: never ask or address anyone else. If a teammate who isn't here is needed, the chair says so and gives them an action instead.`;

// Who's on the call can change mid-meeting: Michael lets someone go, or the
// chair brings in a teammate who's needed.
const ROSTER_RULE = (crew) => `Who's on the call can change: if Michael tells someone they can drop off (or leave, go, get on with it), that agent says one short goodbye line and goes in "roster.leave". If a teammate who is NOT on the call (${names(keys.filter((k) => !crew.includes(k))) || 'nobody'}) is genuinely needed right now, ${byKey[leadOf(crew)].name} says they're bringing them in and puts them in "roster.invite" (they join and speak next). Otherwise leave roster empty.`;
function applyRoster(call, r) {
  const crew = membersOf(call);
  const leave = (Array.isArray(r?.roster?.leave) ? r.roster.leave : []).filter((k) => crew.includes(k));
  const invite = (Array.isArray(r?.roster?.invite) ? r.roster.invite : []).filter((k) => byKey[k] && !crew.includes(k));
  let members = keys.filter((k) => (crew.includes(k) && !leave.includes(k)) || invite.includes(k));
  if (!members.length) members = crew; // someone always stays on
  if (members.join() === crew.join()) return null;
  call.members = members;
  if (call.chair && !members.includes(call.chair)) call.chair = members.length > 1 ? leadOf(members) : null;
  if (!call.chair && members.length > 1) call.chair = leadOf(members);
  return { left: leave.filter((k) => !members.includes(k)), joined: invite.filter((k) => members.includes(k)), members };
}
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
  const lead = leadOf(crew);
  const L = byKey[lead].name;
  const opening = solo
    ? `Michael has called ${L} (${byKey[lead].role}) for a one-to-one. ${L} greets him (right for the time of day) and ${about ? `gets straight into what he called about: "${about}". A sharp, honest take from the real numbers and a recommendation. 1–3 lines.` : 'gives a one-sentence headline on their area, then asks what he wants to talk about. 1–2 lines.'} All lines by ${L}.`
    : about
      ? `Michael has called ${onCall(crew)} into a meeting about: "${about}". ${L} greets him (right for the time of day) and frames the question in a sentence. Then the agents it concerns give their take with real numbers, challenge each other where it's weak, and ${L} says how they'll work through it. 3–8 lines; mark each line's kind: "position", "challenge", "rebuttal" or "decision". Only ${names(crew)} speak.`
      : `Michael has called ${onCall(crew)} into a meeting. ${L} greets him (right for the time of day), picks up from the last meeting in one or two sentences (what was agreed, what has really happened since per THE RECEIPTS, what's still open), and ENDS by asking Michael whether to carry on from there or cover something else (the last line must be that question). Nobody else speaks yet. 1–3 lines, all by ${L}.`;
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

${opening}
${voice()}

${brief}

${ACTIONS()}
Only add an action when someone clearly commits to it on the call.
${!solo && about ? `\n${AGENDA_RULE(crew)}\n` : ''}${ONLY_ON_CALL(crew)}
${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]${!solo && about ? ', "agenda": [{"title": string, "owner": string (agent key)}]' : ''}, "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.8, timeoutMs: 45_000, thinking: 1024 }).catch(() => null);
  }
  let lines = cleanLines(r?.lines, crew);
  if (!lines.length) lines = [{ agent: lead, text: `${hello()}, Michael. ${about ? `Let's get into it: ${about}.` : 'What would you like to cover?'}`, at: new Date() }];
  const chair = solo ? null : lead;
  const agenda = (Array.isArray(r?.agenda) ? r.agenda : []).filter((x) => x?.title).slice(0, 6).map((x) => ({ title: String(x.title).slice(0, 200), owner: crew.includes(x.owner) ? x.owner : chair }));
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
// When the agenda is done the chair hands back to Michael: only he ends it.
async function next(id, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') return { call, lines: [], done: true };
  const crew = membersOf(call);
  const chair = call.chair || leadOf(crew);
  const items = call.agenda || [];
  const needAgenda = !items.length; // Michael hasn't given a topic yet: build it from what he said
  const at = needAgenda ? 0 : items.findIndex((x) => !x.done);
  const last = call.transcript[call.transcript.length - 1];
  const michaelSpoke = last?.agent === 'you'; // and nobody has answered him yet
  if (at < 0 && call.wrappedAt && !michaelSpoke) return { call, lines: [], done: false, wrapped: true };
  const item = at >= 0 && !needAgenda ? items[at] : null;
  const turns = item?.turns || 0;
  const canClose = turns + 1 >= MIN_TURNS;
  let r = null;
  if (isAiConfigured()) {
    const prompt = `${COMPANY}

${byKey[chair].name} is chairing a live meeting with ${names(crew.filter((k) => k !== chair))}. Michael, the founder, is listening and may interrupt. ${voice()}
${ONLY_ON_CALL(crew)}
${chair === CHAIR ? 'How Bayo chairs: he is accountable for growth and drives the whole funnel, not one idea. He brings the real numbers, finds the narrowest step, makes each owner commit to a number and a date, challenges vague answers ("how many, by when, how will we know?"), connects departments (Kemi\'s articles into Ada\'s posts, Tunde\'s pitches, Ngozi\'s customers, Chidi\'s plan), and never lets an item close without a decision.' : ''}

${await briefing()}

Agenda:
${needAgenda ? `(none yet) ${AGENDA_RULE(crew)} Start on item 1.` : items.map((x, i) => `${i + 1}. ${x.done ? '[done] ' : i === at ? `[NOW, exchange ${turns + 1}] ` : ''}${x.title} (owner: ${byKey[x.owner]?.name || x.owner})`).join('\n')}

The meeting so far:
${say(call.transcript.slice(-30))}

Write the next part of the meeting (4–8 lines):
${michaelSpoke ? `- Michael just spoke: ${byKey[chair].name} deals with what he said first (answer it, or have the right agent answer), then steers back to the agenda.\n` : ''}- ${at >= 0 ? `${byKey[chair].name} drives ${needAgenda ? 'item 1' : `item ${at + 1}`}: asks the owner a pointed question by name, pushes for specifics and numbers; another agent challenges or builds on it${canClose ? '' : '. This item has only just started: dig into it properly, do NOT close it yet'}` : `The agenda is finished: ${byKey[chair].name} sums up every decision (owner, number, deadline) and asks Michael whether there's anything else he wants to cover. Do not say goodbye or end the meeting: Michael ends it`}.
- Every commitment becomes an action from the job list, starting now.
- Keep it moving like a real war room: no small talk, no repeating what was already said, real disagreement when it's warranted.
${at >= 0 ? `Set "itemDone": true only when item ${at + 1} has been properly settled with a decision${canClose ? '' : ' (not possible this turn)'}.` : ''}

${ACTIONS()}
${ROSTER_RULE(crew)}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"|null}], "roster": {"leave": [string], "invite": [string]}, "itemDone": boolean, "decision": {"summary": string, "why": string, "owner": string, "metric": string, "deadline": string} | null, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}]${needAgenda ? ', "agenda": [{"title": string, "owner": string (agent key)}]' : ''}, "prompts": {"debate": [string, string], "ask": [string, string]}}`;
    r = await think(prompt, { area: 'calls', temperature: 0.8, timeoutMs: 60_000, thinking: 2048 }).catch(() => null);
    if (r) r._prompt = prompt;
  }
  let { kept: lines, dropped } = await novel(call, cleanLines(r?.lines, crew));
  if (dropped.length && lines.length < 3 && isAiConfigured() && r?._prompt) {
    const again = await think(`${r._prompt}${NO_REPEAT(dropped)}`, { area: 'calls', temperature: 0.9, timeoutMs: 45_000, thinking: 1024 }).catch(() => null);
    if (again?.lines) { r = { ...r, ...again }; lines = (await novel(call, cleanLines(again.lines, crew))).kept; }
  }
  if (!lines.length) return { call, lines: [], done: false, error: 'The meeting stalled for a moment' };
  call.transcript.push(...lines);
  if (needAgenda) {
    call.agenda = (Array.isArray(r?.agenda) ? r.agenda : []).filter((x) => x?.title).slice(0, 6).map((x) => ({ title: String(x.title).slice(0, 200), owner: crew.includes(x.owner) ? x.owner : chair }));
    if (!call.agenda.length) call.agenda.push({ title: 'What Michael raised', owner: chair });
  }
  if (at >= 0 && call.agenda[at]) {
    call.agenda[at].turns = (call.agenda[at].turns || 0) + 1;
    // An item closes only after a real discussion (never on its first exchange).
    if (r?.itemDone && call.agenda[at].turns >= MIN_TURNS) call.agenda[at].done = true;
  }
  if (at < 0) call.wrappedAt = new Date();
  const d = r?.decision;
  if (vet(d?.summary)) call.decisions.push({ topic: call.agenda[at]?.title || 'Meeting', summary: vet(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
  // The chair puts people to work: agreed tasks are logged and start now.
  const started = await logAgreed(call, cleanActions(r?.actions, chair), team);
  const roster = applyRoster(call, r);
  setPrompts(call, r);
  call.markModified('agenda');
  await call.save();
  return { call, lines, done: false, wrapped: at < 0, started: started.length, roster };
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
3. ${byKey[leadOf(debaters)].name} calls the decision: what we do, who owns it, the number it must move and by when (within 7 days) (kind "decision").
No fake consensus and no fence-sitting: the winner must be the move most likely to produce demos, trials or paying estates soonest. 7–12 lines. Only ${names(debaters)} speak, and they address only each other and Michael.

${ACTIONS()}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${debaters.join('"|"')}", "text": string, "kind": "position"|"challenge"|"rebuttal"|"decision"}], "decision": {"summary": string, "why": string, "owner": string (agent key), "metric": string, "deadline": string}, "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}], "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.8, timeoutMs: 45_000, thinking: 2048 }).catch(() => null);
  }
  let lines = (await novel(call, cleanLines(r?.lines, debaters))).kept;
  if (!lines.length) lines = [{ agent: debaters[0], text: isAiConfigured() ? 'We couldn\'t get the debate going just now, Michael. Ask again and we\'ll go at it.' : 'Gemini is off, so we can\'t debate right now.', at: new Date() }];
  call.transcript.push(...lines);
  const proposals = await logAgreed(call, cleanActions(r?.actions), team);
  const d = r?.decision;
  setPrompts(call, r);
  if (vet(d?.summary)) call.decisions.push({ topic: q, summary: vet(d.summary).slice(0, 400), why: String(d.why || '').slice(0, 400), owner: byKey[d.owner] ? d.owner : '', metric: String(d.metric || '').slice(0, 200), deadline: String(d.deadline || '').slice(0, 80) });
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

${ONLY_ON_CALL(crew)}
Answer as the call would: ${addressed === 'team' ? 'the one to three agents it concerns answer, most relevant first' : `${byKey[addressed].name} answers first; another agent only chips in if they really add something`}. Bayo steers when it's about priorities or the goal. Funmi speaks up whenever accuracy, risk or quality is involved, and pushes back if something is a bad idea. Agents may respond to each other. If Michael asks for something done, the right agent confirms what they'll do and when. 1–4 lines in total.

${ACTIONS()}

When agents disagree, they say so and argue it briefly with data; the best idea wins, not the politest.
${ROSTER_RULE(crew)}

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object, "by": string}], "roster": {"leave": [string], "invite": [string]}, "prompts": {"debate": [string, string], "ask": [string, string]}}`;
};

async function reply(id, text, to = 'team', team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status !== 'live') throw Object.assign(new Error('This call has ended'), { status: 409 });
  const crew = membersOf(call);
  const addressed = byKey[to] && crew.includes(to) ? to : crew.length === 1 ? crew[0] : 'team';
  const mine = { agent: 'you', to: addressed, text: String(text).trim().slice(0, 1000), at: new Date() };
  call.transcript.push(mine);
  call.wrappedAt = undefined; // he has more to cover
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
  let { kept: lines, dropped } = await novel(call, cleanLines(r?.lines, crew));
  if (dropped.length && !lines.length && isAiConfigured()) {
    const again = await think(`${replyPrompt(call.transcript, mine, addressed, await briefing(), crew)}${NO_REPEAT(dropped)}`, { area: 'calls', temperature: 0.8, timeoutMs: 30_000, thinking: 512 }).catch(() => null);
    if (again?.lines) { r = { ...r, ...again }; lines = (await novel(call, cleanLines(again.lines, crew))).kept; }
  }
  if (!lines.length) {
    const a = byKey[addressed] || byKey[leadOf(crew)];
    lines = [{ agent: a.key, text: isAiConfigured() ? 'Sorry Michael, I lost you for a second there. Could you say that again?' : `I can't think out loud right now (Gemini is off), but I've noted it and we'll pick it up at the next standup.`, at: new Date() }];
  }
  if (checked.length) lines[0].checked = checked.slice(0, 6);
  call.transcript.push(...lines);
  const proposals = await logAgreed(call, cleanActions(r?.actions), team);
  const roster = applyRoster(call, r);
  setPrompts(call, r);
  await call.save();
  await AgentActivity.create({ agent: 'you', kind: 'note', text: mine.text.slice(0, 600), data: { to: addressed, call: String(call._id) } }).catch(() => {});
  return { call, lines, proposals, roster };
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
  const input = { ...(p.input || {}), depth: 1 };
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
  if (!call.chair && members.length > 1) call.chair = leadOf(members);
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

// Michael reopens a meeting that ended: the chair picks up exactly where it
// stopped, with what has happened since (tasks finished, numbers moved).
async function resume(id, team) {
  const call = await TeamCall.findById(id);
  if (!call) throw Object.assign(new Error('Call not found'), { status: 404 });
  if (call.status === 'live') return { call, lines: [] };
  const crew = membersOf(call);
  const lead = call.chair || leadOf(crew);
  const ids = call.proposals.filter((p) => p.task).map((p) => p.task);
  const tasks = ids.length ? await AgentTask.find({ _id: { $in: ids } }).select('agent title status summary error').lean() : [];
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

Michael has reopened a meeting that ended ${call.endedAt ? fmtLagos(call.endedAt) : 'earlier'}${call.topic ? ` about "${call.topic}"` : ''}, with ${onCall(crew)}. ${voice()}
${ONLY_ON_CALL(crew)}

${await briefing()}

How it ended:
${say(call.transcript.slice(-16))}
Decisions: ${(call.decisions || []).map((d) => `${byKey[d.owner]?.name || 'team'}: ${d.summary}`).join(' | ') || 'none'}
What became of the tasks agreed: ${tasks.map((t) => `${byKey[t.agent]?.name}: ${t.title} → ${t.status}${t.summary ? ` (${String(t.summary).slice(0, 160)})` : ''}`).join(' | ') || 'none were agreed'}

${byKey[lead].name} welcomes Michael back and picks up exactly where it left off: in one or two lines, what has happened since (results, with real numbers, and anything that failed), then the owner of the most important open point says where it stands. Then ${byKey[lead].name} asks Michael what he wants to take further. 2–4 lines. Nothing already said in the meeting.

${PROMPTS_RULE}
Return ONLY JSON: {"lines": [{"agent": "${crew.join('"|"')}", "text": string}], "prompts": {"debate": [string, string], "ask": [string, string]}}`, { area: 'calls', temperature: 0.7, timeoutMs: 45_000, thinking: 1024 }).catch(() => null);
  }
  let lines = (await novel(call, cleanLines(r?.lines, crew))).kept;
  if (!lines.length) lines = [{ agent: lead, text: `Welcome back, Michael. ${tasks.length ? `${tasks.filter((t) => t.status === 'done').length} of the ${tasks.length} tasks from last time are done. ` : ''}Where would you like to pick up?`, at: new Date() }];
  call.status = 'live';
  call.endedAt = undefined;
  call.wrappedAt = undefined;
  call.tasksReportedAt = undefined;
  call.ringing = false;
  call.transcript.push({ agent: 'you', to: 'team', text: 'Let\'s pick this meeting up again.', at: new Date() }, ...lines);
  setPrompts(call, r);
  await call.save();
  await team.log(lead, 'note', `Reopened your meeting: ${call.topic || call.headline || 'call with Michael'}`).catch(() => {});
  return { call, lines };
}

// An agent rings Michael: a live call that waits for him, shown anywhere in
// the admin (and emailed when it's urgent). One urgent ring every 2 hours at
// most, none at night (08:00–21:00 Lagos); the standup rings once a day.
// Unanswered rings end after 20 minutes (runner.closeIdleCalls).
async function ring({ agent = CHAIR, reason, topic, members, urgent = false, opening }, team) {
  if (!byKey[agent] || !reason) return null;
  const h = lagosHour();
  if (h < 8 || h >= 21) return null;
  if (await TeamCall.exists({ status: 'live', ringing: true })) return null;
  if (urgent && await TeamCall.exists({ urgent: true, calledBy: { $exists: true }, createdAt: { $gte: new Date(Date.now() - 2 * 36e5) } })) return null;
  const crew = keys.filter((k) => (members?.length ? members : [agent]).includes(k) || k === agent);
  const call = await TeamCall.create({
    startedBy: agent, topic: String(topic || reason).slice(0, 500), members: crew, chair: crew.length > 1 ? leadOf(crew) : null,
    ringing: true, calledBy: agent, reason: String(reason).slice(0, 400), urgent,
    transcript: [{ agent, text: String(opening || `Michael, it's ${byKey[agent].name}. ${reason}`).slice(0, 700), at: new Date() }],
  });
  await team.log?.(agent, 'alert', `📞 Calling you${urgent ? ' (urgent)' : ''}: ${reason}`.slice(0, 500), { data: { call: String(call._id) } });
  team.emit?.('ring', { call: String(call._id), agent, reason, urgent });
  if (urgent && process.env.RESEND_API_KEY) {
    const to = await require('./meetings').recipients(team.settings).catch(() => []);
    const { sendEmail, FROM } = require('../emailService');
    const esc = (x) => String(x || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    if (to.length) await sendEmail({ from: FROM(), to, subject: `📞 ${byKey[agent].name} needs you on a call: ${String(reason).slice(0, 80)}`,
      html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;color:#0f172a"><div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#059669">AREACONNECTOR AI TEAM</div><p style="font-size:15px"><b>${esc(byKey[agent].name)}</b> (${esc(byKey[agent].role)}) is calling you (${fmtLagos(new Date())}):</p><p style="font-size:15px;line-height:1.5">${esc(reason)}</p><p><a href="https://admin.area-connector.com/team/call?join=${call._id}" style="color:#059669;font-weight:700">Join the call</a> (it waits 20 minutes).</p></div>` }).catch(() => {});
  }
  return call;
}

// Michael picks up.
async function answer(id) {
  return TeamCall.findOneAndUpdate({ _id: id, status: 'live' }, { $set: { ringing: false } }, { new: true });
}

// Ending is immediate: the call is over the moment Michael (or the idle
// timer) ends it, with nothing more said. The headline, what to remember
// and any agreed work are written up straight after, in the background.
async function end(id, team) {
  const call = await TeamCall.findOneAndUpdate({ _id: id, status: 'live' }, { $set: { status: 'ended', endedAt: new Date(), ringing: false } }, { new: true });
  if (!call) {
    const was = await TeamCall.findById(id);
    if (!was) throw Object.assign(new Error('Call not found'), { status: 404 });
    return was;
  }
  realityCache.at = 0; // the next meeting picks up from this one straight away
  wrapUp(call._id, team).catch((err) => console.error('[team call] wrap-up failed:', err.message));
  return call;
}

async function wrapUp(id, team) {
  const call = await TeamCall.findById(id);
  // Whatever wasn't skipped was agreed on the call.
  for (const p of call.proposals.filter((x) => x.status === 'proposed')) await startProposal(call, p, team);
  const started = call.proposals.filter((p) => p.status === 'started');
  const lead = call.chair || leadOf(membersOf(call));
  const spoke = call.transcript.some((l) => l.agent === 'you');
  let r = null;
  if (isAiConfigured() && spoke) {
    r = await think(`${COMPANY}

A meeting Michael had with the AI team has just ended.
The call:
${say(call.transcript.slice(-40))}
Tasks agreed and logged: ${started.map((p) => `${byKey[p.agent].name}: ${p.title}`).join(' | ') || 'none'}

List what the team must REMEMBER from this call for every future day: Michael's decisions, preferences, corrections and rules, and lessons learned (0–5 items, each one self-contained sentence, e.g. "Michael wants WhatsApp follow-ups for facility managers who open the pitch twice"). Only lasting things, not today's tasks, not slogans or mood ("war footing", "nobody rests"), not email addresses, and nothing the team already knows.
Return ONLY JSON: {"headline": string (one-line summary of the call), "remember": [{"text": string, "agent": string|null}]}`, { area: 'calls', temperature: 0.4, timeoutMs: 45_000, thinking: 1024 }).catch(() => null);
    if (r?.remember?.length) await remember(r.remember.map((x) => ({ text: x.text, agent: byKey[x.agent] ? x.agent : null })), 'call').catch(() => {});
  }
  call.headline = r?.headline ? String(r.headline).slice(0, 200)
    : spoke ? `Call with Michael · ${call.transcript.filter((l) => l.agent === 'you').length} questions · ${started.length} actions`
      : `${call.topic || 'Call'} (Michael didn't join)`;
  await call.save();
  realityCache.at = 0;
  await team.log(lead, 'done', `Meeting with you: ${call.headline}${started.length ? ` · ${started.length} task${started.length === 1 ? '' : 's'} logged` : ''}`);
  await reportIfDone(call._id, team).catch(() => {});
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
  const lead = call.chair || leadOf(membersOf(call));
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

module.exports = { start, next, reply, debate, decide, addMembers, resume, ring, answer, end, reportIfDone, replyPrompt, briefing };
