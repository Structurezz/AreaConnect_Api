// The AI team's two daily meetings, Lagos time:
//   07:00  morning report: each agent's last 24 h, today's plan, numbers and
//          blockers, with one headline. Saved for admin → AI team and
//          emailed to every super admin (or the addresses in settings).
//   09:00  standup: Bayo chairs; everyone says what they did, what's next
//          and what's in the way; it ends with action items that become real
//          tasks for the agents.
// Gemini writes both from the real activity and numbers; without Gemini a
// plain version is written from the same facts. Either can be held early
// from the admin page ("Hold now").

const AgentTask = require('../../models/AgentTask');
const AgentActivity = require('../../models/AgentActivity');
const AgentReport = require('../../models/AgentReport');
const User = require('../../models/User');
const { AGENTS, byKey, assignableList, handoffs, subJobsFor, subInput, MAX_SUBS } = require('./agents');
const SubAgent = require('../../models/SubAgent');
const { think, isAiConfigured, COMPANY, vet } = require('./brain');
const M = require('./metrics');

const DAY = 864e5;
const MEETINGS = [{ kind: 'morning', at: '07:00' }, { kind: 'standup', at: '09:00' }];

// What each agent did in the last 24 h, from tasks and the feed.
async function lastDay(now) {
  const since = new Date(+now - DAY);
  const [tasks, feed, openAgreed] = await Promise.all([
    AgentTask.find({ $or: [{ finishedAt: { $gte: since } }, { status: 'needs_approval' }] }).sort({ finishedAt: -1 }).limit(300).lean(),
    AgentActivity.find({ at: { $gte: since }, kind: { $in: ['insight', 'alert', 'error', 'handoff'] } }).sort({ at: -1 }).limit(150).lean(),
    AgentTask.find({ source: { $ne: 'schedule' }, status: { $in: ['queued', 'running', 'needs_approval', 'approved'] } }).sort({ createdAt: 1 }).limit(100).lean(),
  ]);
  const out = {};
  for (const a of AGENTS) {
    const mine = tasks.filter((t) => t.agent === a.key);
    // Frequent checks collapse to their latest result.
    const seen = new Set();
    const done = [];
    for (const t of mine.filter((x) => x.status === 'done')) {
      if (t.source === 'schedule' && a.jobs.find((j) => j.key === t.job)?.every) {
        if (seen.has(t.job)) continue;
        seen.add(t.job);
      }
      done.push(t);
    }
    out[a.key] = {
      done: done.map((t) => t.summary).filter(Boolean).slice(0, 12),
      failed: mine.filter((t) => t.status === 'failed').map((t) => `${t.title}: ${t.error}`).slice(0, 5),
      waiting: mine.filter((t) => t.status === 'needs_approval').map((t) => t.summary).slice(0, 5),
      // Tasks agreed with Michael (calls, his instructions, teammates).
      agreed: mine.filter((x) => x.source !== 'schedule' && x.status === 'done').map((t) => `${t.title}: ${t.summary || 'done'}`).slice(0, 8),
      open: openAgreed.filter((x) => x.agent === a.key).map((t) => `${t.title} (${t.status === 'needs_approval' ? 'waiting for your OK' : t.status})`).slice(0, 8),
      notes: feed.filter((f) => f.agent === a.key).map((f) => f.text).slice(0, 8),
      next: a.jobs.filter((j) => j.at).map((j) => `${j.title} at ${j.at.join(', ')}`).concat(a.jobs.filter((j) => j.every).map((j) => `${j.title} every ${j.every >= 60 ? `${j.every / 60} h` : `${j.every} min`}`)),
    };
  }
  return out;
}

const factsFor = (work) => AGENTS.map((a) => {
  const w = work[a.key];
  return `## ${a.name} (${a.role}): ${a.mission}
Done in 24 h: ${w.done.join(' | ') || 'nothing finished'}
Failed: ${w.failed.join(' | ') || 'none'}
Waiting for Michael's approval: ${w.waiting.join(' | ') || 'none'}
Tasks agreed with Michael finished in 24 h: ${w.agreed.join(' | ') || 'none'}
Tasks agreed with Michael still open: ${w.open.join(' | ') || 'none'}
Noticed: ${w.notes.join(' | ') || 'nothing'}
Scheduled today: ${w.next.join('; ')}`;
}).join('\n\n');

async function instructions(now) {
  const rows = await AgentActivity.find({ agent: 'you', at: { $gte: new Date(+now - 2 * DAY) } }).sort({ at: 1 }).lean();
  return rows.map((r) => `- To ${r.data?.to === 'team' || !r.data?.to ? 'the whole team' : byKey[r.data.to]?.name || r.data.to}: ${r.text}`).join('\n');
}

// ── Morning report ──────────────────────────────────────────────────
async function morning(now, day, team) {
  const m = await M.snapshot(now);
  const work = await lastDay(now);
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

You are writing the AI team's morning report to Michael, the founder. Be direct, specific and honest: real numbers only, say plainly when something isn't working. Each agent writes their own section in the first person.

The numbers:
${M.brief(m)}

The team's last 24 hours:
${factsFor(work)}

Return ONLY JSON: {"headline": string (the single most important thing, one sentence), "sections": [{"agent": "${AGENTS.map((a) => a.key).join('"|"')}", "did": [string], "plan": [string], "numbers": [string], "blockers": [string]}]} with one section per agent, 2–4 short bullets each (blockers may be empty).`, { temperature: 0.5, smart: true }).catch(() => null);
  }
  const sections = AGENTS.map((a) => {
    const s = (r?.sections || []).find((x) => x.agent === a.key);
    const w = work[a.key];
    return {
      agent: a.key,
      did: s?.did?.length ? s.did : (w.done.length ? w.done.slice(0, 4) : ['No finished work in the last 24 h']),
      plan: s?.plan?.length ? s.plan : w.next.slice(0, 3),
      numbers: s?.numbers || [],
      blockers: s?.blockers?.length ? s.blockers : [...w.failed.slice(0, 2), ...w.waiting.map((x) => `Waiting for your approval: ${x}`)].slice(0, 3),
      agreedDone: w.agreed,
      agreedOpen: w.open,
    };
  });
  const headline = r?.headline || `${m.site.visitors7} website visitors this week (${m.site.visitorsChange >= 0 ? '+' : ''}${m.site.visitorsChange}%), ${m.signups.estates7} new sign-ups, ${m.demos.upcoming} demos ahead.`;
  const report = await AgentReport.findOneAndUpdate(
    { kind: 'morning', day },
    { $set: { title: `Morning report · ${new Date(now).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long' })}`, headline, metrics: m, sections, ai: Boolean(r) } },
    { upsert: true, new: true },
  );
  await team.log('bayo', 'done', `Morning report sent: ${headline}`);
  await emailReport(report, team).catch((err) => team.log('bayo', 'error', `Couldn't email the morning report: ${err.message}`));
  return report;
}

// Who the team reports to: settings.reportTo, else every super admin.
async function recipients(settings) {
  return settings?.reportTo?.length ? settings.reportTo
    : (await User.find({ role: 'super_admin', isActive: { $ne: false } }).select('email').lean()).map((u) => u.email).filter(Boolean);
}

async function emailReport(report, team) {
  const { sendEmail, FROM } = require('../emailService');
  if (!process.env.RESEND_API_KEY) return;
  const to = await recipients(team.settings);
  if (!to.length) return;
  const esc = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const m = report.metrics || {};
  const stat = (label, v, sub) => `<td style="padding:10px 12px;background:#f8fafc;border-radius:10px;text-align:center"><div style="font-size:22px;font-weight:800;color:#0f172a">${v}</div><div style="font-size:11px;color:#64748b">${label}${sub ? `<br>${sub}` : ''}</div></td>`;
  const list = (items, color) => (items || []).filter(Boolean).map((x) => `<li style="margin:0 0 4px;color:${color || '#334155'}">${esc(x)}</li>`).join('');
  const body = report.sections.map((s) => {
    const a = byKey[s.agent];
    return `<div style="margin:0 0 18px;padding:14px 16px;border:1px solid #e2e8f0;border-left:4px solid ${a.color};border-radius:10px">
      <div style="font-weight:700;color:#0f172a">${a.name} <span style="font-weight:400;color:#64748b">· ${a.role}</span></div>
      ${s.did?.length ? `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#64748b">DONE</div><ul style="margin:4px 0 0 18px;padding:0;font-size:14px">${list(s.did)}</ul>` : ''}
      ${s.plan?.length ? `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#64748b">TODAY</div><ul style="margin:4px 0 0 18px;padding:0;font-size:14px">${list(s.plan)}</ul>` : ''}
      ${s.agreedDone?.length ? `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#067647">DONE FROM YOUR MEETINGS</div><ul style="margin:4px 0 0 18px;padding:0;font-size:14px">${list(s.agreedDone)}</ul>` : ''}
      ${s.agreedOpen?.length ? `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#175cd3">STILL OPEN FROM YOUR MEETINGS</div><ul style="margin:4px 0 0 18px;padding:0;font-size:14px">${list(s.agreedOpen)}</ul>` : ''}
      ${s.blockers?.length ? `<div style="margin-top:8px;font-size:12px;font-weight:700;color:#b42318">NEEDS YOU</div><ul style="margin:4px 0 0 18px;padding:0;font-size:14px">${list(s.blockers, '#b42318')}</ul>` : ''}
    </div>`;
  }).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:620px;margin:0 auto;color:#0f172a">
    <div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#059669">AREACONNECTOR AI TEAM</div>
    <h1 style="font-size:22px;margin:6px 0 4px">${esc(report.title)}</h1>
    <p style="font-size:16px;line-height:1.5;margin:0 0 16px;color:#334155">${esc(report.headline)}</p>
    <table cellspacing="6" style="width:100%;margin:0 0 16px"><tr>
      ${stat('visitors this week', m.site?.visitors7 ?? '–', `${(m.site?.visitorsChange ?? 0) >= 0 ? '+' : ''}${m.site?.visitorsChange ?? 0}%`)}
      ${stat('sign-ups (7 d)', m.signups?.estates7 ?? '–')}
      ${stat('demos ahead', m.demos?.upcoming ?? '–')}
      ${stat('emailed (24 h)', m.sales?.contacted24 ?? '–')}
    </tr></table>
    ${body}
    <p style="font-size:13px;color:#64748b">See everything live, approve emails and talk to the team: <a href="https://admin.area-connector.com/team" style="color:#059669">admin → AI team</a></p>
  </div>`;
  await sendEmail({ from: FROM(), to, subject: `☀️ ${report.title}: ${report.headline}`.slice(0, 180), html });
  report.emailedTo = to;
  await report.save();
}

// ── Standup ─────────────────────────────────────────────────────────
async function standup(now, day, team) {
  const m = await M.snapshot(now);
  const work = await lastDay(now);
  const asks = await instructions(now);
  const subs = await SubAgent.find({}).lean();
  const crew = AGENTS.map((a) => {
    const mine = subs.filter((x) => x.parent === a.key);
    return `- ${a.name}: ${mine.length ? mine.map((x) => `${x.name} (${x.status}, ${x.focus || x.job}, every ${x.everyHours} h${x.stats?.lastSummary ? `; last: ${x.stats.lastSummary}` : ''})`).join('; ') : 'no sub-agents yet'}. Can hire for: ${subJobsFor(a.key).map((j) => `"${j.key}" (${j.title})`).join(', ') || 'nothing'}`;
  }).join('\n');
  let r = null;
  if (isAiConfigured()) {
    r = await think(`${COMPANY}

Write the transcript of today's AI team standup at AreaConnector. Bayo (growth lead) chairs: opens with the numbers, then Ada, Tunde, Kemi and Ngozi each give a quick update (what they did, what's next, blockers), Funmi (quality lead) says plainly what she caught or doubts in their work, then they ARGUE about the single best move today to get paying Lagos estates: at least two disagree and defend their view with the numbers, Funmi stress-tests the leading idea, and Bayo calls the decision with an owner and a deadline. War footing: conversions first, no fake consensus. Natural, sharp, a little Lagos warmth, no filler. Everyone sticks to the facts below. 10–16 lines in total.

The numbers:
${M.brief(m)}

What each did:
${factsFor(work)}
${asks ? `\nMichael's instructions to the team (act on them):\n${asks}\n` : ''}
Each lead can hire sub-agents: small specialists that run one of the lead's jobs with a fixed focus on their own schedule (max ${MAX_SUBS} per lead). Current crews:
${crew}
If a lead clearly needs more hands for THE PLAN, they may propose at most ONE hire in this meeting (or none). The focus must be specific (e.g. "facility management companies in Lekki and Ajah").

Action items must be real jobs from this list (2–5 of them):
${assignableList()}

Each action's title says exactly what and why in one line (e.g. "Find estate managers in Lekki and Ajah: Lagos sends most of our visitors"), never just the job's name, and its input fills in the specifics.

Return ONLY JSON: {"headline": string, "transcript": [{"agent": "${AGENTS.map((a) => a.key).join('"|"')}", "text": string}], "actions": [{"agent": string, "job": string, "title": string, "input": object}], "hires": [{"parent": string, "name": string (2–3 words, e.g. "Lekki scout"), "role": string (one line), "job": string, "focus": string, "everyHours": number (3–24), "why": string}]}`, { temperature: 0.8, smart: true }).catch(() => null);
  }
  const transcript = (r?.transcript || []).filter((l) => byKey[l.agent] && l.text).map((l) => ({ agent: l.agent, text: vet(l.text).slice(0, 600) })).filter((l) => l.text);
  if (!transcript.length) {
    transcript.push({ agent: 'bayo', text: `Morning team. ${m.site.views24} website visits in 24 hours, ${m.site.visitors7} visitors this week, ${m.signups.estates7} new sign-ups, ${m.demos.upcoming} demos ahead. Quick round, please.` });
    for (const a of AGENTS.filter((x) => x.key !== 'bayo')) {
      const w = work[a.key];
      transcript.push({ agent: a.key, text: `Yesterday: ${w.done.slice(0, 2).join('; ') || 'nothing finished'}. Today: ${w.next.slice(0, 2).join('; ')}.${w.failed.length ? ` Blocker: ${w.failed[0]}.` : ''}` });
    }
  }
  const ctx = { handoff: (to, job, title, input, from) => team.handoff(to, job, title, input, from || 'standup') };
  const actions = await handoffs(ctx, r?.actions || [], 'standup');
  // At most one hire a meeting, within the lead's cap and jobs.
  for (const h of (r?.hires || []).slice(0, 1)) {
    const input = subInput(h.parent, h.job, h.focus);
    if (!input || !h.name) continue;
    if (await SubAgent.countDocuments({ parent: h.parent }) >= MAX_SUBS) continue;
    const sa = await SubAgent.create({ parent: h.parent, name: String(h.name).slice(0, 40), role: String(h.role || '').slice(0, 160), job: h.job, focus: String(h.focus || '').slice(0, 200), input, everyHours: Math.min(24, Math.max(3, Number(h.everyHours) || 6)), hiredBy: h.parent, why: String(h.why || '').slice(0, 300) });
    await team.log(h.parent, 'handoff', `Hired ${sa.name}: ${sa.role || sa.focus} (every ${sa.everyHours} h)${sa.why ? `. Why: ${sa.why}` : ''}`);
    team.emit?.('subagent', { subagent: sa.toObject() });
  }
  const report = await AgentReport.findOneAndUpdate(
    { kind: 'standup', day },
    { $set: { title: `Standup · ${new Date(now).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long' })}`, headline: r?.headline || transcript[0].text.slice(0, 160), metrics: m, transcript, actions, ai: Boolean(r) } },
    { upsert: true, new: true },
  );
  await team.log('bayo', 'done', `Standup held: ${actions.length} action item${actions.length === 1 ? '' : 's'} agreed`);
  // Ring Michael to go through it with the team (he can pick up or not).
  try {
    const TeamCall = require('../../models/TeamCall');
    const head = String(report.headline || '').replace(/\s+/g, ' ').slice(0, 220);
    const date = new Date(now).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long' });
    const c = await require('./call').ring({ agent: 'bayo', members: AGENTS.map((a) => a.key), topic: `Daily standup · ${date}`,
      reason: `The standup's done: ${head}. ${actions.length} action${actions.length === 1 ? '' : 's'} agreed. Want to go through it with the team?`,
      opening: `Morning Michael, it's Bayo. We've just had the standup. ${head}. We agreed ${actions.length} action${actions.length === 1 ? '' : 's'}. Shall I take you through them, or is there something you want us on first?` }, team);
    if (c && actions.length) await TeamCall.updateOne({ _id: c._id }, { $set: { agenda: actions.slice(0, 6).map((x) => ({ title: String(x.title).slice(0, 200), owner: x.agent })) } });
  } catch (err) { console.warn('[team] standup ring failed:', err.message); }
  return report;
}

// Called every minute by the runner; holds each meeting once a day.
async function maybeHold(now, team) {
  const { lagosDay, lagosAt } = require('./runner');
  const day = lagosDay(now);
  for (const mt of MEETINGS) {
    const at = lagosAt(day, mt.at);
    if (now < at || now - at > 3 * 36e5) continue;
    if (await AgentReport.exists({ kind: mt.kind, day })) continue;
    // Claim the day so a second instance doesn't hold it too.
    try { await AgentReport.create({ kind: mt.kind, day, title: 'In progress…' }); } catch (err) { if (err.code === 11000) continue; throw err; }
    await (mt.kind === 'morning' ? morning(now, day, team) : standup(now, day, team));
  }
}

// "Hold now" from the admin page: (re)writes today's meeting.
async function holdNow(kind, team) {
  const { lagosDay } = require('./runner');
  const now = new Date();
  return kind === 'morning' ? morning(now, lagosDay(now), team) : standup(now, lagosDay(now), team);
}

module.exports = { maybeHold, holdNow, lastDay, factsFor, instructions, recipients };
