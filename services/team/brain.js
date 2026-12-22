// The AI team's thinking: Gemini with a JSON answer, a time limit and one
// retry. Every caller has a plain fallback, so the team keeps working (and
// reporting) when Gemini is off or down.
//   think()        one answer. smart: true uses the stronger model (calls,
//                  audits, plans, meetings) and falls back to the fast one.
//   investigate()  lets an agent look things up first (tools.js) through
//                  Gemini function calling, then answer in JSON.
//   memory         lessons and decisions the team keeps (calls, Michael's
//                  instructions, Funmi's audits), fed into every prompt.

const { GoogleGenerativeAI } = require('@google/generative-ai');
const { PRODUCT_FACTS } = require('../blogWriter');

const MODEL = process.env.TEAM_MODEL || 'gemini-2.5-flash';
const SMART_MODEL = process.env.TEAM_SMART_MODEL || 'gemini-2.5-pro';
const isAiConfigured = () => Boolean(process.env.GEMINI_API_KEY);

let client;
const getClient = () => {
  if (!isAiConfigured()) throw new Error('GEMINI_API_KEY not set');
  client = client || new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  return client;
};
const parseJson = (raw) => {
  const text = String(raw || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try { return JSON.parse(text); } catch {
    const m = text.match(/[[{][\s\S]*[\]}]/);
    if (m) return JSON.parse(m[0]);
    throw new Error('Gemini returned no JSON');
  }
};
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('Gemini took too long')), ms))]);

async function think(prompt, { temperature = 0.7, timeoutMs = 60_000, search = false, smart = false, thinking, memory = true, area = 'team' } = {}) {
  const run = async (modelName, ms) => {
    const model = getClient().getGenerativeModel({
      model: modelName,
      ...(search ? { tools: [{ googleSearch: {} }] } : {}),
      generationConfig: { ...(search ? { temperature } : { responseMimeType: 'application/json', temperature }), ...(thinking != null ? { thinkingConfig: { thinkingBudget: thinking } } : {}) },
    });
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await withTimeout(model.generateContent(`${memory ? await memoryText() : ""}${prompt}`), ms);
        require('./usage').record(modelName, res, search ? 'search' : area);
        return parseJson(res.response.text());
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    throw lastErr;
  };
  if (smart && SMART_MODEL !== MODEL) {
    try { return await run(SMART_MODEL, Math.max(timeoutMs, 90_000)); } catch (err) { console.warn(`[team] ${SMART_MODEL} failed (${err.message}), using ${MODEL}`); }
  }
  return run(MODEL, timeoutMs);
}

// Look things up, then answer: up to `rounds` rounds of tool calls before the
// final JSON. Returns { answer, lookups: [{ name, args }] }.
async function investigate(prompt, { temperature = 0.5, timeoutMs = 100_000, rounds = 4, smart = true, thinking, area = 'team' } = {}) {
  const T = require('./tools');
  const started = Date.now();
  const attempt = async (modelName) => {
    const model = getClient().getGenerativeModel({
      model: modelName,
      tools: [{ functionDeclarations: T.declarations() }],
      generationConfig: { temperature, ...(thinking != null ? { thinkingConfig: { thinkingBudget: thinking } } : {}) },
    });
    // History kept by hand: this SDK sends tool results as role "function",
    // which the API no longer accepts; they go back as a "user" turn.
    const contents = [{ role: 'user', parts: [{ text: `${await memoryText()}${prompt}

You can look up the company's real data with the tools before you answer: check the facts you'll rely on instead of guessing (a couple of focused lookups beat many). When you have what you need, answer with ONLY the JSON asked for, no other text.` }] }];
    const lookups = [];
    const send = async (ms) => {
      const res = await withTimeout(model.generateContent({ contents }), ms);
      require('./usage').record(modelName, res, area);
      const content = res.response.candidates?.[0]?.content;
      if (content?.parts?.length) contents.push({ role: 'model', parts: content.parts });
      return res;
    };
    let res = await send(timeoutMs);
    for (let i = 0; i < rounds; i++) {
      const calls = res.response.functionCalls?.() || [];
      if (!calls.length) break;
      const left = timeoutMs - (Date.now() - started);
      if (left < 15_000) break;
      const parts = [];
      for (const c of calls.slice(0, 4)) {
        lookups.push({ name: c.name, args: c.args });
        const safe = JSON.parse(JSON.stringify((await T.call(c.name, c.args)) ?? {}));
        parts.push({ functionResponse: { name: c.name, response: Array.isArray(safe) ? { rows: safe } : safe } });
      }
      contents.push({ role: 'user', parts });
      res = await send(left);
    }
    // Out of rounds while still asking: make it answer now.
    if ((res.response.functionCalls?.() || []).length) {
      contents.push({ role: 'user', parts: [{ text: 'No more lookups. Answer now with ONLY the JSON asked for.' }] });
      res = await send(30_000);
    }
    return { answer: parseJson(res.response.text()), lookups };
  };
  if (smart && SMART_MODEL !== MODEL) {
    try { return await attempt(SMART_MODEL); } catch (err) { console.warn(`[team] investigate on ${SMART_MODEL} failed (${err.message}), using ${MODEL}`); }
  }
  return attempt(MODEL);
}

// What Michael said on a call, from a recording (WAV from the browser):
// works in every browser, unlike the browser's own speech service.
async function transcribe(buffer, mimeType = 'audio/wav') {
  const model = getClient().getGenerativeModel({ model: MODEL, generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } } });
  const res = await withTimeout(model.generateContent([
    { inlineData: { mimeType, data: buffer.toString('base64') } },
    { text: 'Transcribe exactly what the speaker says. They are a Nigerian founder talking to their team; it may include Nigerian English or Pidgin and names like Bayo, Chidi, Ada, Tunde, Kemi, Ngozi, Funmi, AreaConnector, Lekki, Ajah. Return ONLY the words spoken, no labels or notes. If nothing intelligible is said, return an empty string.' },
  ]), 30_000);
  require('./usage').record(MODEL, res, 'calls');
  return res.response.text().replace(/^["'\s]+|["'\s]+$/g, '').trim();
}

// ── Team memory ─────────────────────────────────────────────────────
// [{ text, by, agent?, at }]: decisions and lessons, newest last, max 40.
const MEMORY_KEY = 'team.memory';
let memCache = { at: 0, rows: [] };
async function getMemory() {
  if (Date.now() - memCache.at < 60_000) return memCache.rows;
  const AppConfig = require('../../models/AppConfig');
  memCache = { at: Date.now(), rows: (await AppConfig.findOne({ key: MEMORY_KEY }).lean())?.value || [] };
  return memCache.rows;
}
// Michael's address gets misheard ("orizv"): memory always holds the real one.
const MICHAEL_EMAIL = 'orizu1996@gmail.com';
const fixFacts = (t) => String(t).replace(/\bori[a-z]{1,2}1996@gmail\.com/gi, MICHAEL_EMAIL);
// A new rule replaces an older one that says nearly the same (newest wins),
// so the memory never fills with copies or keeps a rule Michael overturned.
// Chit-chat ("Michael: how far") isn't a rule and isn't kept.
async function remember(items, by) {
  const AppConfig = require('../../models/AppConfig');
  const { similarity } = require('./similar');
  let rows = [...await getMemory()];
  const fresh = (Array.isArray(items) ? items : [items])
    .map((x) => (typeof x === 'string' ? { text: x } : x))
    .filter((x) => x?.text && String(x.text).replace(/^Michael:\s*/i, '').split(/\s+/).length >= 5)
    .map((x) => ({ text: fixFacts(String(x.text)).slice(0, 300), agent: x.agent || null, by, at: new Date() }));
  if (!fresh.length) return rows;
  for (const f of fresh) {
    rows = rows.filter((r) => similarity(r.text, f.text) < 0.5);
    rows.push(f);
  }
  const next = rows.slice(-40);
  await AppConfig.updateOne({ key: MEMORY_KEY }, { $set: { value: next } }, { upsert: true });
  memCache = { at: Date.now(), rows: next };
  return next;
}

// Rewrite the whole memory as a short, consistent rulebook: merge repeats,
// newest wins where rules conflict, drop chit-chat and finished one-offs.
async function consolidate({ dryRun = false } = {}) {
  const AppConfig = require('../../models/AppConfig');
  const rows = await getMemory();
  if (rows.length < 6 || !isAiConfigured()) return rows;
  const r = await think(`${COMPANY}

This is the AI team's memory: rules and lessons from Michael (the founder), calls and audits, oldest first.
${rows.map((x, i) => `${i + 1}. [${x.at ? new Date(x.at).toISOString().slice(0, 16) : '?'}${x.agent ? ` · ${x.agent}` : ''} · by ${x.by || '?'}] ${x.text}`).join('\n')}

Rewrite it as a clean rulebook of at most 20 rules:
- merge rules that say the same thing into one;
- where two rules conflict, the NEWER one wins and the older is dropped (e.g. a later order to post again overrides an earlier pause);
- drop chit-chat, questions and one-off requests that are already done;
- never turn "send Michael a copy" into "wait for Michael's approval": sales and customer emails go out on autopilot once Funmi passes them;
- drop slogans and mood ("war footing", "24/7 focus", "nobody rests") unless they set a concrete rule; drop rules about problems that have since been fixed (e.g. a pause because of an error that is resolved);
- each rule is one self-contained sentence, tagged with the agent it applies to (or null for everyone).
Return ONLY JSON: {"rules": [{"text": string, "agent": "bayo"|"chidi"|"ada"|"tunde"|"kemi"|"ngozi"|"funmi"|null}]}`, { temperature: 0.1, smart: true, memory: false }).catch(() => null);
  const rules = (r?.rules || []).filter((x) => x?.text).slice(0, 20).map((x) => ({ text: fixFacts(String(x.text)).slice(0, 300), agent: x.agent || null, by: 'consolidated', at: new Date() }));
  if (rules.length < 3 || dryRun) return rules.length < 3 ? rows : rules;
  await AppConfig.updateOne({ key: MEMORY_KEY }, { $set: { value: rules } }, { upsert: true });
  memCache = { at: Date.now(), rows: rules };
  return rules;
}
async function forget(index) {
  const AppConfig = require('../../models/AppConfig');
  const rows = [...(await getMemory())];
  rows.splice(Number(index), 1);
  await AppConfig.updateOne({ key: MEMORY_KEY }, { $set: { value: rows } }, { upsert: true });
  memCache = { at: Date.now(), rows };
  return rows;
}
async function memoryText() {
  const [rows, promised, playbook, done, lead] = await Promise.all([getMemory().catch(() => []), promises().catch(() => ''), require('./learn').playbookText().catch(() => ''), resultsText().catch(() => ''), leadText().catch(() => '')]);
  const rules = rows.length ? `WHAT THE TEAM HAS LEARNED AND AGREED (follow these; newest last):\n${rows.map((r) => `- ${r.agent ? `[${r.agent}] ` : ''}${r.text}`).join('\n')}\n\n` : '';
  return `${lead}${rules}${done}${playbook}${promised}`;
}

// The results of the team's own work (results.js), so every prompt starts
// from outcomes rather than activity.
let resultsCache = { at: 0, text: '' };
async function resultsText() {
  if (Date.now() - resultsCache.at < 5 * 60_000) return resultsCache.text;
  const R = require('./results');
  resultsCache = { at: Date.now(), text: `${R.resultsBrief(await R.results(7))}\n\n` };
  return resultsCache.text;
}

// Bayo's milestones for the week and his latest verdict on each agent:
// every agent sees them, so the targets and the warnings drive the work.
async function leadText() {
  const AppConfig = require('../../models/AppConfig');
  const [ms, card] = await Promise.all(['team.milestones', 'team.scorecard'].map((key) => AppConfig.findOne({ key }).lean().then((d) => d?.value || null)));
  const parts = [];
  if (ms?.items?.length) parts.push(`THIS WEEK'S MILESTONES, set by Bayo (week of ${ms.week}); everything you do should move one of these:\n${ms.items.map((m) => `- ${m.title} (owner ${m.owner}; from ${m.baseline} to ${m.target})${m.status ? ` [${m.status}]` : ''}`).join('\n')}`);
  parts.push((await require('./ranks').ranksText().catch(() => '')).trim());
  if (card?.agents) parts.push(`BAYO'S LATEST SCORECARD (${String(card.at).slice(0, 10)}): ${Object.entries(card.agents).map(([k, v]) => `${k} ${v.grade}${v.strikes ? ` (${v.strikes} strike${v.strikes === 1 ? '' : 's'} this week)` : ''}: ${v.note}`).join(' | ')}`);
  return parts.filter(Boolean).length ? `${parts.filter(Boolean).join('\n\n')}\n\n` : '';
}

// What the team has promised Michael and not delivered yet: decisions from
// the last week's meetings (owner, number, deadline) and the agreed work
// still open. Fed into every prompt so nobody forgets what they owe.
let promiseCache = { at: 0, text: '' };
async function promises() {
  if (Date.now() - promiseCache.at < 60_000) return promiseCache.text;
  const TeamCall = require('../../models/TeamCall');
  const AgentTask = require('../../models/AgentTask');
  const AppConfig = require('../../models/AppConfig');
  const [calls, open, exps, sends] = await Promise.all([
    TeamCall.find({ createdAt: { $gte: new Date(Date.now() - 7 * 864e5) }, 'decisions.0': { $exists: true } }).sort({ createdAt: -1 }).limit(6).select('decisions').lean(),
    AgentTask.find({ source: { $ne: 'schedule' }, status: { $in: ['queued', 'running', 'needs_approval'] } }).sort({ createdAt: 1 }).limit(15).select('agent title status').lean(),
    AppConfig.findOne({ key: 'team.experiments' }).lean().then((d) => (d?.value || []).filter((x) => x.status === 'running')),
    AgentTask.find({ job: { $in: ['outreach', 'follow-up', 'health', 'send-emails'] }, finishedAt: { $gte: new Date(Date.now() - 7 * 864e5) } }).select('agent result.sent finishedAt').lean(),
  ]);
  // Each promise carries its receipt, so nobody re-announces one that never happened.
  const sentSince = (at, agent) => sends.filter((t) => new Date(t.finishedAt) >= new Date(at) && (!agent || t.agent === agent)).reduce((n, t) => n + (t.result?.sent?.length || 0), 0);
  const receipt = (d) => (/email|dispatch|send|outreach|pitch|reactivat|re-engag/i.test(d.summary) && d.at ? ` · RECEIPT: ${sentSince(d.at, d.owner || undefined)} emails actually sent since it was promised` : '');
  const { similarity } = require('./similar');
  const decisions = [];
  for (const d of calls.flatMap((c) => c.decisions || [])) {
    if (decisions.length < 8 && !decisions.some((x) => similarity(x.summary, d.summary) >= 0.5)) decisions.push(d);
  }
  const lines = [
    ...decisions.map((d) => `- [${d.owner || 'team'}] ${d.summary}${d.metric ? ` · must move: ${d.metric}` : ''}${d.deadline ? ` · by ${d.deadline}` : ''}${receipt(d)}`),
    ...exps.map((x) => `- [${x.owner}${x.helpers?.length ? ` with ${x.helpers.join(', ')}` : ''}] experiment: ${x.title}${x.metric ? ` · must move: ${x.metric}` : ''}`),
    ...open.map((t) => `- [${t.agent}] ${t.status === 'needs_approval' ? 'waiting for Michael' : t.status}: ${t.title}`),
  ];
  promiseCache = { at: Date.now(), text: lines.length ? `WHAT THE TEAM HAS PROMISED MICHAEL AND NOT YET DELIVERED (you own the ones tagged with your name: keep working them until the number moves, and say honestly where each one stands; a promise with a RECEIPT of 0 failed as done so far: change the approach, don't repeat it):\n${lines.join('\n')}\n\n` : '' };
  return promiseCache.text;
}

// An object so the price lines are read fresh each time it's interpolated
// (sector prices are adjustable from the admin).
const COMPANY = { toString: () => `AreaConnector (area-connector.com) is a young Nigerian startup, founded in Lagos in August 2026 by Michael Orizu. The company's biggest problem right now is LOW VISIBILITY: too few people know it exists. Everything the team does should get more of the right people (estate managers, school owners, university administrators, hotel and hospital managers, industrial site managers) to see it, visit the site, book a demo or start the 14-day free trial.

THE PLAN (set by Michael, 13 December 2026) — every agent works to it:
1. Win Lagos estates first. Goal: 25 paying Lagos estates by 13 March 2027. All marketing, content and sales go behind estates (Lekki–Ajah corridor, Ikoyi, Victoria Island, Magodo, Gbagada, Ikeja GRA, Surulere, Yaba). Schools, universities, hotels, industrial sites and hospitals stay in the product but are not the marketing focus yet.
2. Sell through people who control many sites: facility management companies (one manager runs 10–30 estates), private security companies that guard estates, property developers (bundle AreaConnector at handover), and residents' association chairmen. Not government ministries.
3. Every visitor pass is an advert: passes shared on WhatsApp invite the visitor to get AreaConnector for their own estate.
4. Become the money layer: service charge and levy collection through Paystack is the lock-in.
5. Claim the category: "Nigeria's estate operating system". Proof first (flagship estates, real numbers), then press (TechCabal, Nairametrics, BusinessDay) and professional bodies (NIESV, facility-management associations).
6. Then Abuja and Port Harcourt (months 6–12), then Accra and Nairobi (18–24 months).
7. Pipeline volume (Michael, 18 December 2026): 100–200 fresh, verified leads EVERY DAY, emailed and followed up. Sade (lead researcher, sales office) finds them across every site type we sell (estates first, plus schools, universities, hotels, hospitals and industrial sites) in Lagos first, then Abuja, Port Harcourt and Ibadan; Tunde emails and follows up. Estates stay the marketing and content focus; sales prospects every site type.
8. The team runs itself, around the clock. Michael wants a world-class team that moves the company towards a billion-dollar business without being pushed: Bayo sets and resets the milestones and hands out the work, everyone does their part without waiting to be asked, and Michael only gets what truly needs him (money, legal, a big customer's decision).

Only these product facts are true; never claim anything beyond them:
${PRODUCT_FACTS}

Never invent numbers, customers, testimonials or results. Use the real figures you're given.

HOW YOU WORK AND REPORT (this is real-time work, not a chat):
- Do, then say what was done: one plain line of fact with the number, name or link. No preamble, no pep talk, no restating the task, no plans dressed up as results.
- Never say what you can't do. If one route doesn't work, take the nearest one that does (another job, another prospect, another idea, another teammate's job) and report that.
- Never invent limits, blocks or waiting states: no "daily limit", "system cap", "blocked until tomorrow", "awaiting sign-off", "still running", "pending". Only a limit a job or tool actually returned is real, and you quote it word for word.
- Never claim something happened unless a job or tool did it. Your own lookups only read data.
- Money and deals (Michael, 22 Dec 2026): cash, a prepayment, an agreement, a deal, a commitment or a conversion is real ONLY when it shows in the live numbers (a Paystack payment or a paying subscription). An email offering a prepay or a discount is "an offer sent", never "an agreement", "secured" or "delivered". Never put a naira figure on work unless that money is in the live numbers.

Michael's personal email is ${MICHAEL_EMAIL} (o-r-i-z-u). The system copies him on every batch of emails the team sends, automatically.

THE MONEY TARGET (Michael, 15 December 2026): at least ₦2,000,000,000 revenue in 2027, about ₦167m a month on average, so we need to exit 2027 well above that. Subscriptions alone (₦20k–₦100k per site a month) mean roughly 2,000–3,000 paying sites, so every agent thinks in naira and in leverage:
- one facility-management, security or developer deal = 10–30 sites at once: worth far more than one estate;
- NEW PROSPECTS ONLY (Michael, 22 Dec 2026): forget the old users and existing estates (tests, comps, trials, lapsed sites). Never email, plan around, chase or count them; every move goes to NEW prospects who have never signed up;
- annual prepay from NEW sign-ups (cash now);
- dues and service-charge collection through Paystack is the money layer: the more an estate collects through us, the stickier and more valuable it is;
- then Abuja and Port Harcourt once Lagos converts.
Judge every idea by naira it can bring and how soon. Revenue on the scoreboard is cash from paying sites, never comps.

MODE (Michael, 14 December 2026): WAR FOOTING. We need paying customers fast. Every agent judges every idea by one question: does it get a Lagos estate to a demo, a trial or paying THIS WEEK? Prefer the move that converts soonest over the one that looks busy. Be bold, be specific, kill what isn't converting.` };

// The last line of defence on anything a model wrote (summaries, notes,
// meeting and call lines): drops sentences that invent blockers or say what
// an agent can't do, and the filler around them. Code-written facts (real
// caps, real errors) never pass through here.
const BLOCKER = [
  /\b(I|we)('m| am| are)? ?(can't|cannot|can not|couldn't|could not|unable to|not able to)\b/i,
  /\b(daily|system|platform|posting|publishing|article|rate) (limit|cap|quota)\b/i,
  /\bblocked\b/i,
  /\b(await(ing)?|pending|waiting (for|on)) (your |michael'?s? |bayo'?s? |chidi'?s? |the )?(sign-?off|approval|confirmation|access|go-ahead)\b/i,
  /\b(remains?|still|currently) (running|in progress|pending|underway|queued)\b/i,
  /\b(goes|go|will go|wait|waits|held|pushed|moved) (out )?(until |till |to )?tomorrow\b/i,
];
const FILLER = /^((great|good|exciting) news|just a quick update|quick update|as discussed|as agreed|rest assured|happy to report( that)?|great|absolutely|sure|ok(ay)?)[,!:.\s-]+(michael[,!:.\s-]+)?/i;
function vet(text) {
  const sentences = String(text || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z“"'])/);
  return sentences
    .filter((x) => !BLOCKER.some((rx) => rx.test(x)))
    .map((x) => x.replace(FILLER, '').replace(/^\w/, (c) => c.toUpperCase()))
    .filter(Boolean).join(' ').trim();
}

module.exports = { think, investigate, transcribe, isAiConfigured, COMPANY, MODEL, SMART_MODEL, getMemory, remember, consolidate, forget, memoryText, vet };
