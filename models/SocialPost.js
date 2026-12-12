const mongoose = require('mongoose');

// One row per social post (ported from Greener Books). slotKey is unique so a
// scheduled slot can only ever post once, even with two server instances.
// Upcoming slots are prepared as drafts (image + caption saved) so a super
// admin can review them; "posting" claims a draft while it's being sent.
const socialPostSchema = new mongoose.Schema({
  slotKey:   { type: String, required: true, unique: true }, // "social:2026-12-12T08:00" or "social:manual:<id>"
  // Where it goes, chosen in admin. Empty = Facebook, plus Instagram when switched on.
  platforms: { type: [{ type: String, enum: ['facebook', 'instagram'] }], default: undefined },
  format:    { type: String },  // feature | steps | sector | pricing | tip | fun | article
  topic:     { type: String },  // feature / journey / sector key, tip category or fun kind
  article:   { type: mongoose.Schema.Types.ObjectId, ref: 'Article', index: true },
  // Tip and fun posts: the words drawn (Gemini or the built-in bank).
  idea: { kind: String, category: String, headline: String, sub: String, options: [String], points: [String], body: String },
  caption:   { type: String },
  captionEdited: { type: Boolean, default: false }, // admin overrode the generated caption
  look:      { type: String },  // brand, mates, guard, christmas…
  image:     { type: Buffer, select: false },        // rendered PNG
  renderedAt: Date,
  scheduledFor: { type: Date, index: true },
  slotTime:  String,            // "08:00" (Lagos); empty for one-off posts
  status:    { type: String, enum: ['draft', 'posting', 'posted', 'failed', 'rejected'], default: 'draft', index: true },
  postedBy:  String,            // "schedule" or the admin's email
  rejectedBy: String,
  editedBy:  String,
  postId:    String,            // Facebook
  postUrl:   String,
  postedAt:  Date,
  error:     String,
  instagram: {
    status:   { type: String, enum: ['posted', 'failed'] },
    caption:  String,           // as sent: links stripped, "link in bio", Instagram hashtags
    postId:   String,
    postUrl:  String,
    postedAt: Date,
    error:    String,
  },
  // Reactions / comments / shares, read back from Facebook after posting.
  engagement: { reactions: Number, comments: Number, shares: Number, checkedAt: Date },
}, { timestamps: true, collection: 'socialposts' });

socialPostSchema.index({ format: 1, topic: 1, createdAt: -1 });

module.exports = mongoose.models.SocialPost || mongoose.model('SocialPost', socialPostSchema);
