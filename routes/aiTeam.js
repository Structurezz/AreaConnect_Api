// Admin → AI team (super admins only): the seven agents' live status, feed,
// tasks waiting for approval, morning reports and standups, and controls
// (run a job now, give an instruction, pause, autopilot).

const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const AgentTask = require('../models/AgentTask');
const AgentActivity = require('../models/AgentActivity');
const AgentReport = require('../models/AgentReport');
const R = require('../services/team/runner');
const { AGENTS, byKey, findJob, subJobsFor, subInput, MAX_SUBS } = require('../services/team/agents');
const SubAgent = require('../models/SubAgent');
const { isAiConfigured } = require('../services/team/brain');

router.use(authenticate, authorize('super_admin'));

const who = (req) => req.user?.email || req.user?.name || 'admin';
const fail = (res, err) => res.status(err.status || 500).json({ message: err.message || 'Something went wrong' });

// Agents with what they're doing, today's counts and what's next.
router.get('/overview', async (req, res) => {
  try {
    await R.loadSettings();
    const since = new Date(Date.now() - 864e5);
    const [running, counts, waiting, lastDone, reports] = await Promise.all([
      AgentTask.find({ status: 'running' }).select('agent title startedAt sub subName').lean(),
      AgentTask.aggregate([{ $match: { finishedAt: { $gte: since } } }, { $group: { _id: { agent: '$agent', status: '$status' }, n: { $sum: 1 } } }]),
      AgentTask.countDocuments({ status: 'needs_approval' }),
      AgentActivity.aggregate([{ $match: { agent: { $ne: 'you' } } }, { $sort: { at: -1 } }, { $group: { _id: '$agent', text: { $first: '$text' }, at: { $first: '$at' }, kind: { $first: '$kind' } } }]),
      AgentReport.find({ title: { $ne: 'In progress…' } }).sort({ createdAt: -1 }).limit(2).select('kind day title headline createdAt').lean(),
    ]);
    const next = R.nextRuns();
    const settings = R.getSettings();
    const queued = await AgentTask.aggregate([{ $match: { status: 'queued' } }, { $group: { _id: '$agent', n: { $sum: 1 } } }]);
    const subs = await SubAgent.find({}).sort({ createdAt: 1 }).lean();
    const agents = AGENTS.map((a) => {
      const c = (s) => counts.find((x) => x._id.agent === a.key && x._id.status === s)?.n || 0;
      const run = running.find((t) => t.agent === a.key && !t.sub);
      return {
        key: a.key, name: a.name, role: a.role, color: a.color, mission: a.mission,
        state: settings.paused?.[a.key] ? 'paused' : run ? 'working' : 'ready',
        current: run ? { title: run.title, since: run.startedAt } : null,
        last: lastDone.find((l) => l._id === a.key) || null,
        today: { done: c('done') + c('approved'), failed: c('failed'), queued: queued.find((q) => q._id === a.key)?.n || 0 },
        next: next[a.key].slice(0, 3),
        jobs: a.jobs.map((j) => ({ key: j.key, title: j.title, assignable: Boolean(j.assignable), inputs: j.inputs || '', at: j.at || null, every: j.every || null })),
        autopilotable: Boolean(a.autopilotable), autopilot: Boolean(settings.autopilot?.[a.key]),
        subJobs: subJobsFor(a.key), maxSubs: MAX_SUBS,
        subs: subs.filter((x) => x.parent === a.key).map((x) => {
          const r = running.find((t) => String(t.sub) === String(x._id));
          return { ...x, state: x.status === 'paused' ? 'paused' : r ? 'working' : 'ready', current: r ? { title: r.title, since: r.startedAt } : null, nextAt: x.status === 'active' ? new Date((Math.floor(Date.now() / (x.everyHours * 36e5)) + 1) * x.everyHours * 36e5) : null };
        }),
      };
    });
    res.set('Cache-Control', 'no-store').json({
      enabled: R.isEnabled(), ai: isAiConfigured(), waiting, agents, settings,
      metrics: await R.metrics().catch(() => null), latestReports: reports,
      usage: await require('../services/team/usage').summary().catch(() => null),
      playbook: (await require('../models/AppConfig').findOne({ key: require('../services/team/learn').PLAYBOOK_KEY }).lean().catch(() => null))?.value || null,
      schedule: { morning: '07:00', standup: '09:00', tz: 'Africa/Lagos' },
      ranks: await require('../services/team/ranks').standings().catch(() => null),
    });
  } catch (err) { fail(res, err); }
});

// ── Sub-agents ──────────────────────────────────────────────────────
router.post('/subagents', async (req, res) => {
  try {
    const { parent, name, role = '', job, focus = '', everyHours = 6 } = req.body || {};
    if (!byKey[parent]) return res.status(400).json({ message: 'Pick a department' });
    if (!String(name || '').trim()) return res.status(400).json({ message: 'Give the sub-agent a name' });
    const input = subInput(parent, job, focus);
    if (!input) return res.status(400).json({ message: `${byKey[parent].name}'s sub-agents can't run that job` });
    if (await SubAgent.countDocuments({ parent }) >= MAX_SUBS) return res.status(400).json({ message: `${byKey[parent].name} already has ${MAX_SUBS} sub-agents. Remove one first.` });
    const sa = await SubAgent.create({ parent, name: String(name).trim().slice(0, 40), role: String(role).slice(0, 160), job, focus: String(focus).slice(0, 200), input, everyHours: Math.min(168, Math.max(1, Number(everyHours) || 6)), hiredBy: 'you' });
    await R.log(parent, 'handoff', `You added ${sa.name} to my team: ${sa.focus || sa.role || findJob(parent, job).title} (every ${sa.everyHours} h)`);
    R.emit('subagent', { subagent: sa.toObject() });
    res.json({ subagent: sa });
  } catch (err) { fail(res, err); }
});

router.patch('/subagents/:id', async (req, res) => {
  try {
    const sa = await SubAgent.findById(req.params.id);
    if (!sa) return res.status(404).json({ message: 'Not found' });
    const { status, name, role, focus, everyHours } = req.body || {};
    if (status && ['active', 'paused'].includes(status)) sa.status = status;
    if (name) sa.name = String(name).trim().slice(0, 40);
    if (role != null) sa.role = String(role).slice(0, 160);
    if (everyHours) sa.everyHours = Math.min(168, Math.max(1, Number(everyHours)));
    if (focus != null) { sa.focus = String(focus).slice(0, 200); sa.input = subInput(sa.parent, sa.job, sa.focus) || sa.input; }
    await sa.save();
    if (status) await R.log(sa.parent, 'note', `${sa.name} ${status === 'paused' ? 'paused' : 'back to work'}`);
    R.emit('subagent', { subagent: sa.toObject() });
    res.json({ subagent: sa });
  } catch (err) { fail(res, err); }
});

router.delete('/subagents/:id', async (req, res) => {
  try {
    const sa = await SubAgent.findByIdAndDelete(req.params.id);
    if (!sa) return res.status(404).json({ message: 'Not found' });
    await R.log(sa.parent, 'note', `${sa.name} left the team`);
    R.emit('subagent', { removed: String(sa._id) });
    res.json({ ok: true });
  } catch (err) { fail(res, err); }
});

router.post('/subagents/:id/run', async (req, res) => {
  try {
    const sa = await SubAgent.findById(req.params.id);
    if (!sa) return res.status(404).json({ message: 'Not found' });
    res.json({ task: await R.runNow(sa.parent, sa.job, sa.input || {}, undefined, sa) });
  } catch (err) { fail(res, err); }
});

// One department: its lead, sub-agents, recent work and feed.
router.get('/departments/:key', async (req, res) => {
  try {
    const a = byKey[req.params.key];
    if (!a) return res.status(404).json({ message: 'Not found' });
    const [tasks, feed, subs] = await Promise.all([
      AgentTask.find({ agent: a.key, source: 'schedule' }).sort({ updatedAt: -1 }).limit(40).lean(),
      AgentActivity.find({ agent: a.key }).sort({ at: -1 }).limit(60).lean(),
      SubAgent.find({ parent: a.key }).sort({ createdAt: 1 }).lean(),
    ]);
    // Tasks agreed with Michael (on a call, by him, or asked by a teammate).
    const logged = await AgentTask.find({ agent: a.key, source: { $ne: 'schedule' }, createdAt: { $gte: new Date(Date.now() - 30 * 864e5) } })
      .sort({ createdAt: -1 }).limit(80).populate('call', 'topic headline createdAt').lean();
    res.set('Cache-Control', 'no-store').json({ tasks, logged, feed, subs });
  } catch (err) { fail(res, err); }
});

router.get('/activity', async (req, res) => {
  try {
    const q = {};
    if (req.query.agent) q.agent = req.query.agent;
    if (req.query.before) q.at = { $lt: new Date(req.query.before) };
    if (req.query.after) q.at = { ...(q.at || {}), $gt: new Date(req.query.after) };
    const rows = await AgentActivity.find(q).sort({ at: -1 }).limit(Math.min(200, Number(req.query.limit) || 80)).lean();
    res.set('Cache-Control', 'no-store').json({ items: rows });
  } catch (err) { fail(res, err); }
});

router.get('/tasks', async (req, res) => {
  try {
    const q = {};
    if (req.query.status) q.status = { $in: String(req.query.status).split(',') };
    if (req.query.agent) q.agent = req.query.agent;
    if (req.query.source) q.source = { $in: String(req.query.source).split(',') };
    const rows = await AgentTask.find(q).sort({ updatedAt: -1 }).limit(Math.min(200, Number(req.query.limit) || 60)).lean();
    res.set('Cache-Control', 'no-store').json({ items: rows });
  } catch (err) { fail(res, err); }
});

router.get('/tasks/:id', async (req, res) => {
  try {
    const t = await AgentTask.findById(req.params.id).lean();
    if (!t) return res.status(404).json({ message: 'Not found' });
    res.json({ task: t, feed: await AgentActivity.find({ task: t._id }).sort({ at: 1 }).lean() });
  } catch (err) { fail(res, err); }
});

// Edit what a waiting task will send (e.g. drop a prospect, reword an email).
router.patch('/tasks/:id', async (req, res) => {
  try {
    const t = await AgentTask.findOne({ _id: req.params.id, status: 'needs_approval' });
    if (!t) return res.status(409).json({ message: 'That task is no longer waiting for approval' });
    const { prospects, emails } = req.body || {};
    const input = { ...(t.input || {}) };
    if (Array.isArray(prospects) && input.prospects) input.prospects = input.prospects.filter((p) => prospects.includes(p.id));
    if (Array.isArray(emails) && input.emails) {
      input.emails = emails.map((e) => {
        const orig = input.emails.find((x) => (x.id || x.estate) === (e.id || e.estate));
        return orig ? { ...orig, subject: String(e.subject || orig.subject).slice(0, 200), text: String(e.text || orig.text).slice(0, 4000) } : null;
      }).filter(Boolean);
    }
    t.input = input;
    t.markModified('input');
    await t.save();
    res.json({ task: t });
  } catch (err) { fail(res, err); }
});

router.post('/tasks/:id/approve', async (req, res) => {
  try { res.json({ task: await R.decide(req.params.id, true, who(req)) }); } catch (err) { fail(res, err); }
});
router.post('/tasks/:id/reject', async (req, res) => {
  try { res.json({ task: await R.decide(req.params.id, false, who(req)) }); } catch (err) { fail(res, err); }
});

// Run one of an agent's jobs now.
router.post('/run', async (req, res) => {
  try {
    const { agent, job, input } = req.body || {};
    res.json({ task: await R.runNow(agent, job, input || {}) });
  } catch (err) { fail(res, err); }
});

// Michael gives the team a task. It is always logged and starts now (no
// daily caps: he asked for it). To one agent: the job that does it, or an
// agreed task with his words as the brief. To the whole team: split into
// each agent's part, or Bayo takes it and hands parts out.
router.post('/assign', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    const to = req.body?.to && byKey[req.body.to] ? req.body.to : 'team';
    const due = String(req.body?.due || '').trim().slice(0, 60);
    if (!text) return res.status(400).json({ message: 'Write the task' });
    const brief = `${text}${due ? ` (Michael wants it by ${due})` : ''}`;
    const short = (t) => (t.length > 140 ? `${t.slice(0, 137)}…` : t);
    let moves = [];
    if (isAiConfigured()) {
      const { think, COMPANY } = require('../services/team/brain');
      const { assignableList } = require('../services/team/agents');
      const r = await think(`${COMPANY}

Michael, the founder, has given ${to === 'team' ? 'the team' : byKey[to].name} this task: "${brief}"
${to === 'team' ? 'Split it into 1–3 parts, each for the agent best placed to do it.' : `It is ${byKey[to].name}'s task: 1 part (2 only if it really needs a second step), agent "${to}".`}
Use the job that actually does the work when one fits (prospects, outreach, social-post, write-article, health…); otherwise "agreed-task" with a brief in his words plus exactly what to hand back.
${assignableList()}
Return ONLY JSON: [{"agent": string, "job": string, "title": string (short, what Michael will see), "input": object}]`, { temperature: 0.3, timeoutMs: 40_000 }).catch(() => []);
      const { findJob } = require('../services/team/agents');
      moves = (Array.isArray(r) ? r : []).filter((m) => findJob(m?.agent, m?.job)?.assignable && (to === 'team' || m.agent === to)).slice(0, 3);
    }
    if (!moves.length) moves = [{ agent: to === 'team' ? 'bayo' : to, job: 'agreed-task', title: short(text), input: {} }];
    const tasks = [];
    for (const m of moves) {
      const input = { ...(m.input && typeof m.input === 'object' ? m.input : {}), fromMichael: text, ...(due ? { due } : {}) };
      if (m.job === 'agreed-task') input.brief = to === 'team' && moves.length === 1 ? `Michael gave the whole team this task: "${brief}". Do your part now and hand each teammate their part as an action.` : input.brief || brief;
      tasks.push(await R.runNow(m.agent, m.job, input, short(String(m.title || text))));
    }
    await R.log('you', 'note', `Task for ${to === 'team' ? 'the team' : byKey[to].name}: ${text}`, { data: { to, by: who(req), tasks: tasks.map((t) => String(t._id)) } });
    for (const t of tasks) await R.log(t.agent, 'note', `On it: ${t.title}`, { task: t._id });
    res.json({ tasks });
  } catch (err) { fail(res, err); }
});

// An instruction to one agent or the whole team. Goes into the next standup;
// "do it now" asks Bayo to turn it into tasks straight away.
router.post('/instruct', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    const to = req.body?.to && byKey[req.body.to] ? req.body.to : 'team';
    if (!text) return res.status(400).json({ message: 'Write an instruction' });
    const row = await R.log('you', 'note', text, { data: { to, by: who(req) } });
    // Instructions are standing orders: every agent sees them from now on.
    await require('../services/team/brain').remember({ text: `Michael: ${text}`, agent: to === 'team' ? null : to }, 'michael').catch(() => {});
    let tasks = [];
    if (req.body?.now && isAiConfigured()) {
      const { think, COMPANY } = require('../services/team/brain');
      const { assignableList, handoffs } = require('../services/team/agents');
      const moves = await think(`${COMPANY}\n\nMichael, the founder, just told ${to === 'team' ? 'the AI team' : byKey[to].name}: "${text}"\nTurn it into 1–3 tasks using only these jobs${to === 'team' ? '' : ` (prefer agent "${to}")`}:\n${assignableList()}\nIf none fits, return []. Return ONLY JSON: [{"agent": string, "job": string, "title": string, "input": object}]`, { temperature: 0.4 }).catch(() => []);
      tasks = await handoffs({ handoff: (a, j, t, i) => R.handoff(a, j, t, i, 'you') }, moves, 'you');
      if (tasks.length) await R.log(to === 'team' ? 'bayo' : to, 'note', `On it: ${tasks.map((t) => t.title).join('; ')}`);
      else await R.log(to === 'team' ? 'bayo' : to, 'note', 'Noted. We\'ll pick this up at the next standup.');
    }
    res.json({ activity: row, tasks });
  } catch (err) { fail(res, err); }
});

// Every email the team has written: waiting for approval, sent, failed or
// turned down. One row per recipient.
const EMAIL_JOBS = { 'tunde:outreach': 'Pitch', 'tunde:follow-up': 'Follow-up', 'tunde:send-emails': 'Agreed email', 'ngozi:health': 'Customer check-in', 'ngozi:send-emails': 'Customer email' };
const keyOf = (job, e) => (job === 'health' ? e.estate : e.id);
function emailRows(t) {
  const kind = EMAIL_JOBS[`${t.agent}:${t.job}`];
  const list = t.input?.prospects || t.input?.emails || [];
  const r = t.result || {};
  const failed = new Map((r.failed || []).map((f) => [f.id, f.error]));
  const skipped = new Map((r.skipped || []).map((f) => [f.id, f.why]));
  return list.map((e) => {
    const key = keyOf(t.job, e);
    let status = 'waiting', note = t.input?.qa?.held?.[key] ? `Funmi: ${t.input.qa.held[key]}` : '';
    if (t.status === 'rejected') status = 'turned_down';
    else if (t.status === 'failed') { status = 'failed'; note = t.error || ''; }
    else if (['done', 'approved'].includes(t.status)) {
      if (failed.has(key)) { status = 'failed'; note = failed.get(key); }
      else if (skipped.has(key)) { status = 'skipped'; note = skipped.get(key); }
      else status = r.sent && !r.sent.includes(key) ? 'skipped' : 'sent';
    }
    return {
      task: String(t._id), key, agent: t.agent, kind, status, note,
      to: e.email, name: e.name || e.site || '', company: e.company || e.site || '', city: e.city || '',
      subject: e.subject || `A calmer evening at ${e.company || 'your site'}`,
      text: e.text || null, // pitch emails are the designed template: see the preview
      createdAt: t.createdAt, decidedAt: t.finishedAt || null, decidedBy: t.decidedBy || null,
    };
  });
}

router.get('/emails', async (req, res) => {
  try {
    const q = { $or: Object.keys(EMAIL_JOBS).map((k) => ({ agent: k.split(':')[0], job: k.split(':')[1] })), status: { $in: ['needs_approval', 'done', 'approved', 'rejected', 'failed'] } };
    if (req.query.agent) q.agent = req.query.agent;
    const tasks = await AgentTask.find(q).sort({ createdAt: -1 }).limit(150).lean();
    let rows = tasks.flatMap(emailRows);
    const counts = rows.reduce((c, r) => ({ ...c, [r.status]: (c[r.status] || 0) + 1 }), {});
    if (req.query.status) rows = rows.filter((r) => r.status === req.query.status);
    if (req.query.q) { const n = String(req.query.q).toLowerCase(); rows = rows.filter((r) => [r.to, r.name, r.company, r.subject].some((x) => String(x || '').toLowerCase().includes(n))); }
    res.set('Cache-Control', 'no-store').json({ items: rows.slice(0, 500), counts, total: Object.values(counts).reduce((a, b) => a + b, 0) });
  } catch (err) { fail(res, err); }
});

// Exactly what the recipient sees (images inlined so the browser can show them).
router.get('/emails/preview', async (req, res) => {
  try {
    const t = await AgentTask.findById(req.query.task).lean();
    if (!t || !EMAIL_JOBS[`${t.agent}:${t.job}`]) return res.status(404).json({ message: 'Not found' });
    const e = (t.input?.prospects || t.input?.emails || []).find((x) => String(keyOf(t.job, x)) === String(req.query.key));
    if (!e) return res.status(404).json({ message: 'That email is no longer in the batch' });
    let msg;
    if (t.job === 'outreach') {
      const Prospect = require('../models/Prospect');
      const pr = (await Prospect.findById(e.id).lean()) || e;
      const { sendPitchEmail } = require('../services/emailService');
      msg = await sendPitchEmail({ to: pr.email, name: pr.name, title: pr.title, company: pr.company, city: pr.city, sector: require('../services/emailService').prospectSector(pr), preview: true });
    } else if (t.agent === 'tunde') {
      // Follow-ups and agreed emails to prospects: the pitch template.
      msg = await require('../services/emailService').sendTemplatedEmail({ to: e.email, name: e.name, company: e.company, subject: e.subject, text: e.text, sector: e.sector, preview: true });
    } else {
      msg = require('../services/team/agents').buildPersonal({ to: e.email, subject: e.subject, text: e.text });
    }
    for (const a of msg.attachments || []) {
      const type = a.filename.endsWith('.gif') ? 'image/gif' : 'image/png';
      msg.html = msg.html.split(`cid:${a.contentId}`).join(`data:${type};base64,${a.content.toString('base64')}`);
    }
    res.json({ to: msg.to, subject: msg.subject, replyTo: msg.reply_to || msg.replyTo || 'michael@area-connector.com', from: require('../services/emailService').FROM(), html: msg.html });
  } catch (err) { fail(res, err); }
});

router.get('/reports', async (req, res) => {
  try {
    const q = { title: { $ne: 'In progress…' } };
    if (req.query.kind) q.kind = req.query.kind;
    const rows = await AgentReport.find(q).sort({ day: -1, kind: 1 }).limit(Math.min(60, Number(req.query.limit) || 30)).lean();
    res.set('Cache-Control', 'no-store').json({ items: rows });
  } catch (err) { fail(res, err); }
});

// Hold the morning report or standup now.
router.post('/meetings/:kind', async (req, res) => {
  try {
    const kind = req.params.kind;
    if (!['morning', 'standup'].includes(kind)) return res.status(400).json({ message: 'Unknown meeting' });
    await R.loadSettings();
    const report = await require('../services/team/meetings').holdNow(kind, { log: R.log, metrics: R.metrics, handoff: R.handoff, settings: R.getSettings(), emit: R.emit });
    res.json({ report });
  } catch (err) { fail(res, err); }
});

// ── Comments on our posts (Ada answers them; touchy ones wait here) ───
const SocialComment = require('../models/SocialComment');
router.get('/comments', async (req, res) => {
  try {
    const q = req.query.status ? { status: req.query.status } : {};
    const [items, counts] = await Promise.all([
      SocialComment.find(q).sort({ createdAt: -1 }).limit(Math.min(200, Number(req.query.limit) || 100)).lean(),
      SocialComment.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    ]);
    res.set('Cache-Control', 'no-store').json({ items, counts: Object.fromEntries(counts.map((c) => [c._id, c.n])) });
  } catch (err) { fail(res, err); }
});
router.post('/comments/:id/reply', async (req, res) => {
  try {
    const doc = await SocialComment.findById(req.params.id);
    if (!doc) return res.status(404).json({ message: 'Not found' });
    if (doc.status === 'replied') return res.status(409).json({ message: 'Already answered' });
    const text = String(req.body?.text || doc.reply || '').trim().slice(0, 600);
    if (!text) return res.status(400).json({ message: 'Write a reply' });
    await require('../services/social/community').replyTo(doc, text, who(req));
    if (doc.status === 'failed') return res.status(502).json({ message: doc.why, comment: doc });
    await R.log('ada', 'done', `You answered ${doc.from} on ${doc.platform}`);
    res.json({ comment: doc });
  } catch (err) { fail(res, err); }
});
router.post('/comments/:id/skip', async (req, res) => {
  try {
    const doc = await SocialComment.findByIdAndUpdate(req.params.id, { $set: { status: 'skipped', why: `Skipped by ${who(req)}` } }, { new: true });
    if (!doc) return res.status(404).json({ message: 'Not found' });
    res.json({ comment: doc });
  } catch (err) { fail(res, err); }
});

// ── Team memory: what the team has learned and agreed ───────────────
router.get('/memory', async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json({ items: await require('../services/team/brain').getMemory() }); } catch (err) { fail(res, err); }
});
router.post('/memory', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ message: 'Write what the team should remember' });
    const agent = byKey[req.body?.agent] ? req.body.agent : null;
    res.json({ items: await require('../services/team/brain').remember({ text, agent }, 'michael') });
  } catch (err) { fail(res, err); }
});
router.delete('/memory/:index', async (req, res) => {
  try { res.json({ items: await require('../services/team/brain').forget(req.params.index) }); } catch (err) { fail(res, err); }
});

// ── The live standup call ───────────────────────────────────────────
const Call = require('../services/team/call');
const TeamCall = require('../models/TeamCall');
const { lineAudio, prewarm } = require('../services/team/voice');
const teamCtx = () => ({ log: R.log, handoff: R.handoff, emit: R.emit, settings: R.getSettings() });

// What the team's work produced: emails and what became of them, prospects,
// demos and sign-ups, posts, articles, speed per agent.
router.get('/results', async (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(await require('../services/team/results').results(Math.min(90, Math.max(1, Number(req.query.days) || 7)))); } catch (err) { fail(res, err); }
});

router.get('/calls', async (req, res) => {
  try {
    const rows = await TeamCall.find({}).sort({ createdAt: -1 }).limit(20).select('status headline topic startedBy calledBy reason members createdAt endedAt proposals transcript decisions').lean();
    res.set('Cache-Control', 'no-store').json({ items: rows.map((c) => ({ ...c, transcript: undefined, lines: c.transcript.length, questions: c.transcript.filter((l) => l.agent === 'you').length, started: c.proposals.filter((p) => p.status === 'started').length, proposals: undefined })) });
  } catch (err) { fail(res, err); }
});
// An agent calling Michael (shown anywhere in the admin until he answers).
router.get('/calls/ringing', async (req, res) => {
  try {
    const call = await TeamCall.findOne({ status: 'live', ringing: true }).sort({ createdAt: -1 }).select('calledBy reason urgent topic members createdAt').lean();
    res.set('Cache-Control', 'no-store').json({ call: call || null });
  } catch (err) { fail(res, err); }
});
router.post('/calls/:id/answer', async (req, res) => {
  try { res.json({ call: await Call.answer(req.params.id) }); } catch (err) { fail(res, err); }
});
router.post('/calls/:id/decline', async (req, res) => {
  try { await R.loadSettings(); res.json({ call: await Call.end(req.params.id, teamCtx()) }); } catch (err) { fail(res, err); }
});
// One line in that agent's own voice (WAV). Usually ready already: it was
// started the moment the line was written.
router.post('/calls/voice', async (req, res) => {
  try {
    const { agent, text } = req.body || {};
    if (!byKey[agent] || !String(text || '').trim()) return res.status(400).json({ message: 'Say who and what' });
    const { buf, mime } = await lineAudio(agent, String(text));
    res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=3600' }).send(buf);
  } catch (err) {
    console.error('[ai-team] voice', err.message);
    res.status(502).json({ message: 'Voice unavailable' });
  }
});
router.get('/calls/:id', async (req, res) => {
  try {
    const call = await TeamCall.findById(req.params.id).lean();
    if (!call) return res.status(404).json({ message: 'Call not found' });
    res.set('Cache-Control', 'no-store').json({ call });
  } catch (err) { fail(res, err); }
});
// Join: rejoins a call started in the last hour, else starts a new one.
router.post('/calls', async (req, res) => {
  try {
    const all = AGENTS.map((a) => a.key);
    const members = Array.isArray(req.body?.members) && req.body.members.length ? all.filter((k) => req.body.members.includes(k)) : all;
    // Rejoin a call from the last hour with the same people.
    const live = req.body?.fresh || req.body?.topic ? null : (await TeamCall.find({ status: 'live', createdAt: { $gte: new Date(Date.now() - 36e5) } }).sort({ createdAt: -1 }).limit(10))
      .find((c) => [...(c.members?.length ? c.members : all)].sort().join() === [...members].sort().join());
    const call = live || await Call.start(who(req), members, req.body?.topic);
    if (!live) prewarm(call.transcript);
    res.json({ call, rejoined: Boolean(live) });
  } catch (err) { fail(res, err); }
});
router.post('/calls/:id/say', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ message: 'Say something' });
    const out = await Call.reply(req.params.id, text, req.body?.to, teamCtx());
    prewarm(out.lines);
    res.json({ lines: out.lines, proposals: out.proposals, roster: out.roster || null, call: out.call });
  } catch (err) { fail(res, err); }
});
// The chair runs the next part of the meeting.
router.post('/calls/:id/next', async (req, res) => {
  try {
    const out = await Call.next(req.params.id, teamCtx());
    prewarm(out.lines);
    res.json({ lines: out.lines, done: out.done, wrapped: Boolean(out.wrapped), started: out.started || 0, error: out.error, roster: out.roster || null, call: out.call });
  } catch (err) { fail(res, err); }
});
// Michael's voice → text (a WAV recorded in the browser).
const audioUpload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
router.post('/calls/transcribe', audioUpload.single('audio'), async (req, res) => {
  try {
    if (!req.file?.buffer?.length) return res.status(400).json({ message: 'No audio received' });
    const text = await require('../services/team/brain').transcribe(req.file.buffer, req.file.mimetype || 'audio/wav');
    res.json({ text });
  } catch (err) { fail(res, err); }
});
router.post('/calls/:id/debate', async (req, res) => {
  try {
    const out = await Call.debate(req.params.id, req.body?.topic, teamCtx());
    prewarm(out.lines);
    res.json({ lines: out.lines, decision: out.decision, proposals: out.proposals, roster: null, call: out.call });
  } catch (err) { fail(res, err); }
});
router.post('/calls/:id/proposals/:pid', async (req, res) => {
  try { res.json({ call: await Call.decide(req.params.id, req.params.pid, Boolean(req.body?.start), teamCtx()) }); } catch (err) { fail(res, err); }
});
router.post('/calls/:id/members', async (req, res) => {
  try {
    const out = await Call.addMembers(req.params.id, req.body?.add, teamCtx());
    prewarm(out.lines);
    res.json({ lines: out.lines, roster: { left: [], joined: [], members: out.call.members }, call: out.call });
  } catch (err) { fail(res, err); }
});
// Pick a finished meeting up again where it stopped.
router.post('/calls/:id/resume', async (req, res) => {
  try {
    await R.loadSettings();
    const out = await Call.resume(req.params.id, teamCtx());
    prewarm(out.lines);
    res.json({ lines: out.lines, call: out.call });
  } catch (err) { fail(res, err); }
});
// Ends at once; the write-up happens afterwards.
router.post('/calls/:id/end', async (req, res) => {
  try { await R.loadSettings(); res.json({ call: await Call.end(req.params.id, teamCtx()) }); } catch (err) { fail(res, err); }
});

router.patch('/settings', async (req, res) => {
  try {
    const { autopilot, paused, reportTo } = req.body || {};
    const clean = (o, keys) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)).map(([k, v]) => [k, Boolean(v)])) : undefined);
    const s = await R.saveSettings({
      autopilot: clean(autopilot, AGENTS.filter((a) => a.autopilotable).map((a) => a.key)),
      paused: clean(paused, AGENTS.map((a) => a.key)),
      reportTo,
    });
    if (autopilot) for (const [k, v] of Object.entries(clean(autopilot, Object.keys(byKey)) || {})) await R.log(k, 'note', v ? 'Autopilot on: I\'ll send my emails without waiting for approval' : 'Autopilot off: my emails will wait for your approval');
    if (paused) for (const [k, v] of Object.entries(clean(paused, Object.keys(byKey)) || {})) await R.log(k, 'note', v ? 'Paused by you' : 'Back to work');
    res.json({ settings: s });
  } catch (err) { fail(res, err); }
});

module.exports = router;
