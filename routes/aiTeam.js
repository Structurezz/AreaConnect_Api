// Admin → AI team (super admins only): the five agents' live status, feed,
// tasks waiting for approval, morning reports and standups, and controls
// (run a job now, give an instruction, pause, autopilot).

const router = require('express').Router();
const { authenticate, authorize } = require('../middleware/auth');
const AgentTask = require('../models/AgentTask');
const AgentActivity = require('../models/AgentActivity');
const AgentReport = require('../models/AgentReport');
const R = require('../services/team/runner');
const { AGENTS, byKey, findJob } = require('../services/team/agents');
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
      AgentTask.find({ status: 'running' }).select('agent title startedAt').lean(),
      AgentTask.aggregate([{ $match: { finishedAt: { $gte: since } } }, { $group: { _id: { agent: '$agent', status: '$status' }, n: { $sum: 1 } } }]),
      AgentTask.countDocuments({ status: 'needs_approval' }),
      AgentActivity.aggregate([{ $match: { agent: { $ne: 'you' } } }, { $sort: { at: -1 } }, { $group: { _id: '$agent', text: { $first: '$text' }, at: { $first: '$at' }, kind: { $first: '$kind' } } }]),
      AgentReport.find({ title: { $ne: 'In progress…' } }).sort({ createdAt: -1 }).limit(2).select('kind day title headline createdAt').lean(),
    ]);
    const next = R.nextRuns();
    const settings = R.getSettings();
    const queued = await AgentTask.aggregate([{ $match: { status: 'queued' } }, { $group: { _id: '$agent', n: { $sum: 1 } } }]);
    const agents = AGENTS.map((a) => {
      const c = (s) => counts.find((x) => x._id.agent === a.key && x._id.status === s)?.n || 0;
      const run = running.find((t) => t.agent === a.key);
      return {
        key: a.key, name: a.name, role: a.role, color: a.color, mission: a.mission,
        state: settings.paused?.[a.key] ? 'paused' : run ? 'working' : 'ready',
        current: run ? { title: run.title, since: run.startedAt } : null,
        last: lastDone.find((l) => l._id === a.key) || null,
        today: { done: c('done') + c('approved'), failed: c('failed'), queued: queued.find((q) => q._id === a.key)?.n || 0 },
        next: next[a.key].slice(0, 3),
        jobs: a.jobs.map((j) => ({ key: j.key, title: j.title, assignable: Boolean(j.assignable), inputs: j.inputs || '', at: j.at || null, every: j.every || null })),
        autopilotable: Boolean(a.autopilotable), autopilot: Boolean(settings.autopilot?.[a.key]),
      };
    });
    res.set('Cache-Control', 'no-store').json({
      enabled: R.isEnabled(), ai: isAiConfigured(), waiting, agents, settings,
      metrics: await R.metrics().catch(() => null), latestReports: reports,
      schedule: { morning: '07:00', standup: '09:00', tz: 'Africa/Lagos' },
    });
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

// An instruction to one agent or the whole team. Goes into the next standup;
// "do it now" asks Bayo to turn it into tasks straight away.
router.post('/instruct', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim().slice(0, 1000);
    const to = req.body?.to && byKey[req.body.to] ? req.body.to : 'team';
    if (!text) return res.status(400).json({ message: 'Write an instruction' });
    const row = await R.log('you', 'note', text, { data: { to, by: who(req) } });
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
    const report = await require('../services/team/meetings').holdNow(kind, { log: R.log, metrics: R.metrics, handoff: R.handoff, settings: R.getSettings() });
    res.json({ report });
  } catch (err) { fail(res, err); }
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
