const mongoose = require('mongoose');

// A smaller agent working under one of the five AI team leads
// (services/team): a named specialist that runs one of its lead's jobs, with
// a fixed focus, on its own schedule ("Lekki scout": Tunde's prospect search,
// facility managers in Lekki, every 6 hours). Hired by the lead (proposed at
// the standup) or by the admin from the department panel. Max 3 per lead.
const subAgentSchema = new mongoose.Schema({
  parent:  { type: String, required: true, index: true },   // ada | tunde | kemi | bayo | ngozi
  name:    { type: String, required: true, trim: true },    // "Lekki scout"
  role:    { type: String, default: '' },                   // one line: what they do
  job:     { type: String, required: true },                // the lead's job they run (agents.js)
  focus:   { type: String, default: '' },                   // plain words, turned into the job's input
  input:   { type: mongoose.Schema.Types.Mixed, default: {} },
  everyHours: { type: Number, default: 6, min: 1, max: 168 },
  status:  { type: String, enum: ['active', 'paused'], default: 'active', index: true },
  hiredBy: { type: String, default: 'you' },                // 'you' or the lead's key
  why:     { type: String, default: '' },
  stats:   { runs: { type: Number, default: 0 }, lastRunAt: Date, lastSummary: String, lastError: String },
}, { timestamps: true });

module.exports = mongoose.model('SubAgent', subAgentSchema);
