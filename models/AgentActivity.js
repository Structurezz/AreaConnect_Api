const mongoose = require('mongoose');

// The AI team's live feed (admin → AI team): what each agent is doing, did,
// found or needs. Kept 60 days.
const agentActivitySchema = new mongoose.Schema({
  agent: { type: String, required: true, index: true },
  kind:  { type: String, enum: ['start', 'done', 'insight', 'alert', 'error', 'handoff', 'note'], default: 'note' },
  text:  { type: String, required: true },
  task:  { type: mongoose.Schema.Types.ObjectId, ref: 'AgentTask' },
  data:  { type: mongoose.Schema.Types.Mixed },
  at:    { type: Date, default: Date.now },
});

agentActivitySchema.index({ at: -1 });
agentActivitySchema.index({ at: 1 }, { expireAfterSeconds: 60 * 864e2 });

module.exports = mongoose.model('AgentActivity', agentActivitySchema);
