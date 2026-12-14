const mongoose = require('mongoose');

// A comment on one of our Instagram or Facebook posts, and what Ada (the AI
// social media manager, services/social/community.js) did about it.
const socialCommentSchema = new mongoose.Schema({
  platform:  { type: String, enum: ['instagram', 'facebook'], required: true },
  commentId: { type: String, required: true, unique: true },
  post:      { type: mongoose.Schema.Types.ObjectId, ref: 'SocialPost' },
  postUrl:   String,
  from:      String,                       // @username or the person's name
  text:      String,
  at:        Date,                         // when they commented
  status:    { type: String, enum: ['replied', 'waiting', 'skipped', 'failed'], default: 'waiting', index: true },
  reply:     String,                       // what Ada sent (or wants to send)
  why:       String,                       // why it waits / was skipped / failed
  lead:      { type: Boolean, default: false }, // sounds like a site that could buy
  repliedAt: Date,
  repliedBy: String,                       // 'ada' or the admin's email
}, { timestamps: true });

socialCommentSchema.index({ createdAt: -1 });

module.exports = mongoose.model('SocialComment', socialCommentSchema);
