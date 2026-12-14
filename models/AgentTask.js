const mongoose = require('mongoose');

// One piece of work for an AI team member (services/team). Scheduled jobs,
// standup action items and the admin's instructions all become tasks.
// Anything that reaches someone outside the company (an email to a prospect
// or a customer) waits as "needs_approval" unless that agent is on autopilot.
const agentTaskSchema = new mongoose.Schema({
  agent:   { type: String, required: true, index: true },   // ada | tunde | kemi | bayo | ngozi
  job:     { type: String, required: true },                // the job that does it (agents.js)
  title:   { type: String, required: true },
  // Run by a sub-agent (models/SubAgent) working under `agent`.
  sub:     { type: mongoose.Schema.Types.ObjectId, ref: 'SubAgent', index: true },
  subName: String,
  // A scheduled run's window ("tunde:prospects:2026-12-13T10"): unique, so a
  // job runs once per window even with several server instances.
  runKey:  { type: String, unique: true, sparse: true },
  call:    { type: mongoose.Schema.Types.ObjectId, ref: 'TeamCall', index: true }, // agreed on this call
  source:  { type: String, enum: ['schedule', 'standup', 'admin', 'agent'], default: 'schedule' },
  status:  { type: String, enum: ['queued', 'running', 'done', 'failed', 'needs_approval', 'approved', 'rejected', 'skipped'], default: 'queued', index: true },
  input:   { type: mongoose.Schema.Types.Mixed, default: {} },
  result:  { type: mongoose.Schema.Types.Mixed },
  summary: String,               // one line for the feed and reports
  error:   String,
  dueAt:   { type: Date, default: Date.now, index: true },
  startedAt: Date,
  finishedAt: Date,
  decidedBy: String,             // who approved / rejected
}, { timestamps: true });

agentTaskSchema.index({ agent: 1, createdAt: -1 });

module.exports = mongoose.model('AgentTask', agentTaskSchema);
