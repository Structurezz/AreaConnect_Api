const mongoose = require('mongoose');

// One row per landing-site (area-connector.com) pageview or visitor event,
// written by the public beacon (routes/track.js) and read by the admin
// "Visitor insights" page (controllers/visitorAnalyticsController.js).
//
// Rows with source 'legacy' were converted from the original SiteVisit
// beacon (scripts/backfillVisits.js, and the old /api/analytics/visit
// endpoint still dual-writes here): they have no persistent visitorId (the
// hashed IP stands in), no time-on-page, scroll or events.
//
// Privacy: no raw IP — ipHash is a salted HMAC (utils/visitorUtils.hashIp).
// Retention: rows expire after ~13 months (TTL index on timestamp below).
const RETENTION_DAYS = 400;

const visitSchema = new mongoose.Schema({
  timestamp: { type: Date, default: Date.now },
  // Bumped by heartbeats; "online now" = lastSeen within the live window.
  lastSeen: { type: Date, default: Date.now },

  kind: { type: String, enum: ['pageview', 'event'], default: 'pageview' },
  source: { type: String, enum: ['beacon', 'legacy'], default: 'beacon' },

  // Browser-generated ids. visitorId is persistent (localStorage) so we can
  // tell new from returning visitors; sessionId rotates after 30 min idle;
  // pageviewId lets heartbeats update their own pageview row.
  visitorId: String,
  sessionId: String,
  pageviewId: String,
  seq: { type: Number, default: 1 },          // pageview number within the session (1 = landing)
  isNewVisitor: { type: Boolean, default: false },

  path: String,                               // full path incl. query, e.g. "/get-started?plan=growth"
  pathname: String,                           // path without query, for grouping
  title: String,

  referrer: String,                           // document.referrer (or inferred label), may be ""
  refHost: String,                            // referrer host, "" when direct
  channel: String,                            // Direct | Organic search | Paid | Social | Email | Referral | Internal
  utm: {
    source: String,
    medium: String,
    campaign: String,
    term: String,
    content: String,
  },

  device: {
    type: { type: String },                   // "mobile" | "tablet" | "desktop"
    os: String,
    osVersion: String,
    browser: String,
    browserVersion: String,
    model: String,
  },
  screen: { w: Number, h: Number },
  viewport: { w: Number, h: Number },
  dpr: Number,
  lang: String,
  tz: String,
  net: String,                                // navigator.connection.effectiveType: 4g | 3g | …
  country: String,                            // ISO-3166 alpha-2
  // Best-effort ip-api.com lookup on the first pageview of a session.
  // proxy / hosting = VPN or datacenter exit (country then comes from the timezone).
  geo: {
    city: String,
    region: String,
    isp: String,
    proxy: Boolean,
    hosting: Boolean,
  },

  ipHash: String,
  userAgent: String,

  durationMs: { type: Number, default: 0 },   // time on page, from heartbeats
  scrollPct: { type: Number, default: 0 },    // deepest scroll on the page, 0-100
  loadMs: Number,                             // full page load (first page of a load only)
  ttfbMs: Number,                             // time to first byte (first page of a load only)

  // kind === 'event' only.
  event: {
    name: String,                             // cta_click | get_started_start | get_started_submit | demo_booked | contact_submit | …
    label: String,                            // button text, plan, site type, link host…
    target: String,                           // where a click was going
    value: Number,
    ref: String,                              // e.g. DemoBooking id
  },
}, { timestamps: false, collection: 'visits' });

visitSchema.index({ timestamp: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });
visitSchema.index({ kind: 1, timestamp: -1 });
visitSchema.index({ sessionId: 1, timestamp: 1 });
visitSchema.index({ visitorId: 1, timestamp: -1 });
visitSchema.index({ pageviewId: 1 });
visitSchema.index({ lastSeen: -1 });
visitSchema.index({ 'event.name': 1, timestamp: -1 }, { partialFilterExpression: { kind: 'event' } });

visitSchema.statics.RETENTION_DAYS = RETENTION_DAYS;

module.exports = mongoose.models.Visit || mongoose.model('Visit', visitSchema);
