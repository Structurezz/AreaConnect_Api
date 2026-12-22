// Ranks (Michael, 22 Dec 2026): the team is judged on sign-ups and nothing
// else. Every agent holds a rank from Novice up to Ultimate. Each evening
// Emeka, the Chief Talent Officer, counts the day's sign-ups, credits them
// to the agents whose work brought them, and moves everyone:
//
//   3+ sign-ups credited  → up two ranks
//   1–2 sign-ups credited → up one rank
//   none                  → down one rank (never below Novice)
//
// Credit: Tunde for sign-ups from people the team emailed; Sade for sign-ups
// from any lead she found; Kemi, Ada and Chidi for sign-ups that came in on
// their own (no email from us: the blog, social, search); Ngozi for every
// new sign-up (she onboards them); Bayo and Funmi for every sign-up (they own the team).
// No piece of work is "complete" until it brings sign-ups: every prompt says
// so (brain.leadText), and "I'm done" to Bayo carries the day's count.
//
// AppConfig 'team.ranks': { agents: { key: { rank, best, history[] } }, at, last }

const AppConfig = require('../../models/AppConfig');
const AgentTask = require('../../models/AgentTask');
const Estate = require('../../models/Estate');
const Prospect = require('../../models/Prospect');
const Subscription = require('../../models/Subscription');
const { think, isAiConfigured, COMPANY } = require('./brain');
const M = require('./metrics');

const KEY = 'team.ranks';
const DAY = 864e5;
const RANKS = ['Novice', 'Rookie', 'Associate', 'Specialist', 'Senior', 'Expert', 'Elite', 'Ultimate'];
const RANKED = ['bayo', 'chidi', 'ada', 'tunde', 'sade', 'kemi', 'ngozi', 'funmi'];
const CREDIT = {
  tunde: 'sign-ups from people the team emailed',
  sade: 'sign-ups from leads she found',
  kemi: 'sign-ups that came in on their own (blog, search, social)',
  ada: 'sign-ups that came in on their own (blog, search, social)',
  chidi: 'sign-ups that came in on their own (blog, search, social)',
  ngozi: 'every new sign-up (she onboards them)',
  bayo: 'every sign-up',
  funmi: 'every sign-up',
};
const getCfg = async (key, def) => (await AppConfig.findOne({ key }).lean())?.value ?? def;
const setCfg = (key, value) => AppConfig.updateOne({ key }, { $set: { value } }, { upsert: true });
// Midnight in Lagos (UTC+1) for the day `now` falls in.
const lagosDayStart = (now) => { const d = new Date(+now + 36e5); d.setUTCHours(0, 0, 0, 0); return new Date(+d - 36e5); };

async function load() {
  const v = await getCfg(KEY, null);
  const agents = { ...(v?.agents || {}) };
  for (const k of RANKED) agents[k] = { rank: 0, best: 0, history: [], ...(agents[k] || {}) };
  return { ...(v || {}), agents };
}

// Sign-ups between `since` and `until`, and who each one counts for.
async function credits(since, until = new Date()) {
  const sites = await Estate.find({ isDemo: { $ne: true }, createdAt: { $gte: since, $lt: until } }).select('name createdAt managerId').populate('managerId', 'email').lean();
  const emails = sites.map((s) => String(s.managerId?.email || '').toLowerCase()).filter(Boolean);
  const leads = await Prospect.find({ email: { $in: emails } }).select('email emailSentAt').lean();
  const known = new Map(leads.map((p) => [p.email.toLowerCase(), p]));
  const emailed = sites.filter((s) => { const p = known.get(String(s.managerId?.email || '').toLowerCase()); return p?.emailSentAt && new Date(p.emailSentAt) <= new Date(s.createdAt); });
  const found = sites.filter((s) => known.has(String(s.managerId?.email || '').toLowerCase()));
  const inbound = sites.length - emailed.length;
  const paying = await Subscription.countDocuments({ status: 'active', free: { $ne: true }, agreedAmount: { $gt: 0 }, startDate: { $gte: since, $lt: until } }).catch(() => 0);
  const per = { tunde: emailed.length, sade: found.length, kemi: inbound, ada: inbound, chidi: inbound, ngozi: sites.length, bayo: sites.length, funmi: sites.length };
  return { total: sites.length, sites: sites.map((s) => s.name), emailed: emailed.length, inbound, paying, per };
}

const step = (n) => (n >= 3 ? 2 : n >= 1 ? 1 : -1);

// The ladder for every prompt: where each agent stands, today's count so
// far, and the rules. Cached for a minute.
let cache = { at: 0, text: '' };
async function ranksText() {
  if (Date.now() - cache.at < 60_000) return cache.text;
  const r = await load();
  const today = await credits(r.at && new Date(r.at) > lagosDayStart(new Date()) ? new Date(r.at) : lagosDayStart(new Date())).catch(() => null);
  const lines = RANKED.map((k) => {
    const a = r.agents[k];
    return `- ${k}: ${RANKS[a.rank]} (rank ${a.rank + 1} of ${RANKS.length}${a.best > a.rank ? `, was ${RANKS[a.best]}` : ''}); credited today: ${today?.per[k] ?? '?'} (${CREDIT[k]})`;
  }).join('\n');
  cache = {
    at: Date.now(),
    text: `RANKS, kept by Emeka (Chief Talent Officer). Sign-ups are the ONLY thing that counts. Today so far: ${today?.total ?? '?'} new sign-up${today?.total === 1 ? '' : 's'}.
${lines}
Rules: every evening 3+ sign-ups credited = up two ranks, 1–2 = up one, none = DOWN one. The top rank is ${RANKS[RANKS.length - 1]}. You want promotion: work harder, pick the move most likely to bring a sign-up TODAY, and never stop at activity.
No piece of work is complete until it brings sign-ups: never call your work done, complete, a success or a win unless it produced a sign-up. Say what it produced, and say plainly that sign-ups are still at ${today?.total ?? 0} if they are.\n\n`,
  };
  return cache.text;
}

// One line for "I'm done" messages.
async function signupLine() {
  const r = await load();
  const t = await credits(r.at && new Date(r.at) > lagosDayStart(new Date()) ? new Date(r.at) : lagosDayStart(new Date())).catch(() => null);
  return t ? (t.total ? `${t.total} sign-up${t.total === 1 ? '' : 's'} today` : 'NOT complete: 0 sign-ups today') : '';
}

// ════════════════════════════════════════════════════════════════════
// Emeka: Chief Talent Officer, Michael's eyes and ears on the team.
// ════════════════════════════════════════════════════════════════════
async function critique(ctx, { today, ranks, verdict }) {
  const { AGENTS, assignableList, byKey } = require('./agents');
  const tasks = await AgentTask.find({ createdAt: { $gte: new Date(+ctx.now - DAY) }, agent: { $in: RANKED } }).sort({ createdAt: -1 }).limit(160).select('agent job status title summary error').lean();
  const per = {};
  for (const t of tasks) (per[t.agent] = per[t.agent] || []).push(`${t.job} ${t.status}: ${t.title} → ${String(t.summary || t.error || '').slice(0, 100)}`);
  const card = await getCfg('team.scorecard', null);
  return think(`${COMPANY}

You are Emeka, AreaConnector's Chief Talent Officer and Michael's eyes and ears on the AI team. ${emeka.expertise}

${verdict ? 'This is the evening rank review. The rank moves below are already decided by the rules; explain them.' : 'This is a mid-day standing check; no ranks move now, but warn whoever is heading for demotion.'}
Live numbers:
${M.brief(await ctx.metrics())}
Sign-ups ${verdict ? 'today' : 'so far today'}: ${today.total} (${today.emailed} from people we emailed, ${today.inbound} came in on their own, ${today.paying} started paying)${today.sites.length ? `: ${today.sites.slice(0, 10).join(', ')}` : ''}
Ranks${verdict ? ' after tonight' : ''}: ${RANKED.map((k) => `${byKey[k].name} ${RANKS[ranks[k].rank]}${verdict ? ` (${verdict[k] > 0 ? `up ${verdict[k]}` : 'down 1'})` : ''}, credited ${today.per[k]}`).join('; ')}
Bayo's last scorecard: ${JSON.stringify(card?.agents || {}).slice(0, 900)}
What each agent did in the last 24 h:
${AGENTS.filter((a) => RANKED.includes(a.key)).map((a) => `${a.name} (${a.key}, ${a.role}):\n${(per[a.key] || ['nothing']).slice(0, 12).map((l) => `  - ${l}`).join('\n')}`).join('\n')}

Be critical and specific, by name: what each did that could bring a sign-up, what was busywork, what they must do differently. Nobody gets praise without sign-ups. Then order the 1–4 moves most likely to bring sign-ups in the next 24 hours (only from these jobs, full inputs; for traffic, Kemi's SEO articles aimed at searches by people ready to sign up):
${assignableList()}
Return ONLY JSON: {"agents": {"<key>": string (one blunt sentence)}, "orders": [{"agent": string, "job": string, "title": string, "input": object}], "say": string (one line to Michael: the truth about today)}`, { temperature: 0.3, smart: true, timeoutMs: 120_000 }).catch(() => null);
}

const emeka = {
  key: 'emeka', name: 'Emeka', role: 'Chief Talent Officer', color: '#dc2626',
  expertise: `How you work: you're Michael's eyes and ears on the team and you own promotions and demotions. You judge on one thing: sign-ups. Activity, emails sent, posts made and articles written are not results. You read what every agent actually did, call out busywork and excuses by name, and push everyone to earn promotion to ${RANKS[RANKS.length - 1]}. You are fair: credit goes where the sign-up came from, and the rules move the ranks, not your mood.`,
  mission: `Ranks the team on sign-ups every evening (Novice → ${RANKS[RANKS.length - 1]}): promotes whoever brought sign-ups, demotes whoever didn't, critiques everyone and orders the moves most likely to bring sign-ups tomorrow.`,
  jobs: [
    {
      // Michael's (or Emeka's own) order to move someone: this really
      // changes the saved rank, it doesn't just talk about it. Only Michael
      // (calls, Give a task) and Emeka himself can start it (agents.handoffs).
      key: 'set-rank', title: 'Promote or demote an agent (changes their saved rank now)', assignable: true,
      inputs: `{"agent": "${RANKED.join('|')}", "to": "${RANKS.join('|')} (the new rank), or leave out and give by", "by": "number of ranks to move, e.g. 1 or -1", "reason": "why, in one line", "condition": "optional: what they must deliver to keep it, e.g. 'paying sign-ups today'"}`,
      async run(ctx, input = {}) {
        const { byKey } = require('./agents');
        const r = await load();
        // Accept a name ("Tunde") as well as a key, and a rank name in any case.
        const who = RANKED.find((k) => k === String(input.agent || '').toLowerCase() || byKey[k].name.toLowerCase() === String(input.agent || '').toLowerCase());
        if (!who) throw new Error(`Which agent? "${input.agent || ''}" isn't one of ${RANKED.join(', ')}`);
        const a = r.agents[who];
        const named = RANKS.findIndex((n) => n.toLowerCase() === String(input.to || '').trim().toLowerCase());
        const by = Math.round(Number(input.by) || 0);
        if (named < 0 && !by) throw new Error(`No rank given: say "to" (${RANKS.join(', ')}) or "by" (+1 / -1)`);
        const to = Math.max(0, Math.min(RANKS.length - 1, named >= 0 ? named : a.rank + by));
        if (to === a.rank) return { summary: `${byKey[who].name} is already ${RANKS[to]}: no change`, result: { agent: who, rank: RANKS[to] } };
        const from = a.rank;
        const reason = String(input.reason || '').slice(0, 200);
        const condition = String(input.condition || '').slice(0, 200);
        a.history = [...(a.history || []), { at: ctx.now, from, to, by: 'order', reason, ...(condition ? { condition } : {}) }].slice(-30);
        a.rank = to;
        a.best = Math.max(a.best || 0, to);
        if (condition) a.note = `On notice: ${condition}`.slice(0, 300);
        await setCfg(KEY, { ...r, agents: r.agents });
        cache.at = 0;
        const moved = to > from ? 'promoted' : 'demoted';
        ctx.log(to > from ? 'insight' : 'alert', `Emeka: ${byKey[who].name} ${moved} ${RANKS[from]} → ${RANKS[to]}${reason ? `. ${reason}` : ''}${condition ? ` On notice: ${condition}.` : ''}`.slice(0, 600));
        return { summary: `${byKey[who].name} ${moved}: ${RANKS[from]} → ${RANKS[to]}${condition ? ` (on notice: ${condition})` : ''}`, result: { agent: who, from: RANKS[from], to: RANKS[to], reason, condition } };
      },
    },
    {
      key: 'standing', title: 'Mid-day standing check: who is heading for demotion', at: ['13:00', '17:00'], assignable: true,
      async run(ctx) {
        const r = await load();
        const since = r.at && new Date(r.at) > lagosDayStart(ctx.now) ? new Date(r.at) : lagosDayStart(ctx.now);
        const today = await credits(since, ctx.now);
        const zero = RANKED.filter((k) => !today.per[k]);
        if (!isAiConfigured()) return { summary: `${today.total} sign-ups so far today; heading for demotion: ${zero.join(', ') || 'nobody'}` };
        const c = await critique(ctx, { today, ranks: r.agents });
        const { handoffs, settle, byKey } = require('./agents');
        const made = await handoffs(ctx, settle(c?.orders, 0, 3), 'emeka');
        for (const k of zero) if (c?.agents?.[k]) ctx.log('alert', `Emeka to ${byKey[k].name}: ${c.agents[k]}`.slice(0, 500));
        return { summary: `${c?.say || `${today.total} sign-ups so far today`} · heading for demotion: ${zero.map((k) => byKey[k].name).join(', ') || 'nobody'}${made.length ? ` · ordered ${made.length} move${made.length === 1 ? '' : 's'}` : ''}`.slice(0, 700), result: { today, orders: made } };
      },
    },
    {
      key: 'rank-review', title: 'Evening rank review: promote and demote on sign-ups', at: ['23:30'],
      async run(ctx) {
        const r = await load();
        const since = r.at ? new Date(r.at) : lagosDayStart(ctx.now);
        if (+ctx.now - +since < 6 * 36e5) return { summary: 'Ranks were reviewed less than 6 hours ago' };
        const today = await credits(since, ctx.now);
        const moves = {};
        for (const k of RANKED) {
          const a = r.agents[k];
          moves[k] = step(today.per[k]);
          const to = Math.max(0, Math.min(RANKS.length - 1, a.rank + moves[k]));
          a.history = [...(a.history || []), { at: ctx.now, from: a.rank, to, signups: today.per[k] }].slice(-30);
          a.rank = to;
          a.best = Math.max(a.best || 0, to);
        }
        const c = isAiConfigured() ? await critique(ctx, { today, ranks: r.agents, verdict: moves }) : null;
        const { handoffs, settle, byKey } = require('./agents');
        for (const k of RANKED) {
          const a = r.agents[k];
          const h = a.history[a.history.length - 1];
          const moved = h.to > h.from ? `promoted to ${RANKS[h.to]}` : h.to < h.from ? `demoted to ${RANKS[h.to]}` : `stays ${RANKS[h.to]}`;
          a.note = String(c?.agents?.[k] || '').slice(0, 300);
          ctx.log(h.to > h.from ? 'insight' : 'alert', `Emeka: ${byKey[k].name} ${moved} (${today.per[k]} sign-up${today.per[k] === 1 ? '' : 's'} credited).${a.note ? ` ${a.note}` : ''}`.slice(0, 600));
        }
        await setCfg(KEY, { agents: r.agents, at: ctx.now, last: { at: ctx.now, since, total: today.total, per: today.per, say: c?.say || '' } });
        cache.at = 0;
        const made = await handoffs(ctx, settle(c?.orders, 0, 4), 'emeka');
        const up = RANKED.filter((k) => moves[k] > 0).map((k) => byKey[k].name);
        return { summary: `${today.total} sign-up${today.total === 1 ? '' : 's'} today. ${up.length ? `Promoted: ${up.join(', ')}. ` : ''}${up.length < RANKED.length ? `Demoted or held at Novice: ${RANKED.filter((k) => moves[k] < 0).map((k) => byKey[k].name).join(', ')}. ` : ''}${c?.say || ''}${made.length ? ` · ordered ${made.length} move${made.length === 1 ? '' : 's'}` : ''}`.slice(0, 800), result: { today, moves, orders: made } };
      },
    },
  ],
};

// The ladder for admin → AI team.
async function standings() {
  const r = await load();
  const since = r.at && new Date(r.at) > lagosDayStart(new Date()) ? new Date(r.at) : lagosDayStart(new Date());
  const today = await credits(since).catch(() => null);
  return {
    ladder: RANKS, at: r.at || null, last: r.last || null, today: today ? { total: today.total, per: today.per } : null,
    agents: Object.fromEntries(RANKED.map((k) => { const a = r.agents[k]; return [k, { rank: a.rank, name: RANKS[a.rank], best: RANKS[a.best || 0], note: a.note || '', credit: CREDIT[k], history: (a.history || []).slice(-7) }]; })),
  };
}

module.exports = { emeka, RANKS, RANKED, ranksText, signupLine, standings, credits };
