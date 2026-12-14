const mongoose = require('mongoose');

// One row per social post (ported from Greener Books). slotKey is unique so a
// scheduled slot can only ever post once, even with two server instances.
// Upcoming slots are prepared as drafts (image + caption saved) so a super
// admin can review them; "posting" claims a draft while it's being sent.
const socialPostSchema = new mongoose.Schema({
  slotKey:   { type: String, required: true, unique: true }, // "social:2026-12-12T08:00" or "social:manual:<id>"
  // Where it goes, chosen in admin. Empty = Facebook, plus Instagram when switched on.
  platforms: { type: [{ type: String, enum: ['facebook', 'instagram'] }], default: undefined },
  format:    { type: String },  // feature | steps | journey | sector | pricing | tip | fun | article | upload
  topic:     { type: String },  // feature / journey / sector key, tip category or fun kind
  article:   { type: mongoose.Schema.Types.ObjectId, ref: 'Article', index: true },
  // Tip and fun posts: the words drawn (Gemini or the built-in bank).
  idea: { kind: String, category: String, headline: String, sub: String, options: [String], points: [String], body: String },
  caption:   { type: String },
  captionEdited: { type: Boolean, default: false }, // admin overrode the generated caption
  // The ad-studio spec the picture was drawn from (landing src/ads/SocialPost.jsx),
  // and the admin's overrides on top of the default design (colours, layout,
  // phone screen, headline, points…). design survives a redraw.
  spec:      { type: mongoose.Schema.Types.Mixed },
  design:    { type: mongoose.Schema.Types.Mixed },
  postAs:    { type: String, enum: ['image', 'video'], default: 'image' },
  image:     { type: Buffer, select: false },        // rendered PNG (1080×1350)
  // Reel (postAs video): MP4 + poster frame in GridFS (bucket socialMedia).
  media:     { videoId: mongoose.Schema.Types.ObjectId, posterId: mongoose.Schema.Types.ObjectId, seconds: Number, size: Number },
  renderStatus: { type: String, enum: ['pending', 'rendering', 'done', 'failed'], default: 'pending', index: true },
  renderError: String,
  note:      String,            // why the post differs from the plan (e.g. journey → studio Reel), shown in admin
  renderId:  String,            // the newest render; only it may write its result
  // Admin uploads (format "upload"): the original file in GridFS; a video is
  // re-encoded into media.videoId for posting.
  uploaded:  { rawId: mongoose.Schema.Types.ObjectId, name: String, contentType: String, size: Number },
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
  look:      String,            // legacy (SVG renderer)
  instagram: {
    status:   { type: String, enum: ['posted', 'failed'] },
    caption:  String,           // as sent: links stripped, "link in bio", Instagram hashtags
    postId:   String,
    postUrl:  String,
    postedAt: Date,
    error:    String,
    likes:    Number,           // read back from Instagram (refreshEngagement)
    comments: Number,
    checkedAt: Date,
  },
  failAlertedAt: Date,          // Ada reported this failure (once)
  captionBy: String,            // 'ada' when Ada wrote it
  vetted: { by: String, ok: Boolean, why: String, at: Date }, // Funmi's sign-off
  // Reactions / comments / shares, read back from Facebook after posting.
  engagement: { reactions: Number, comments: Number, shares: Number, checkedAt: Date },
}, { timestamps: true, collection: 'socialposts' });

socialPostSchema.index({ format: 1, topic: 1, createdAt: -1 });

module.exports = mongoose.models.SocialPost || mongoose.model('SocialPost', socialPostSchema);
