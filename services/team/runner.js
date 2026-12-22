// Runs the AI team (agents.js) around the clock. A one-minute tick:
//   - starts each scheduled job when its Lagos time comes (or every N
//     minutes), once per window: the window is the task's unique runKey, so
//     restarts and extra server instances never double-run a job;
//   - works through queued tasks (from the standup, other agents or the
//     admin), each agent one task at a time, agents in parallel;
//   - holds the morning report (07:00) and the standup (09:00), meetings.js.
// Emails to people outside the company are read by Funmi (qa.js) first. On
// autopilot (the default for sales and customer success) the ones she passes
// go straight out and only the ones she doubts wait in admin → AI team;
// with autopilot off the whole batch waits, with her notes.
//
// Env: TEAM_ENABLED=off stops it. TEAM_DAILY_PITCH_CAP (ceiling, default 150; agents.js pitchCap).

const AgentTask = require('../../models/AgentTask');
const AgentActivity = require('../../models/AgentActivity');
const SubAgent = require('../../models/SubAgent');
const AppConfig = require('../../models/AppConfig');
const { AGENTS, byKey, findJob, assignableList, handoffs } = require('./agents');
const M = require('./metrics');

const TZ = 'Africa/Lagos';
const SETTINGS_KEY = 'team.settings';
// ignoreEmails: our own addresses, so the team never emails us as a customer.
// copyTo: Michael gets a copy of every batch of emails the team sends.
const DEFAULTS = { autopilot: { tunde: true, ngozi: true, ada: true }, paused: {}, reportTo: [], copyTo: ['orizu1996@gmail.com'], ignoreEmails: ['orizu1996@gmail.com', 'michael@greenerbooks.co.uk', 'michael@area-connector.com'] };

const isEnabled = () => process.env.TEAM_ENABLED !== 'off' && process.env.NODE_ENV !== 'test';

// ── Lagos time ──────────────────────────────────────────────────────
const parts = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  .formatToParts(d).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
const lagosDay = (d = new Date()) => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
const lagosHM = (d = new Date()) => { const p = parts(d); return `${p.hour}:${p.minute}`; };
const lagosAt = (day, hm) => { const [y, mo, da] = day.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(Date.UTC(y, mo - 1, da, h - 1, mi)); };

// ── Settings ────────────────────────────────────────────────────────
let settings = { ...DEFAULTS };
async function loadSettings() {
  const v = (await AppConfig.findOne({ key: SETTINGS_KEY }).lean())?.value || {};
  settings = { ...DEFAULTS, ...v, autopilot: { ...DEFAULTS.autopilot, ...(v.autopilot || {}) }, paused: { ...(v.paused || {}) } };
  // Dec 2026: with Funmi checking every email, sales and customer success
  // send without waiting. Switch autopilot on once for saved settings.
  if (!v.qaGate) {
    settings = { ...settings, autopilot: { ...settings.autopilot, tunde: true, ngozi: true }, qaGate: true };
    await AppConfig.updateOne({ key: SETTINGS_KEY }, { $set: { value: settings } }, { upsert: true });
  }
  return settings;
}
async function saveSettings(patch) {
  await loadSettings();
  const next = { ...settings };
  if (patch.autopilot) next.autopilot = { ...next.autopilot, ...patch.autopilot };
  if (patch.paused) next.paused = { ...next.paused, ...patch.paused };
  next.qaGate = true;
  if (Array.isArray(patch.ignoreEmails)) next.ignoreEmails = patch.ignoreEmails.map((e) => String(e).trim().toLowerCase()).filter((e) => e.includes('@')).slice(0, 50);
  if (Array.isArray(patch.copyTo)) next.copyTo = patch.copyTo.map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 5);
  if (Array.isArray(patch.reportTo)) next.reportTo = patch.reportTo.map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).slice(0, 5);
  await AppConfig.updateOne({ key: SETTINGS_KEY }, { $set: { value: next } }, { upsert: true });
  settings = next;
  return settings;
}

// ── Live events (admin → AI team listens on 'team:event') ───────────
function emit(type, data = {}) {
  try { require('../socketService').getIO()?.to('platform:admins').emit('team:event', { type, at: new Date().toISOString(), ...data }); } catch { /* ignore */ }
}

// ── Feed ────────────────────────────────────────────────────────────
async function log(agent, kind, text, extra = {}) {
  const row = await AgentActivity.create({ agent, kind, text: String(text).slice(0, 600), ...extra }).catch(() => null);
  if (row) emit('activity', { activity: row.toObject() });
  return row;
}

// A short cache so a busy minute doesn't recount the whole database.
let metricsCache = { at: 0, value: null };
async function metrics() {
  if (Date.now() - metricsCache.at < 5 * 6e4 && metricsCache.value) return metricsCache.value;
  metricsCache = { at: Date.now(), value: await M.snapshot() };
  return metricsCache.value;
}

function ctxFor(agent, task) {
  return {
    now: new Date(), settings,
    metrics,
    log: (kind, text, data) => log(agent, kind, text, { task: task?._id, data }),
    handoff: (to, job, title, input = {}, from = agent) => handoff(to, job, title, input, from),
    // Ring Michael onto a call (urgent things only; see call.js ring()).
    ring: (opts) => require('./call').ring({ agent, ...opts }, { log, emit, settings }),
  };
}

async function handoff(to, job, title, input = {}, from = 'you') {
  const t = await AgentTask.create({ agent: to, job, title, input, source: from === 'you' ? 'admin' : from === 'standup' ? 'standup' : 'agent', status: 'queued' });
  if (from !== 'you' && from !== 'standup' && from !== to) await log(from, 'handoff', `Asked ${byKey[to]?.name || to}: ${title}`, { task: t._id });
  // Start it now if that agent is free, instead of waiting for the next tick.
  if (isEnabled() && timer) setImmediate(() => claimQueued(new Date()).catch(() => {}));
  return t;
}

// ── Running a task ──────────────────────────────────────────────────
// Lanes: each agent works one task at a time, and so does each sub-agent,
// beside its lead. busy holds the lanes working right now (this instance).
const busy = new Set();
const laneOf = (t) => (t.sub ? `sub:${t.sub}` : t.agent);

async function runTask(task) {
  const agent = byKey[task.agent];
  const job = findJob(task.agent, task.job);
  if (!agent || !job) {
    await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'failed', error: 'Unknown agent or job', finishedAt: new Date() } });
    return;
  }
  const lane = laneOf(task);
  busy.add(lane);
  emit('task', { phase: 'start', task: { _id: task._id, agent: task.agent, sub: task.sub, subName: task.subName, title: task.title, startedAt: task.startedAt || new Date() } });
  const ctx = ctxFor(task.agent, task);
  try {
    if (task.source !== 'schedule' || !job.every) await log(task.agent, 'start', task.title, { task: task._id });
    const out = (await job.run(ctx, task.input || {})) || {};
    if (out.approval) {
      // Only email batches can go out on autopilot; anything else (a change
      // to the posting rules) always waits for Michael.
      const emails = Array.isArray(out.approval.emails) || Array.isArray(out.approval.prospects);
      const auto = emails && settings.autopilot?.[task.agent];
      Object.assign(task, { input: { ...(task.input || {}), ...out.approval }, summary: out.summary });
      task.markModified('input');
      if (!(auto && job.approve && await sendThroughFunmi(task, job, ctx, out.summary))) {
        // Autopilot off (or Funmi couldn't check): the batch waits, with her notes.
        const qa = emails ? await require('./qa').reviewEmails(task, settings).catch(() => null) : null;
        if (qa) {
          task.input = { ...task.input, qa: { notes: qa.notes, held: Object.fromEntries(qa.hold.map((h) => [require('./qa').itemKey(task.job, h.item), h.why])) } };
          task.markModified('input');
        }
        task.status = 'needs_approval';
        await log(task.agent, 'alert', `Needs your OK: ${task.subName ? `${task.subName}: ` : ''}${out.summary}${qa?.hold?.length ? ` (Funmi flagged ${qa.hold.length})` : ''}`, { task: task._id });
      }
    } else {
      Object.assign(task, { status: 'done', summary: out.summary || 'Done', result: out.result, finishedAt: new Date() });
      // Frequent checks only reach the feed when they found something.
      if (!job.every || task.source !== 'schedule') await log(task.agent, 'done', `${task.subName ? `${task.subName}: ` : ''}${task.summary}`, { task: task._id });
    }
    await task.save();
  } catch (err) {
    console.error(`[team] ${task.agent}/${task.job} failed: ${err.message}`);
    task.status = 'failed'; task.error = String(err.message).slice(0, 500);
    await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'failed', error: task.error, finishedAt: new Date() } });
    await log(task.agent, 'error', `${task.subName ? `${task.subName}: ` : ''}${task.title} failed: ${String(err.message).slice(0, 200)}`, { task: task._id });
  } finally {
    busy.delete(lane);
    emit('task', { phase: 'end', task: { _id: task._id, agent: task.agent, sub: task.sub, subName: task.subName, title: task.title, status: task.status, summary: task.summary } });
    if (task.source !== 'schedule' && ['done', 'failed'].includes(task.status)) reportToBayo(task).catch(() => {});
    if (task.call) await callFollowUp(task.call);
    if (task.sub) {
      await SubAgent.updateOne({ _id: task.sub }, { $inc: { 'stats.runs': 1 }, $set: { 'stats.lastRunAt': new Date(), 'stats.lastSummary': task.summary || '', 'stats.lastError': task.status === 'failed' ? task.error : '' } }).catch(() => {});
    }
  }
}

// Funmi reads the batch; what she passes goes out now, what she doubts
// waits for Michael as its own batch. False when she couldn't check it.
async function sendThroughFunmi(task, job, ctx, summary) {
  const agent = byKey[task.agent];
  const Q = require('./qa');
  const qa = await Q.reviewEmails(task, settings).catch((err) => ({ error: err.message }));
  if (qa.error) {
    await log('funmi', 'error', `Couldn't check ${agent.name}'s emails (${qa.error}), so they wait for you`, { task: task._id });
    return false;
  }
  if (qa.hold.length) {
    const held = await AgentTask.create({
      agent: task.agent, job: task.job, title: `${task.title} (held by Funmi)`, source: 'agent', status: 'needs_approval',
      sub: task.sub, subName: task.subName,
      input: { ...task.input, [qa.key]: qa.hold.map((h) => h.item), qa: { heldBatch: true, notes: qa.notes, held: Object.fromEntries(qa.hold.map((h) => [Q.itemKey(task.job, h.item), h.why])) } },
      summary: `Funmi held ${qa.hold.length} of ${agent.name}'s email${qa.hold.length === 1 ? '' : 's'}: ${qa.hold[0].why}${qa.hold.length > 1 ? '…' : ''}`,
    });
    await log('funmi', 'alert', `Held ${qa.hold.length} email${qa.hold.length === 1 ? '' : 's'} from ${agent.name} for you to read: ${[...new Set(qa.hold.map((h) => h.why))].slice(0, 2).join('; ')}`, { task: held._id });
  }
  task.input = { ...task.input, [qa.key]: qa.pass, qa: { notes: qa.notes, passed: qa.pass.length, held: qa.hold.length } };
  task.markModified('input');
  if (!qa.pass.length) {
    Object.assign(task, { status: 'done', summary: `${summary} → all held by Funmi for your OK`, finishedAt: new Date() });
    return true;
  }
  await log('funmi', 'done', `Checked ${agent.name}'s batch: ${qa.pass.length} ready to go${qa.hold.length ? `, ${qa.hold.length} held` : ''}`, { task: task._id });
  task.status = 'approved'; task.decidedBy = 'autopilot (checked by Funmi)';
  await task.save();
  const done = await job.approve(ctx, task);
  copyMichael(task, done).catch((err) => console.warn('[team] copy to Michael failed:', err.message));
  Object.assign(task, { status: 'done', summary: `${summary} → ${done.summary} (checked by Funmi)`, result: { ...done.result, qa: task.input.qa }, finishedAt: new Date() });
  await log(task.agent, 'done', task.summary, { task: task._id });
  return true;
}

// Michael's copy of a batch that just went out: who got what, word for
// word (the pitch is the standard template, so just who it went to).
async function copyMichael(task, done) {
  const to = (settings.copyTo || []).filter(Boolean);
  const sent = new Set((done?.result?.sent || []).map(String));
  if (!to.length || !sent.size || !process.env.RESEND_API_KEY) return;
  const { sendEmail, FROM } = require('../emailService');
  const esc = (x) => String(x || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const list = [...(task.input?.emails || []), ...(task.input?.prospects || [])].filter((e) => sent.has(String(e.id ?? e.estate)));
  const agent = byKey[task.agent];
  const rows = list.map((e) => `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #e2e8f0;border-left:4px solid ${agent?.color || '#059669'};border-radius:10px">
    <div style="font-size:13px;color:#475569">To <b>${esc(e.name || e.site)}</b>${e.company || e.site ? ` · ${esc(e.company || e.site)}` : ''} &lt;${esc(e.email)}&gt;</div>
    ${e.subject ? `<div style="font-size:14px;font-weight:700;margin-top:4px">${esc(e.subject)}</div><div style="font-size:13px;line-height:1.55;color:#334155;white-space:pre-wrap;margin-top:6px">${esc(e.text)}</div>` : '<div style="font-size:13px;color:#334155;margin-top:4px">The standard AreaConnector pitch</div>'}</div>`).join('');
  await sendEmail({ from: FROM(), to, subject: `📤 ${agent?.name || task.agent} sent ${sent.size} email${sent.size === 1 ? '' : 's'}: ${task.title}`.slice(0, 180),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#0f172a"><div style="font-size:12px;font-weight:700;letter-spacing:.08em;color:#059669">AREACONNECTOR AI TEAM · YOUR COPY</div>
    <h1 style="font-size:19px;margin:6px 0 12px">${esc(agent?.name)} just sent ${sent.size} email${sent.size === 1 ? '' : 's'} (checked by Funmi)</h1>${rows}</div>` });
}

// A batch left waiting from before an agent went on autopilot (or while it
// was off) no longer sits there: once they're on autopilot it goes through
// Funmi and out. Batches Funmi herself held stay for Michael. Only recent
// ones: an old check-in would read oddly now.
const RELEASE_AGE = { outreach: 7, 'follow-up': 7, health: 2, 'send-emails': 2 };
async function releaseWaiting() {
  for (const a of AGENTS.filter((x) => settings.autopilot?.[x.key] && !settings.paused?.[x.key] && !busy.has(x.key))) {
    const task = await AgentTask.findOneAndUpdate(
      { agent: a.key, status: 'needs_approval', sub: null, 'input.qa.heldBatch': { $ne: true }, job: { $in: Object.keys(RELEASE_AGE) } },
      { $set: { status: 'running' } }, { sort: { createdAt: 1 }, new: true },
    );
    if (!task) continue;
    const job = findJob(task.agent, task.job);
    if (!job?.approve || Date.now() - task.createdAt > (RELEASE_AGE[task.job] || 2) * 864e5) {
      await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'rejected', decidedBy: 'expired: too old to send', finishedAt: new Date() } });
      await log(a.key, 'note', `Dropped a batch that waited too long to send: ${task.summary || task.title}`, { task: task._id });
      continue;
    }
    busy.add(a.key);
    try {
      await log(a.key, 'note', `Autopilot is on, so the batch that was waiting for you goes out now (after Funmi's check): ${task.summary || task.title}`, { task: task._id });
      if (!await sendThroughFunmi(task, job, ctxFor(a.key, task), task.summary || task.title)) task.status = 'needs_approval';
      await task.save();
    } catch (err) {
      await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'failed', error: String(err.message).slice(0, 500), finishedAt: new Date() } });
      await log(a.key, 'error', `Couldn't send the waiting batch: ${String(err.message).slice(0, 200)}`, { task: task._id });
    } finally {
      busy.delete(a.key);
    }
  }
}

// Batches Funmi held don't wait for Michael for days: the team runs itself.
// After 6 hours the owner rewrites the flagged emails from her notes and
// they go back through her; what she passes goes out. A pitch she held
// (the standard template, so it's about the recipient), anything still held
// after the rewrite, and anything older than 2 days is dropped.
const HELD_AFTER = 6 * 36e5;
async function resolveHeld() {
  const { think, isAiConfigured, COMPANY } = require('./brain');
  const rows = await AgentTask.find({ status: 'needs_approval', 'input.qa.heldBatch': true, createdAt: { $lte: new Date(Date.now() - HELD_AFTER) } }).sort({ createdAt: 1 }).limit(3);
  for (const task of rows) {
    const a = byKey[task.agent];
    const job = findJob(task.agent, task.job);
    if (!a || settings.paused?.[a.key] || busy.has(a.key)) continue;
    const drop = async (why) => {
      await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'rejected', decidedBy: `team: ${why}`, finishedAt: new Date() } });
      await log(a.key, 'note', `Dropped what Funmi held (${why}): ${task.summary || task.title}`, { task: task._id });
    };
    const emails = task.input?.emails;
    if (!job?.approve || !settings.autopilot?.[a.key] || !Array.isArray(emails) || task.input?.secondLook || Date.now() - task.createdAt > 2 * 864e5 || !isAiConfigured()) {
      await drop(!Array.isArray(emails) ? 'a held pitch is not sent' : task.input?.secondLook ? 'still not right after a rewrite' : 'too old to send');
      continue;
    }
    busy.add(a.key);
    try {
      const held = task.input.qa?.held || {};
      const Q = require('./qa');
      const fixed = await think(`${COMPANY}

You are ${a.name}, ${a.role}. Funmi (quality) held these emails of yours. Rewrite each one so it fixes exactly what she said, keeping it short, warm, specific to the recipient and true (no invented facts, offers or numbers). If one can't be fixed honestly, return it with "drop": true.
${emails.map((e, i) => `${i + 1}. To ${e.name || e.site || ''} <${e.email}>${e.company ? ` (${e.company})` : ''}\nFunmi: ${held[Q.itemKey(task.job, e)] || task.input.qa?.notes || 'see the email'}\nSubject: ${e.subject}\n${e.text}`).join('\n\n')}

Return ONLY JSON: [{"n": number, "subject": string, "text": string, "drop": boolean}]`, { temperature: 0.5, smart: true, timeoutMs: 120_000 }).catch(() => null);
      const next = emails.map((e, i) => { const f = Array.isArray(fixed) ? fixed.find((x) => x.n === i + 1) : null; return f && !f.drop && f.text ? { ...e, subject: String(f.subject || e.subject).slice(0, 180), text: String(f.text) } : null; }).filter(Boolean);
      if (!next.length) { await drop('couldn\'t be fixed honestly'); continue; }
      task.input = { ...task.input, emails: next, secondLook: true };
      task.markModified('input');
      await log(a.key, 'note', `Rewrote ${next.length} email${next.length === 1 ? '' : 's'} Funmi held, from her notes; back to her for a check`, { task: task._id });
      if (!await sendThroughFunmi(task, job, ctxFor(a.key, task), `${task.summary || task.title} (rewritten)`)) task.status = 'needs_approval';
      await task.save();
    } catch (err) {
      await AgentTask.updateOne({ _id: task._id }, { $set: { status: 'failed', error: String(err.message).slice(0, 500), finishedAt: new Date() } });
    } finally {
      busy.delete(a.key);
    }
  }
}

// A teammate finishes agreed work and tells Bayo; Bayo decides the next
// move on the spot (0–2 follow-on tasks, no busywork). Follow-ons of
// follow-ons stop at depth 2 so the team can't chase its own tail.
async function reportToBayo(task) {
  const who = byKey[task.agent]?.name || task.agent;
  // Michael: nothing is complete until it brings sign-ups (ranks.js).
  const signups = task.status === 'done' ? await require('./ranks').signupLine().catch(() => '') : '';
  const text = task.status === 'done' ? `Bayo, I finished: ${task.title}${task.summary ? `. ${task.summary}` : ''}${signups ? ` (${signups})` : ''}` : `Bayo, I couldn't finish: ${task.title} (${task.error || 'failed'})`;
  emit('agent-done', { agent: task.agent, name: who, text, ok: task.status === 'done', task: String(task._id) });
  if (task.agent === 'bayo' || settings.paused?.bayo) return;
  const depth = Number(task.input?.depth) || 0;
  if (depth >= 2) return;
  await log(task.agent, 'handoff', text, { task: task._id });
  const { think, isAiConfigured, COMPANY, vet } = require('./brain');
  if (!isAiConfigured()) return;
  try {
    const open = await AgentTask.find({ source: { $ne: 'schedule' }, status: { $in: ['queued', 'running', 'needs_approval'] } }).select('agent title').limit(30).lean();
    const r = await think(`${COMPANY}

You are Bayo, growth lead. ${byKey.bayo.expertise}

${who} just told you: "${text}"
${task.result?.report ? `Their work:\n${String(task.result.report).slice(0, 1800)}\n` : ''}
Live numbers:
${M.brief(await metrics())}

Already on the team's plate: ${open.map((t) => `${byKey[t.agent]?.name}: ${t.title}`).join(' | ') || 'nothing'}

Decide the next move that builds on this and gets paying Lagos estates sooner: 0–2 follow-on tasks, only from these jobs, never a repeat of what's already on the plate. If nothing would move the numbers, give none.
${assignableList()}

Return ONLY JSON: {"say": string (one line from you to the team: what happens next and why), "actions": [{"agent": string, "job": string, "title": string, "input": object}]}`, { temperature: 0.5, smart: true, timeoutMs: 60_000 });
    const moves = (Array.isArray(r?.actions) ? r.actions : []).slice(0, 2).map((m) => ({ ...m, input: { ...(m.input && typeof m.input === 'object' ? m.input : {}), depth: depth + 1, ...(m.job === 'agreed-task' && !m.input?.brief ? { brief: m.title } : {}) } }));
    const made = await handoffs({ handoff: (a, j, t, i) => handoff(a, j, t, i, 'bayo') }, moves, 'bayo');
    if (task.call && made.length) await AgentTask.updateMany({ _id: { $in: made.map((m) => m.task) } }, { $set: { call: task.call } });
    const said = vet(r?.say);
    if (said) await log('bayo', 'insight', said.slice(0, 600), { task: task._id });
  } catch (err) {
    console.error('[team] Bayo couldn\'t plan the next move:', err.message);
  }
}

// The last task agreed on a meeting has finished: the chair reports back.
async function callFollowUp(callId) {
  await require('./call').reportIfDone(callId, { log, handoff, emit, settings }).catch((err) => console.error('[team] call follow-up failed:', err.message));
}

// The admin said yes (or no) to a waiting task.
async function decide(id, yes, who) {
  await loadSettings();
  const task = await AgentTask.findOneAndUpdate({ _id: id, status: 'needs_approval' }, { $set: { status: yes ? 'approved' : 'rejected', decidedBy: who } }, { new: true });
  if (!task) throw Object.assign(new Error('That task is no longer waiting for approval'), { status: 409 });
  if (!yes) { await log(task.agent, 'note', `You turned down: ${task.summary || task.title}`, { task: task._id }); if (task.call) await callFollowUp(task.call); return task; }
  const job = findJob(task.agent, task.job);
  busy.add(task.agent);
  try {
    const done = await job.approve(ctxFor(task.agent, task), task);
    copyMichael(task, done).catch((err) => console.warn('[team] copy to Michael failed:', err.message));
    Object.assign(task, { status: 'done', summary: `${task.summary} → ${done.summary}`, result: done.result, finishedAt: new Date() });
    await task.save();
    await log(task.agent, 'done', `${done.summary} (approved by you)`, { task: task._id });
  } catch (err) {
    Object.assign(task, { status: 'failed', error: err.message, finishedAt: new Date() });
    await task.save();
    await log(task.agent, 'error', `Couldn't finish after approval: ${err.message}`, { task: task._id });
  } finally {
    busy.delete(task.agent);
  }
  if (task.call) await callFollowUp(task.call);
  return task;
}

// ── Schedule ────────────────────────────────────────────────────────
// Which scheduled runs are due now: [{ agent, job, runKey }].
function dueRuns(now = new Date()) {
  const day = lagosDay(now);
  const out = [];
  for (const a of AGENTS) {
    for (const j of a.jobs) {
      if (j.at) {
        for (const hm of j.at) {
          const at = lagosAt(day, hm);
          if (now >= at && now - at < 45 * 6e4) out.push({ agent: a.key, job: j.key, title: j.title, runKey: `${a.key}:${j.key}:${day}T${hm}` });
        }
      } else if (j.every) {
        const slot = Math.floor(now.getTime() / (j.every * 6e4));
        out.push({ agent: a.key, job: j.key, title: j.title, runKey: `${a.key}:${j.key}:e${j.every}:${slot}` });
      }
    }
  }
  return out;
}

// When each scheduled job runs next (for the admin page).
function nextRuns(now = new Date()) {
  const res = {};
  for (const a of AGENTS) {
    res[a.key] = a.jobs.filter((j) => j.at || j.every).map((j) => {
      let next;
      if (j.every) next = new Date((Math.floor(now.getTime() / (j.every * 6e4)) + 1) * j.every * 6e4);
      else {
        const day = lagosDay(now);
        const times = j.at.map((hm) => lagosAt(day, hm)).filter((t) => t > now);
        next = times[0] || lagosAt(lagosDay(new Date(+now + 864e5)), j.at[0]);
      }
      return { job: j.key, title: j.title, next, every: j.every || null, at: j.at || null };
    }).sort((x, y) => x.next - y.next);
  }
  return res;
}

async function claimScheduled(now) {
  for (const r of dueRuns(now)) {
    if (settings.paused?.[r.agent] || busy.has(r.agent)) continue;
    // A job with nothing to do doesn't run (no empty "checked: nothing" tasks).
    const j = findJob(r.agent, r.job);
    if (j?.when && !(await j.when(now).catch(() => true))) continue;
    let task;
    try {
      task = await AgentTask.create({ agent: r.agent, job: r.job, title: r.title, runKey: r.runKey, source: 'schedule', status: 'running', startedAt: now });
    } catch (err) {
      if (err.code === 11000) continue; // this window already ran
      throw err;
    }
    runTask(task).catch(() => {});
  }
}

// Sub-agents run their lead's job on their own schedule, in their own lane.
async function claimSubs(now) {
  for (const sa of await SubAgent.find({ status: 'active' }).lean()) {
    if (settings.paused?.[sa.parent] || busy.has(`sub:${sa._id}`) || !findJob(sa.parent, sa.job)) continue;
    const slot = Math.floor(now.getTime() / (sa.everyHours * 36e5));
    let task;
    try {
      task = await AgentTask.create({ agent: sa.parent, job: sa.job, title: findJob(sa.parent, sa.job).title, sub: sa._id, subName: sa.name, input: sa.input || {}, runKey: `sub:${sa._id}:${slot}`, source: 'agent', status: 'running', startedAt: now });
    } catch (err) {
      if (err.code === 11000) continue;
      throw err;
    }
    runTask(task).catch(() => {});
  }
}

async function claimQueued(now) {
  // Queued work for sub-agents (run now from the admin).
  for (const t of await AgentTask.find({ status: 'queued', sub: { $ne: null }, dueAt: { $lte: now } }).select('_id sub agent').lean()) {
    if (settings.paused?.[t.agent] || busy.has(`sub:${t.sub}`)) continue;
    const task = await AgentTask.findOneAndUpdate({ _id: t._id, status: 'queued' }, { $set: { status: 'running', startedAt: now } }, { new: true });
    if (task) runTask(task).catch(() => {});
  }
  for (const a of AGENTS) {
    if (settings.paused?.[a.key] || busy.has(a.key)) continue;
    const task = await AgentTask.findOneAndUpdate(
      { agent: a.key, status: 'queued', sub: null, dueAt: { $lte: now } },
      { $set: { status: 'running', startedAt: now } },
      { sort: { dueAt: 1 }, new: true },
    );
    if (task) runTask(task).catch(() => {});
  }
}

let timer = null;
let ticking = false;
async function tick(now = new Date()) {
  if (ticking) return;
  ticking = true;
  try {
    await loadSettings();
    await claimScheduled(now);
    await claimSubs(now);
    await claimQueued(now);
    await releaseWaiting().catch((err) => console.error('[team] release failed:', err.message));
    if (now.getUTCMinutes() % 10 === 0) {
      await recoverStale().catch((err) => console.error('[team] recover failed:', err.message));
      await closeIdleCalls().catch((err) => console.error('[team] closing idle calls failed:', err.message));
      // In the background: a rewrite and send can take a minute or two.
      resolveHeld().catch((err) => console.error('[team] resolving held batches failed:', err.message));
    }
    await require('./meetings').maybeHold(now, { log, metrics, handoff, settings, emit }).catch((err) => console.error('[team] meeting failed:', err.message));
  } finally {
    ticking = false;
  }
}

async function recoverStale() {
  // Tasks left "running" by a restart (every deploy is one). Work someone
  // asked for goes back in the queue once, so a deploy never makes the team
  // forget it; scheduled runs just wait for their next window.
  const cutoff = new Date(Date.now() - 30 * 6e4);
  const r = await AgentTask.updateMany({ status: 'running', startedAt: { $lt: cutoff }, source: { $ne: 'schedule' }, 'input.restarted': { $ne: true } }, { $set: { status: 'queued', dueAt: new Date(), 'input.restarted': true }, $unset: { startedAt: 1 } });
  if (r.modifiedCount) console.log(`[team] ${r.modifiedCount} interrupted task(s) queued again`);
  const n = await AgentTask.updateMany({ status: 'running', startedAt: { $lt: cutoff } }, { $set: { status: 'failed', error: 'Interrupted by a server restart', finishedAt: new Date() } });
  if (n.modifiedCount) console.log(`[team] ${n.modifiedCount} interrupted task(s) marked failed`);
  // A batch cut off mid-send by a restart: close it with what really went
  // out. Anyone not emailed is still "new" and the next run picks them up.
  for (const t of await AgentTask.find({ status: 'approved', updatedAt: { $lt: new Date(Date.now() - 20 * 6e4) } })) {
    const ids = (t.input?.prospects || t.input?.emails || []).map((e) => e.id).filter(Boolean);
    const sent = ids.length && t.job === 'outreach' ? await require('../../models/Prospect').countDocuments({ _id: { $in: ids }, emailSentAt: { $gte: t.createdAt } })
      : ids.length && t.job === 'follow-up' ? await require('../../models/Prospect').countDocuments({ _id: { $in: ids }, followedUpAt: { $gte: t.createdAt } }) : 0;
    Object.assign(t, { status: 'done', summary: `${t.summary || t.title} → sent ${sent} of ${ids.length} before a server restart; the rest go in the next run`, finishedAt: new Date() });
    await t.save();
  }
}

// A call Michael left stays open for him to rejoin; after 3 quiet hours it
// is wrapped up, so what he said is remembered and its tasks report back.
// A ring he didn't answer ends after 20 minutes.
async function closeIdleCalls() {
  const TeamCall = require('../../models/TeamCall');
  for (const c of await TeamCall.find({ status: 'live', $or: [{ updatedAt: { $lt: new Date(Date.now() - 3 * 36e5) } }, { ringing: true, createdAt: { $lt: new Date(Date.now() - 20 * 6e4) } }] }).select('_id').lean()) {
    await require('./call').end(c._id, { log, handoff, emit, settings });
  }
}

function startTeam() {
  if (timer || !isEnabled()) {
    if (!isEnabled()) console.log('🤖 AI team: DISABLED (TEAM_ENABLED=off)');
    return;
  }
  console.log(`🤖 AI team: ${AGENTS.map((a) => a.name).join(', ')} working around the clock`);
  setTimeout(() => recoverStale().then(() => tick()).catch((err) => console.error('[team] tick failed:', err.message)), 45_000);
  timer = setInterval(() => tick().catch((err) => console.error('[team] tick failed:', err.message)), 60_000);
}

// Run a job now (admin "Run now", or an instruction).
async function runNow(agent, job, input = {}, title, sub = null) {
  const j = findJob(agent, job);
  if (!j) throw Object.assign(new Error('Unknown agent or job'), { status: 400 });
  const t = await AgentTask.create({ agent, job, title: title || j.title, input, source: 'admin', status: 'queued', ...(sub ? { sub: sub._id, subName: sub.name } : {}) });
  await loadSettings();
  if (!busy.has(laneOf(t)) && !settings.paused?.[agent]) {
    const claimed = await AgentTask.findOneAndUpdate({ _id: t._id, status: 'queued' }, { $set: { status: 'running', startedAt: new Date() } }, { new: true });
    if (claimed) runTask(claimed).catch(() => {});
  }
  return t;
}

const status = () => ({ busy: [...busy] });

module.exports = { startTeam, tick, runNow, decide, log, emit, metrics, handoff, loadSettings, saveSettings, getSettings: () => settings, nextRuns, status, lagosDay, lagosAt, lagosHM, isEnabled };
