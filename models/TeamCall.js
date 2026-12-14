const mongoose = require('mongoose');

// A live standup call with the AI team (admin → AI team → Join the call):
// Michael talks or types, the agents answer in turn (services/team/call.js).
// Actions the team proposes start when Michael says so, or when the call ends.
const teamCallSchema = new mongoose.Schema({
  status: { type: String, enum: ['live', 'ended'], default: 'live', index: true },
  startedBy: String,
  members: [String],                     // agents on the call (all of them by default)
  chair: String,                         // who runs the meeting (Bayo when he's on it)
  agenda: [{ title: String, owner: String, done: { type: Boolean, default: false } }],
  transcript: [{
    agent: String,                       // an agent key, or 'you'
    to: String,                          // who Michael addressed ('team' or an agent)
    text: String,
    checked: [String],                   // what the agents looked up before answering
    kind: String,                        // in a debate: position | challenge | rebuttal | decision
    at: { type: Date, default: Date.now },
  }],
  proposals: [{
    agent: String, job: String, title: String,
    input: { type: mongoose.Schema.Types.Mixed },
    by: String,                          // the agent who proposed it
    status: { type: String, enum: ['proposed', 'started', 'skipped'], default: 'proposed' },
    task: { type: mongoose.Schema.Types.ObjectId, ref: 'AgentTask' },
  }],
  decisions: [{                          // what a debate settled
    topic: String, summary: String, why: String, owner: String, metric: String, deadline: String,
    at: { type: Date, default: Date.now },
  }],
  headline: String,                      // the wrap-up, one line
  ai: { type: Boolean, default: false },
  endedAt: Date,
}, { timestamps: true });

teamCallSchema.index({ createdAt: -1 });

module.exports = mongoose.model('TeamCall', teamCallSchema);
