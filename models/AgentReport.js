const mongoose = require('mongoose');

// The AI team's morning report and daily standup (services/team/meetings.js).
const agentReportSchema = new mongoose.Schema({
  kind:  { type: String, enum: ['morning', 'standup'], required: true },
  day:   { type: String, required: true },               // Lagos date, "2026-12-13"
  title: String,
  headline: String,                                      // the one thing to know
  metrics: { type: mongoose.Schema.Types.Mixed },        // snapshot (metrics.js)
  // morning: one section per agent
  sections: [{ agent: String, did: [String], plan: [String], numbers: [String], blockers: [String], agreedDone: [String], agreedOpen: [String] }],
  // standup: who said what, and what was agreed
  transcript: [{ agent: String, text: String }],
  actions: [{ agent: String, job: String, title: String, task: { type: mongoose.Schema.Types.ObjectId, ref: 'AgentTask' } }],
  emailedTo: [String],
  ai: { type: Boolean, default: false },                 // written by Gemini (else the template)
}, { timestamps: true });

agentReportSchema.index({ kind: 1, day: 1 }, { unique: true });

module.exports = mongoose.model('AgentReport', agentReportSchema);
