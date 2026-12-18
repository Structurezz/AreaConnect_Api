const mongoose = require('mongoose');

// A meeting Michael calls with the AI team (admin → AI team → Call):
// Michael talks or types, the agents answer in turn (services/team/call.js).
// Every task agreed on the call is logged straight away; when they are all
// finished the chair reports back to Michael.
const teamCallSchema = new mongoose.Schema({
  status: { type: String, enum: ['live', 'ended'], default: 'live', index: true },
  startedBy: String,
  topic: String,                         // what Michael called the meeting about
  members: [String],                     // agents on the call (all of them by default)
  chair: String,                         // who runs the meeting (Bayo when he's on it)
  agenda: [{ title: String, owner: String, done: { type: Boolean, default: false }, turns: { type: Number, default: 0 } }],
  ringing: { type: Boolean, default: false, index: true }, // an agent is calling Michael and he hasn't picked up
  calledBy: String,                      // the agent who rang him
  reason: String,                        // why they rang
  urgent: { type: Boolean, default: false },
  wrappedAt: Date,                       // the chair finished the agenda and handed back to Michael
  prompts: { debate: [String], ask: [String] }, // quick prompts that follow the conversation (call.js setPrompts)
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
  tasksReportedAt: Date,                 // when the chair told Michael every agreed task was done
  headline: String,                      // the wrap-up, one line
  ai: { type: Boolean, default: false },
  endedAt: Date,
}, { timestamps: true });

teamCallSchema.index({ createdAt: -1 });

module.exports = mongoose.model('TeamCall', teamCallSchema);
