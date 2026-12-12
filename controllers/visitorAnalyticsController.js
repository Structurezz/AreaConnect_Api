const Visit = require('../models/Visit');
const DemoBooking = require('../models/DemoBooking');
const Estate = require('../models/Estate');
const Article = require('../models/Article');
const {
  classifyChannel, hostOf, pageGroup, SECTOR_PAGES, PRODUCT_PAGES, INTENT_RE, BLOG_ARTICLE_RE,
} = require('../utils/visitorUtils');

// Landing-site (area-connector.com) visitor analytics for the admin
// "Visitor insights" page. Reads the rows written by the public beacon
// (routes/track.js) plus legacy SiteVisit rows converted by
// scripts/backfillVisits.js. Ported from BritBooks' Visitors page with the
// shop concepts swapped for ours: CTA clicks, get-started, sign-ups, demo
// bookings and contact forms. All calendar maths (today, day buckets,
// heatmap) is in Lagos time.

const TZ = 'Africa/Lagos';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LIVE_WINDOW_MS = 2 * 60 * 1000;
const MAX_SESSION_MS = 4 * HOUR;
const MAX_SPAN_DAYS = 400;

// Conversion events: a session "converted" with a sign-up hand-off or a demo
// booking; a "lead" also counts the contact form.
const CONVERSION_EVENTS = ['get_started_submit', 'demo_booked'];
const LEAD_EVENTS = [...CONVERSION_EVENTS, 'contact_submit', 'newsletter_subscribe'];
const OUTBOUND_EVENTS = ['app_store_click', 'whatsapp_click', 'email_click', 'phone_click', 'outbound_click'];

// ── time helpers ────────────────────────────────────────────────────────────
const fmtParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const tzParts = (d) => Object.fromEntries(fmtParts.formatToParts(d).map((p) => [p.type, p.value]));

function tzMidnight(d) {
  const p = tzParts(d);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  const offset = asUtc - Math.floor(d.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day) - offset);
}
const dayKey = (d) => { const p = tzParts(d); return `${p.year}-${p.month}-${p.day}`; };
const hourKey = (d) => { const p = tzParts(d); return `${p.year}-${p.month}-${p.day}T${p.hour}`; };
const minuteKey = (d) => { const p = tzParts(d); return `${p.hour}:${p.minute}`; };

const PRESET_DAYS = { '7d': 7, '30d': 30, '90d': 90, '12m': 365 };

function parseRange(q = {}) {
  const now = new Date();
  let start;
  let end = now;
  let label = String(q.range || '7d');

  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (dateRe.test(q.from || '') && dateRe.test(q.to || '')) {
    label = 'custom';
    start = tzMidnight(new Date(`${q.from}T12:00:00Z`));
    end = new Date(Math.min(now.getTime(), tzMidnight(new Date(`${q.to}T12:00:00Z`)).getTime() + DAY));
    if (!(end > start)) end = new Date(start.getTime() + DAY);
    if (end - start > MAX_SPAN_DAYS * DAY) start = new Date(end.getTime() - MAX_SPAN_DAYS * DAY);
  } else if (label === 'today') {
    start = tzMidnight(now);
  } else if (label === 'yesterday') {
    end = tzMidnight(now);
    start = tzMidnight(new Date(end.getTime() - 12 * HOUR));
  } else if (label === '24h') {
    start = new Date(now.getTime() - DAY);
  } else {
    if (!PRESET_DAYS[label]) label = '7d';
    start = tzMidnight(new Date(now.getTime() - (PRESET_DAYS[label] - 1) * DAY));
  }

  const span = end - start;
  return {
    label, start, end, unit: span <= 2 * DAY ? 'hour' : 'day',
    prevStart: new Date(start.getTime() - span), prevEnd: start,
  };
}

// ── shared aggregation pieces ───────────────────────────────────────────────
const inRange = (start, end) => ({ timestamp: { $gte: start, $lt: end } });

const VISITOR = { $ifNull: ['$visitorId', '$sessionId'] };
const PATHNAME = { $ifNull: ['$pathname', { $arrayElemAt: [{ $split: [{ $ifNull: ['$path', ''] }, '?'] }, 0] }] };
const REF = { $ifNull: ['$referrer', ''] };
const refIs = (regex) => ({ $regexMatch: { input: REF, regex } });
const REFHOST = {
  $ifNull: ['$refHost', {
    $let: {
      vars: { m: { $regexFind: { input: REF, regex: /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?:[/?#\s]|$)/i } } },
      in: { $toLower: { $ifNull: [{ $arrayElemAt: ['$$m.captures', 0] }, ''] } },
    },
  }],
};
const CHANNEL = {
  $ifNull: ['$channel', {
    $switch: {
      branches: [
        { case: { $eq: [REF, ''] }, then: 'Direct' },
        { case: refIs(/\(ads\)/i), then: 'Paid' },
        { case: refIs(/area-connector|areaconnect\.pro|localhost|127\.0\.0\.1/i), then: 'Internal' },
        { case: refIs(/google\.|bing\.com|duckduckgo|yahoo\.|ecosia|yandex|baidu|startpage|brave\.com|qwant|chatgpt|perplexity/i), then: 'Organic search' },
        { case: refIs(/facebook|instagram|t\.co\b|twitter|x\.com|linkedin|lnkd\.in|pinterest|reddit|tiktok|youtube|youtu\.be|threads\.net|whatsapp|wa\.me|snapchat|bsky|nairaland/i), then: 'Social' },
        { case: refIs(/mail\.|outlook\.|resend|newsletter|email/i), then: 'Email' },
      ],
      default: 'Referral',
    },
  }],
};
const pathIs = (re) => ({ $regexMatch: { input: PATHNAME, regex: re } });

const sessionGroup = {
  $group: {
    _id: '$sessionId',
    visitorId: { $first: VISITOR },
    start: { $min: '$timestamp' },
    end: { $max: '$lastSeen' },
    pageviews: { $sum: 1 },
    paths: { $push: PATHNAME },
    landing: { $first: PATHNAME },
    landingPath: { $first: '$path' },
    exit: { $last: PATHNAME },
    channel: { $first: CHANNEL },
    refHost: { $first: REFHOST },
    referrer: { $first: '$referrer' },
    utm: { $first: '$utm' },
    device: { $first: '$device' },
    country: { $first: '$country' },
    geo: { $first: '$geo' },
    lang: { $first: '$lang' },
    tz: { $first: '$tz' },
    net: { $first: '$net' },
    screen: { $first: '$screen' },
    viewport: { $first: '$viewport' },
    ipHash: { $first: '$ipHash' },
    isNew: { $max: '$isNewVisitor' },
    // Legacy (old beacon) rows can't tell new from returning.
    tracked: { $max: { $cond: [{ $and: [{ $gt: ['$visitorId', null] }, { $ne: ['$source', 'legacy'] }] }, true, false] } },
    engagedMs: { $sum: { $ifNull: ['$durationMs', 0] } },
    maxScroll: { $max: '$scrollPct' },
    viewedIntent: { $max: pathIs(INTENT_RE) },
    viewedPricing: { $max: { $eq: [PATHNAME, '/pricing'] } },
    sawGetStarted: { $max: { $eq: [PATHNAME, '/get-started'] } },
    sawContact: { $max: { $eq: [PATHNAME, '/contact'] } },
    viewedArticle: { $max: pathIs(BLOG_ARTICLE_RE) },
  },
};

const sessionStages = (match) => [
  { $match: { kind: 'pageview', ...match } },
  { $sort: { timestamp: 1 } },
  sessionGroup,
];

const sessionDuration = (s) =>
  Math.min(MAX_SESSION_MS, Math.max(0, new Date(s.end) - new Date(s.start), s.engagedMs || 0));

async function loadSessions(start, end) {
  return Visit.aggregate(sessionStages(inRange(start, end))).allowDiskUse(true);
}

const evCount = (name) => ({ $sum: { $cond: [Array.isArray(name) ? { $in: ['$event.name', name] } : { $eq: ['$event.name', name] }, 1, 0] } });

async function loadEventsBySession(match) {
  const rows = await Visit.aggregate([
    { $match: { kind: 'event', ...match } },
    {
      $group: {
        _id: '$sessionId',
        ctas: evCount('cta_click'),
        gsStarts: evCount('get_started_start'),
        signUps: evCount('get_started_submit'),
        demos: evCount('demo_booked'),
        contacts: evCount('contact_submit'),
        plans: evCount('pricing_plan_click'),
        blogReads: evCount('blog_read'),
        appStore: evCount('app_store_click'),
        whatsapp: evCount('whatsapp_click'),
        outbound: evCount(OUTBOUND_EVENTS),
        newsletter: evCount('newsletter_subscribe'),
        searches: evCount('search'),
      },
    },
  ]).allowDiskUse(true);
  return new Map(rows.map((r) => [r._id, r]));
}

const converted = (ev) => !!(ev && (ev.signUps || ev.demos));
const isLead = (ev) => !!(ev && (ev.signUps || ev.demos || ev.contacts || ev.newsletter));

// Real outcomes from the database (the beacon can only see the hand-off to
// the manager app, not the finished registration).
async function dbOutcomes(start, end) {
  const range = { createdAt: { $gte: start, $lt: end } };
  const [demos, signUps] = await Promise.all([
    DemoBooking.countDocuments({ ...range, status: 'booked' }),
    Estate.countDocuments({ ...range, 'onboarding.source': { $in: ['self', null] } }),
  ]);
  return { demos, signUps };
}

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (n, d) => (d ? round1((n / d) * 100) : 0);
const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const quantile = (arr, q) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

function kpis(sessions, events) {
  const visitors = new Set();
  const newVisitors = new Set();
  const trackedVisitors = new Set();
  let pageviews = 0, bounces = 0, durationSum = 0, engaged = 0, scrollSum = 0;
  let intent = 0, pricing = 0, getStarted = 0, ctaSessions = 0, ctaClicks = 0, convertedN = 0, leads = 0;
  let signUps = 0, signUpSessions = 0, demos = 0, demoSessions = 0, contacts = 0, contactSessions = 0;
  let planClicks = 0, blogReads = 0, blogReadSessions = 0, articleSessions = 0;
  let appStore = 0, whatsapp = 0, outbound = 0, newsletter = 0, searches = 0;

  for (const s of sessions) {
    visitors.add(s.visitorId);
    if (s.tracked) trackedVisitors.add(s.visitorId);
    if (s.isNew) newVisitors.add(s.visitorId);
    pageviews += s.pageviews;
    if (s.pageviews === 1) bounces++;
    const dur = sessionDuration(s);
    durationSum += dur;
    scrollSum += s.maxScroll || 0;
    const ev = events.get(s._id);
    const conv = converted(ev);
    if (s.pageviews > 1 || dur >= 10_000 || ev?.ctas || conv) engaged++;
    if (s.viewedIntent) intent++;
    if (s.viewedPricing) pricing++;
    if (s.sawGetStarted || ev?.gsStarts || ev?.signUps) getStarted++;
    if (s.viewedArticle) articleSessions++;
    if (ev?.ctas) { ctaSessions++; ctaClicks += ev.ctas; }
    if (conv) convertedN++;
    if (isLead(ev)) leads++;
    if (ev?.signUps) { signUpSessions++; signUps += ev.signUps; }
    if (ev?.demos) { demoSessions++; demos += ev.demos; }
    if (ev?.contacts) { contactSessions++; contacts += ev.contacts; }
    if (ev?.blogReads) { blogReadSessions++; blogReads += ev.blogReads; }
    planClicks += ev?.plans || 0;
    appStore += ev?.appStore || 0;
    whatsapp += ev?.whatsapp || 0;
    outbound += ev?.outbound || 0;
    newsletter += ev?.newsletter || 0;
    searches += ev?.searches || 0;
  }
  const n = sessions.length;
  return {
    visitors: visitors.size,
    newVisitors: newVisitors.size,
    returningVisitors: Math.max(0, trackedVisitors.size - newVisitors.size),
    untrackedVisitors: visitors.size - trackedVisitors.size,
    sessions: n,
    pageviews,
    pagesPerSession: n ? round1(pageviews / n) : 0,
    sessionsPerVisitor: visitors.size ? round1(n / visitors.size) : 0,
    avgSessionMs: n ? Math.round(durationSum / n) : 0,
    avgScroll: n ? Math.round(scrollSum / n) : 0,
    bounceRate: pct(bounces, n),
    engagedRate: pct(engaged, n),
    intentSessions: intent,
    pricingSessions: pricing,
    getStartedSessions: getStarted,
    articleSessions,
    ctaSessions,
    ctaClicks,
    ctaRate: pct(ctaSessions, n),
    signUps,
    signUpSessions,
    demos,
    demoSessions,
    contacts,
    contactSessions,
    convertedSessions: convertedN,
    conversionRate: pct(convertedN, n),
    leadSessions: leads,
    leadRate: pct(leads, n),
    planClicks,
    blogReads,
    blogReadSessions,
    blogReadRate: pct(blogReadSessions, articleSessions),
    appStoreClicks: appStore,
    whatsappClicks: whatsapp,
    outboundClicks: outbound,
    newsletter,
    searches,
  };
}

// Group sessions by a key and report sessions, share, bounce, CTA and conversions.
function breakdown(sessions, events, keyFn, limit = 15) {
  const map = new Map();
  for (const s of sessions) {
    const key = keyFn(s) || 'Unknown';
    const row = map.get(key) || { key, sessions: 0, pageviews: 0, bounces: 0, durationSum: 0, conversions: 0, leads: 0, ctas: 0, newSessions: 0, visitors: new Set() };
    row.sessions++;
    row.pageviews += s.pageviews;
    row.visitors.add(s.visitorId);
    if (s.isNew) row.newSessions++;
    if (s.pageviews === 1) row.bounces++;
    row.durationSum += sessionDuration(s);
    const ev = events.get(s._id);
    if (ev?.ctas) row.ctas++;
    if (converted(ev)) row.conversions++;
    if (isLead(ev)) row.leads++;
    map.set(key, row);
  }
  const total = sessions.length;
  return [...map.values()]
    .sort((a, b) => b.sessions - a.sessions)
    .slice(0, limit)
    .map((r) => ({
      key: r.key,
      sessions: r.sessions,
      visitors: r.visitors.size,
      pageviews: r.pageviews,
      share: pct(r.sessions, total),
      newRate: pct(r.newSessions, r.sessions),
      bounceRate: pct(r.bounces, r.sessions),
      avgSessionMs: Math.round(r.durationSum / r.sessions),
      ctaRate: pct(r.ctas, r.sessions),
      conversions: r.conversions,
      conversionRate: pct(r.conversions, r.sessions),
      leads: r.leads,
    }));
}

function distribution(values, buckets) {
  const out = buckets.map(([label]) => ({ label, count: 0 }));
  for (const v of values) {
    const i = buckets.findIndex(([, max]) => v <= max);
    out[i === -1 ? out.length - 1 : i].count++;
  }
  return out;
}

function bucketKeys(start, end, unit) {
  const keys = [];
  if (unit === 'hour') {
    for (let t = Math.floor(start.getTime() / HOUR) * HOUR; t < end.getTime(); t += HOUR) keys.push(hourKey(new Date(t)));
  } else {
    // Step from midday so a clock change never skips or repeats a date.
    for (let t = tzMidnight(start).getTime() + 12 * HOUR; t - 12 * HOUR < end.getTime(); t += DAY) keys.push(dayKey(new Date(t)));
  }
  return [...new Set(keys)];
}

// "Pricing | AreaConnector" → "Pricing".
const cleanTitle = (t = '') => String(t || '').replace(/\s*[|–—]\s*AreaConnector\s*$/i, '').trim();

// The overview runs ~15 aggregations; admins flick between tabs and ranges,
// so keep each result for a minute.
const OVERVIEW_TTL_MS = 60 * 1000;
const overviewCache = new Map();

// Builds the overview payload. Exported separately so it can be smoke-tested
// without an HTTP request.
async function buildOverview(query = {}) {
  const r = parseRange(query);
  const match = inRange(r.start, r.end);
  const pvMatch = { kind: 'pageview', ...match };
  const fmt = r.unit === 'hour' ? '%Y-%m-%dT%H' : '%Y-%m-%d';

  const [
    sessions, prevSessions, events, prevEvents, pages, series, eventSeries, heat, articles, eventRows, speedRows, db, prevDb,
  ] = await Promise.all([
    loadSessions(r.start, r.end),
    loadSessions(r.prevStart, r.prevEnd),
    loadEventsBySession(match),
    loadEventsBySession(inRange(r.prevStart, r.prevEnd)),
    Visit.aggregate([
      { $match: pvMatch },
      { $sort: { timestamp: -1 } },
      {
        $group: {
          _id: PATHNAME,
          title: { $max: '$title' },
          pageviews: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
          entrances: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$seq', 0] }, 1] }, 1, 0] } },
          timeSum: { $sum: { $ifNull: ['$durationMs', 0] } },
          timed: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$durationMs', 0] }, 0] }, 1, 0] } },
          scrollSum: { $sum: { $ifNull: ['$scrollPct', 0] } },
          scrolled: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$scrollPct', 0] }, 0] }, 1, 0] } },
          loadSum: { $sum: { $ifNull: ['$loadMs', 0] } },
          loaded: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$loadMs', 0] }, 0] }, 1, 0] } },
        },
      },
      { $sort: { pageviews: -1 } },
      {
        $project: {
          _id: 0, path: '$_id', title: 1, pageviews: 1, entrances: 1, timeSum: 1,
          uniqueSessions: { $size: '$sessions' },
          avgTimeMs: { $cond: [{ $gt: ['$timed', 0] }, { $round: [{ $divide: ['$timeSum', '$timed'] }, 0] }, 0] },
          avgScroll: { $cond: [{ $gt: ['$scrolled', 0] }, { $round: [{ $divide: ['$scrollSum', '$scrolled'] }, 0] }, 0] },
          avgLoadMs: { $cond: [{ $gt: ['$loaded', 0] }, { $round: [{ $divide: ['$loadSum', '$loaded'] }, 0] }, 0] },
        },
      },
    ]).allowDiskUse(true),
    Visit.aggregate([
      { $match: pvMatch },
      {
        $group: {
          _id: { $dateToString: { format: fmt, date: '$timestamp', timezone: TZ } },
          pageviews: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
          visitors: { $addToSet: VISITOR },
          newVisitors: { $addToSet: { $cond: ['$isNewVisitor', VISITOR, '$$REMOVE'] } },
          mobile: { $addToSet: { $cond: [{ $eq: ['$device.type', 'mobile'] }, '$sessionId', '$$REMOVE'] } },
        },
      },
      {
        $project: {
          pageviews: 1, sessions: { $size: '$sessions' }, visitors: { $size: '$visitors' },
          newVisitors: { $size: '$newVisitors' }, mobile: { $size: '$mobile' },
        },
      },
    ]).allowDiskUse(true),
    Visit.aggregate([
      { $match: { kind: 'event', ...match } },
      {
        $group: {
          _id: { $dateToString: { format: fmt, date: '$timestamp', timezone: TZ } },
          ctaClicks: evCount('cta_click'),
          getStarted: evCount('get_started_start'),
          signUps: evCount('get_started_submit'),
          demos: evCount('demo_booked'),
          contacts: evCount('contact_submit'),
          blogReads: evCount('blog_read'),
        },
      },
    ]),
    Visit.aggregate([
      { $match: pvMatch },
      {
        $group: {
          _id: { d: { $dayOfWeek: { date: '$timestamp', timezone: TZ } }, h: { $hour: { date: '$timestamp', timezone: TZ } } },
          pageviews: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
        },
      },
      { $project: { pageviews: 1, sessions: { $size: '$sessions' } } },
    ]),
    Visit.aggregate([
      { $match: { ...pvMatch, $or: [{ pathname: BLOG_ARTICLE_RE }, { pathname: null, path: BLOG_ARTICLE_RE }] } },
      { $sort: { timestamp: -1 } },
      {
        $group: {
          _id: PATHNAME,
          titles: { $addToSet: '$title' },
          pageviews: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
          visitors: { $addToSet: VISITOR },
          entrances: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$seq', 0] }, 1] }, 1, 0] } },
          timeSum: { $sum: { $ifNull: ['$durationMs', 0] } },
          timed: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$durationMs', 0] }, 0] }, 1, 0] } },
          scrollSum: { $sum: { $ifNull: ['$scrollPct', 0] } },
          scrolled: { $sum: { $cond: [{ $gt: [{ $ifNull: ['$scrollPct', 0] }, 0] }, 1, 0] } },
        },
      },
      { $sort: { pageviews: -1 } },
      { $limit: 60 },
      {
        $project: {
          _id: 0, path: '$_id', titles: { $slice: ['$titles', 5] }, pageviews: 1, sessions: 1, entrances: 1,
          uniqueSessions: { $size: '$sessions' }, visitors: { $size: '$visitors' },
          avgTimeMs: { $cond: [{ $gt: ['$timed', 0] }, { $round: [{ $divide: ['$timeSum', '$timed'] }, 0] }, 0] },
          avgScroll: { $cond: [{ $gt: ['$scrolled', 0] }, { $round: [{ $divide: ['$scrollSum', '$scrolled'] }, 0] }, 0] },
        },
      },
    ]),
    Visit.find({ kind: 'event', ...match })
      .select('timestamp sessionId visitorId path pathname event country device')
      .lean(),
    Visit.find({ ...pvMatch, loadMs: { $gt: 0 } })
      .select('pathname loadMs ttfbMs device.type net')
      .lean(),
    dbOutcomes(r.start, r.end),
    dbOutcomes(r.prevStart, r.prevEnd),
  ]);

  const sessionById = new Map(sessions.map((s) => [s._id, s]));

  // Time series, with empty buckets filled in.
  const seriesMap = new Map(series.map((s) => [s._id, s]));
  const eventMap = new Map(eventSeries.map((s) => [s._id, s]));
  const timeseries = bucketKeys(r.start, r.end, r.unit).map((k) => ({
    t: k,
    pageviews: seriesMap.get(k)?.pageviews || 0,
    sessions: seriesMap.get(k)?.sessions || 0,
    visitors: seriesMap.get(k)?.visitors || 0,
    newVisitors: seriesMap.get(k)?.newVisitors || 0,
    mobile: seriesMap.get(k)?.mobile || 0,
    ctaClicks: eventMap.get(k)?.ctaClicks || 0,
    getStarted: eventMap.get(k)?.getStarted || 0,
    signUps: eventMap.get(k)?.signUps || 0,
    demos: eventMap.get(k)?.demos || 0,
    contacts: eventMap.get(k)?.contacts || 0,
    blogReads: eventMap.get(k)?.blogReads || 0,
  }));

  // Heatmap rows Monday → Sunday (Mongo's $dayOfWeek is 1 = Sunday).
  const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
  const hourly = Array.from({ length: 24 }, (_, h) => ({ label: String(h).padStart(2, '0'), pageviews: 0, sessions: 0 }));
  const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label) => ({ label, pageviews: 0, sessions: 0 }));
  for (const h of heat) {
    const d = (h._id.d + 5) % 7;
    heatmap[d][h._id.h] = h.pageviews;
    hourly[h._id.h].pageviews += h.pageviews;
    hourly[h._id.h].sessions += h.sessions;
    weekdays[d].pageviews += h.pageviews;
    weekdays[d].sessions += h.sessions;
  }

  // Exits per page come from the session list.
  const exits = new Map();
  for (const s of sessions) exits.set(s.exit, (exits.get(s.exit) || 0) + 1);
  const allPages = pages.map((p) => ({
    ...p,
    title: cleanTitle(p.title),
    group: pageGroup(p.path),
    exits: exits.get(p.path) || 0,
    exitRate: pct(exits.get(p.path) || 0, p.pageviews),
  }));
  const topPages = allPages.slice(0, 150).map(({ timeSum, ...p }) => p);

  // Sections of the site.
  const groupMap = new Map();
  for (const p of allPages) {
    const g = groupMap.get(p.group) || { key: p.group, pageviews: 0, pages: 0, timeSum: 0, entrances: 0, exits: 0 };
    g.pageviews += p.pageviews; g.pages++; g.timeSum += p.timeSum || 0; g.entrances += p.entrances; g.exits += p.exits;
    groupMap.set(p.group, g);
  }
  const totalPv = allPages.reduce((s, p) => s + p.pageviews, 0);
  const pageGroups = [...groupMap.values()].sort((a, b) => b.pageviews - a.pageviews).map((g) => ({
    key: g.key, pageviews: g.pageviews, pages: g.pages, share: pct(g.pageviews, totalPv),
    avgTimeMs: g.pageviews ? Math.round(g.timeSum / g.pageviews) : 0, entrances: g.entrances, exits: g.exits,
  }));

  const landingPages = breakdown(sessions, events, (s) => s.landing, 30);
  const exitPages = [...exits.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 30)
    .map(([path, n]) => ({ path, exits: n, share: pct(n, sessions.length) }));

  // Page-to-page flow: what people open next.
  const flowMap = new Map();
  const secondMap = new Map();
  for (const s of sessions) {
    const p = (s.paths || []).filter((x, i, a) => i === 0 || x !== a[i - 1]);
    for (let i = 0; i < p.length - 1; i++) {
      const k = `${p[i]}\u0000${p[i + 1]}`;
      flowMap.set(k, (flowMap.get(k) || 0) + 1);
    }
    if (p.length > 1) {
      const k = `${p[0]}\u0000${p[1]}`;
      secondMap.set(k, (secondMap.get(k) || 0) + 1);
    }
  }
  const toFlow = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([k, count]) => { const [from, to] = k.split('\u0000'); return { from, to, count }; });
  const flows = toFlow(flowMap, 30);
  const afterLanding = toFlow(secondMap, 15);

  // ── Events → conversion reports ──
  const ctaLabels = new Map(), ctaPages = new Map(), plans = new Map(), sectorPicks = new Map(), outbound = new Map(), searchTerms = new Map();
  const readsByPath = new Map();
  const conversionsRaw = [];
  const bump = (map, key, e, extra = {}) => {
    if (!key) return null;
    const row = map.get(key) || { key, count: 0, sessions: new Set(), ...extra };
    row.count++; row.sessions.add(e.sessionId);
    map.set(key, row);
    return row;
  };
  for (const e of eventRows) {
    const ev = e.event || {};
    if (ev.name === 'cta_click') {
      const row = bump(ctaLabels, ev.label || ev.target || '(no label)', e, { pages: new Map(), target: ev.target || '' });
      row.pages.set(e.pathname || '/', (row.pages.get(e.pathname || '/') || 0) + 1);
      if (ev.target) row.target = ev.target;
      bump(ctaPages, e.pathname || '/', e);
    } else if (ev.name === 'pricing_plan_click') {
      bump(plans, ev.label || '(unknown)', e);
    } else if (ev.name === 'get_started_start' || ev.name === 'get_started_submit') {
      const row = bump(sectorPicks, ev.label || '(none)', e, { picks: 0, submits: 0 });
      if (ev.name === 'get_started_start') row.picks++; else row.submits++;
    } else if (OUTBOUND_EVENTS.includes(ev.name)) {
      const row = bump(outbound, `${ev.name}\u0000${ev.label || ev.target || ''}`, e, { name: ev.name, label: ev.label || ev.target || '' });
      if (ev.target && !row.target) row.target = ev.target;
    } else if (ev.name === 'blog_read') {
      const k = e.pathname || '';
      const row = readsByPath.get(k) || new Set();
      row.add(e.sessionId);
      readsByPath.set(k, row);
    } else if (ev.name === 'search') {
      const t = searchTerms.get(ev.label) || { term: ev.label, searches: 0, sessions: new Set(), lastAt: e.timestamp };
      t.searches++; t.sessions.add(e.sessionId);
      if (e.timestamp > t.lastAt) t.lastAt = e.timestamp;
      searchTerms.set(ev.label, t);
    }
    if (LEAD_EVENTS.includes(ev.name)) conversionsRaw.push(e);
  }
  const convOf = (set) => [...set].filter((sid) => converted(events.get(sid))).length;
  const ctaByLabel = [...ctaLabels.values()].sort((a, b) => b.count - a.count).slice(0, 40).map((c) => ({
    label: c.key, target: c.target, clicks: c.count, sessions: c.sessions.size, conversions: convOf(c.sessions),
    conversionRate: pct(convOf(c.sessions), c.sessions.size),
    topPage: [...c.pages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '',
  }));
  const ctaByPage = [...ctaPages.values()].sort((a, b) => b.count - a.count).slice(0, 25).map((c) => ({
    path: c.key, clicks: c.count, sessions: c.sessions.size,
  }));
  const planInterest = [...plans.values()].sort((a, b) => b.count - a.count).map((p) => ({
    plan: p.key, clicks: p.count, sessions: p.sessions.size, conversions: convOf(p.sessions),
  }));
  const siteTypePicks = [...sectorPicks.values()].sort((a, b) => b.count - a.count).map((p) => ({
    type: p.key, picks: p.picks, submits: p.submits, sessions: p.sessions.size,
  }));
  const outboundClicks = [...outbound.values()].sort((a, b) => b.count - a.count).slice(0, 30).map((o) => ({
    name: o.name, label: o.label, target: o.target || '', clicks: o.count, sessions: o.sessions.size,
  }));
  const topSearches = [...searchTerms.values()].sort((a, b) => b.searches - a.searches).slice(0, 40).map((t) => ({
    term: t.term, searches: t.searches, uniqueSessions: t.sessions.size, lastAt: t.lastAt,
  }));

  // Conversion rate of sessions that viewed each solution / product / pricing page.
  const PAGE_LABELS = { '/pricing': 'Pricing', '/features': 'Features', ...SECTOR_PAGES, ...PRODUCT_PAGES };
  const pageConv = new Map(Object.keys(PAGE_LABELS).map((p) => [p, { sessions: 0, conversions: 0, leads: 0, ctas: 0 }]));
  for (const s of sessions) {
    const ev = events.get(s._id);
    for (const p of new Set(s.paths || [])) {
      const row = pageConv.get(p);
      if (!row) continue;
      row.sessions++;
      if (converted(ev)) row.conversions++;
      if (isLead(ev)) row.leads++;
      if (ev?.ctas) row.ctas++;
    }
  }
  const intentPages = [...pageConv.entries()].map(([path, v]) => ({
    path, label: PAGE_LABELS[path],
    kind: SECTOR_PAGES[path] ? 'Solution' : PRODUCT_PAGES[path] ? 'Product' : 'Page',
    sessions: v.sessions, ctaRate: pct(v.ctas, v.sessions), conversions: v.conversions, conversionRate: pct(v.conversions, v.sessions), leads: v.leads,
  })).sort((a, b) => b.sessions - a.sessions);

  // Blog articles: views, read-through and the conversions they assisted.
  const slugs = articles.map((a) => decodeURIComponent(a.path.replace(/^\/blog\//, '').split('/')[0]));
  const articleTitles = slugs.length
    ? new Map((await Article.find({ slug: { $in: slugs } }).select('slug title').lean()).map((a) => [a.slug, a.title]))
    : new Map();
  const topArticles = articles.map(({ titles, sessions: sids, ...a }, i) => {
    const readers = readsByPath.get(a.path) || new Set();
    const assisted = (sids || []).filter((sid) => converted(events.get(sid))).length;
    return {
      ...a,
      slug: slugs[i],
      title: articleTitles.get(slugs[i]) || (titles || []).map(cleanTitle).find(Boolean) || '',
      reads: readers.size,
      readRate: pct(readers.size, a.uniqueSessions),
      assisted,
    };
  });

  // Page speed (first page of each load carries timings).
  const speedBy = (keyFn) => {
    const m = new Map();
    for (const s of speedRows) {
      const k = keyFn(s) || 'Unknown';
      const row = m.get(k) || { key: k, loads: [], ttfb: [] };
      row.loads.push(s.loadMs);
      if (s.ttfbMs) row.ttfb.push(s.ttfbMs);
      m.set(k, row);
    }
    return [...m.values()].sort((a, b) => b.loads.length - a.loads.length).slice(0, 15).map((x) => ({
      key: x.key, samples: x.loads.length, medianMs: median(x.loads), p75Ms: quantile(x.loads, 0.75), p95Ms: quantile(x.loads, 0.95), ttfbMs: median(x.ttfb),
    }));
  };
  const allLoads = speedRows.map((s) => s.loadMs);
  const speed = {
    samples: allLoads.length,
    medianMs: median(allLoads),
    p75Ms: quantile(allLoads, 0.75),
    p95Ms: quantile(allLoads, 0.95),
    ttfbMs: median(speedRows.map((s) => s.ttfbMs).filter(Boolean)),
    ttfbP75Ms: quantile(speedRows.map((s) => s.ttfbMs).filter(Boolean), 0.75),
    byGroup: speedBy((s) => pageGroup(s.pathname)),
    byPage: speedBy((s) => s.pathname),
    byDevice: speedBy((s) => s.device?.type),
    byNetwork: speedBy((s) => s.net),
    distribution: distribution(allLoads, [['< 1s', 1000], ['1–2s', 2000], ['2–3s', 3000], ['3–5s', 5000], ['5–10s', 10000], ['10s+', Infinity]]),
  };

  // Most engaged visitors in the period.
  const byVisitor = new Map();
  for (const s of sessions) {
    const v = byVisitor.get(s.visitorId) || {
      visitorId: s.visitorId, sessions: 0, pageviews: 0, durationMs: 0, lastSeen: s.end, firstSeen: s.start,
      country: s.country, city: s.geo?.city || '', device: s.device, channel: s.channel, ctas: 0, conversions: 0, leads: 0, sessionId: s._id,
    };
    v.sessions++;
    v.pageviews += s.pageviews;
    v.durationMs += sessionDuration(s);
    if (s.end > v.lastSeen) { v.lastSeen = s.end; v.sessionId = s._id; }
    if (s.start < v.firstSeen) v.firstSeen = s.start;
    const ev = events.get(s._id);
    v.ctas += ev?.ctas || 0;
    if (converted(ev)) v.conversions++;
    if (isLead(ev)) v.leads++;
    byVisitor.set(s.visitorId, v);
  }
  const topVisitors = [...byVisitor.values()]
    .sort((a, b) => b.sessions - a.sessions || b.pageviews - a.pageviews)
    .slice(0, 25);

  // Loyalty: how often visitors come back, and when each was first seen.
  const firstSeenRows = await Visit.aggregate([
    { $match: { kind: 'pageview', visitorId: { $in: [...byVisitor.keys()] } } },
    { $group: { _id: '$visitorId', first: { $min: '$timestamp' } } },
  ]).allowDiskUse(true);
  const visitsPer = [...byVisitor.values()].map((v) => v.sessions);
  const nowMs = Date.now();
  const visitorAge = firstSeenRows.filter((f) => f.first).map((f) => (nowMs - new Date(f.first).getTime()) / DAY);
  const loyalty = {
    sessionsPerVisitor: distribution(visitsPer, [['1', 1], ['2', 2], ['3', 3], ['4–5', 5], ['6–10', 10], ['11+', Infinity]]),
    visitorAge: distribution(visitorAge, [['< 1 day', 1], ['1–7 days', 7], ['1–4 weeks', 28], ['1–3 months', 90], ['3+ months', Infinity]]),
  };

  // Recent sign-ups, demo bookings, contact forms and newsletter sign-ups,
  // with the session that produced them (demo bookings show who booked).
  const recentRaw = conversionsRaw.sort((a, b) => b.timestamp - a.timestamp).slice(0, 40);
  const bookingIds = recentRaw.filter((e) => e.event?.name === 'demo_booked' && /^[a-f\d]{24}$/i.test(e.event?.ref || '')).map((e) => e.event.ref);
  const bookings = bookingIds.length
    ? new Map((await DemoBooking.find({ _id: { $in: bookingIds } }).select('name email company start status').lean()).map((b) => [String(b._id), b]))
    : new Map();
  const recentConversions = recentRaw.map((e) => {
    const s = sessionById.get(e.sessionId);
    const b = e.event?.ref ? bookings.get(e.event.ref) : null;
    return {
      at: e.timestamp, sessionId: e.sessionId, visitorId: e.visitorId, name: e.event?.name, label: e.event?.label, path: e.pathname,
      channel: s?.channel, landing: s?.landing, country: s?.country || e.country, device: s?.device || e.device,
      booking: b ? { name: b.name, email: b.email, company: b.company, start: b.start, status: b.status } : null,
    };
  });

  const utmCampaigns = breakdown(
    sessions.filter((s) => s.utm?.campaign || s.utm?.source),
    events,
    (s) => [s.utm?.source || '(none)', s.utm?.medium || '(none)', s.utm?.campaign || '(none)'].join(' / '),
    25,
  );

  const cur = kpis(sessions, events);
  const prev = kpis(prevSessions, prevEvents);
  const funnel = [
    { step: 'Visited the site', sessions: cur.sessions },
    { step: 'Viewed pricing, a solution or product page', sessions: cur.intentSessions },
    { step: 'Started get-started', sessions: cur.getStartedSessions },
    { step: 'Signed up or booked a demo', sessions: cur.convertedSessions },
  ];
  const withDb = (k, d) => ({ ...k, dbSignUps: d.signUps, dbDemos: d.demos, dbLeads: d.signUps + d.demos, dbConversion: pct(d.signUps + d.demos, k.sessions), avgLoadMs: 0 });

  return {
    range: { label: r.label, start: r.start, end: r.end, unit: r.unit, prevStart: r.prevStart, prevEnd: r.prevEnd },
    generatedAt: new Date(),
    kpis: { ...withDb(cur, db), avgLoadMs: speed.medianMs },
    prevKpis: withDb(prev, prevDb),
    timeseries,
    heatmap,
    hourly,
    weekdays,
    funnel,
    channels: breakdown(sessions, events, (s) => s.channel || 'Direct', 10),
    referrers: breakdown(sessions.filter((s) => s.refHost && s.channel !== 'Internal'), events, (s) => s.refHost, 30),
    referrerUrls: breakdown(sessions.filter((s) => /^https?:/.test(s.referrer || '') && s.channel !== 'Internal'), events, (s) => s.referrer.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), 30),
    utmCampaigns,
    devices: breakdown(sessions, events, (s) => s.device?.type, 5),
    os: breakdown(sessions, events, (s) => s.device?.os, 10),
    osVersions: breakdown(sessions, events, (s) => (s.device?.os ? `${s.device.os}${s.device.osVersion ? ` ${s.device.osVersion}` : ''}` : ''), 15),
    browsers: breakdown(sessions, events, (s) => s.device?.browser, 10),
    browserVersions: breakdown(sessions, events, (s) => (s.device?.browser ? `${s.device.browser}${s.device.browserVersion ? ` ${s.device.browserVersion}` : ''}` : ''), 15),
    models: breakdown(sessions.filter((s) => s.device?.model), events, (s) => s.device.model, 15),
    countries: breakdown(sessions, events, (s) => s.country, 40),
    cities: breakdown(sessions.filter((s) => s.geo?.city), events, (s) => `${s.geo.city}${s.country ? `, ${s.country}` : ''}`, 25),
    timezones: breakdown(sessions.filter((s) => s.tz), events, (s) => s.tz, 20),
    languages: breakdown(sessions, events, (s) => s.lang, 15),
    screens: breakdown(sessions.filter((s) => s.screen?.w), events, (s) => `${s.screen.w}×${s.screen.h}`, 12),
    viewports: breakdown(sessions.filter((s) => s.viewport?.w), events, (s) => `${s.viewport.w}×${s.viewport.h}`, 12),
    networks: breakdown(sessions.filter((s) => s.net), events, (s) => s.net, 6),
    visitorTypes: breakdown(sessions, events, (s) => (!s.tracked ? 'Not recorded' : s.isNew ? 'New' : 'Returning'), 3),
    vpn: breakdown(sessions.filter((s) => s.geo), events, (s) => (s.geo.proxy || s.geo.hosting ? 'VPN / datacenter' : 'Home or mobile network'), 2),
    pagesPerSession: distribution(sessions.map((s) => s.pageviews), [['1', 1], ['2', 2], ['3–5', 5], ['6–10', 10], ['11–20', 20], ['21+', Infinity]]),
    sessionLength: distribution(sessions.map(sessionDuration), [
      ['< 10s', 10e3], ['10–30s', 30e3], ['30s–1m', 60e3], ['1–3m', 180e3], ['3–10m', 600e3], ['10–30m', 1800e3], ['30m+', Infinity],
    ]),
    scrollDepth: distribution(sessions.filter((s) => s.tracked).map((s) => s.maxScroll || 0), [['0–25%', 25], ['25–50%', 50], ['50–75%', 75], ['75–99%', 99], ['100%', Infinity]]),
    loyalty,
    topPages,
    pageGroups,
    landingPages,
    exitPages,
    flows,
    afterLanding,
    topArticles,
    ctaByLabel,
    ctaByPage,
    planInterest,
    siteTypePicks,
    intentPages,
    outboundClicks,
    topSearches,
    recentConversions,
    speed,
    topVisitors,
  };
}

// GET /api/admin/visitors/overview?range=today|yesterday|24h|7d|30d|90d|12m  (or from/to=YYYY-MM-DD)
exports.getOverview = async (req, res) => {
  try {
    const r = parseRange(req.query);
    const cacheKey = r.label === 'custom' ? `${req.query.from}|${req.query.to}` : r.label;
    const hit = overviewCache.get(cacheKey);
    if (hit && Date.now() - hit.at < OVERVIEW_TTL_MS && req.query.fresh !== '1') return res.json(hit.data);
    const payload = await buildOverview(req.query);
    overviewCache.set(cacheKey, { at: Date.now(), data: payload });
    if (overviewCache.size > 30) overviewCache.delete(overviewCache.keys().next().value);
    return res.json(payload);
  } catch (err) {
    console.error('[admin.visitors.overview]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ── Live ────────────────────────────────────────────────────────────────────
async function buildLive() {
  const now = new Date();
  const since = new Date(now.getTime() - LIVE_WINDOW_MS);
  const todayStart = tzMidnight(now);
  const minutesStart = new Date(now.getTime() - 30 * 60 * 1000);
  // Same time yesterday, for the "vs yesterday" comparison.
  const yStart = new Date(todayStart.getTime() - DAY);
  const yNow = new Date(now.getTime() - DAY);

  const [active, feed, perMinuteRows, todaySessions, todayPageviews, ySessions, yPageviews, todayEvents] = await Promise.all([
    Visit.aggregate([
      { $match: { kind: 'pageview', lastSeen: { $gte: since } } },
      { $sort: { lastSeen: -1 } },
      {
        $group: {
          _id: '$sessionId',
          visitorId: { $first: VISITOR },
          path: { $first: '$path' },
          title: { $first: '$title' },
          lastSeen: { $first: '$lastSeen' },
          pageEnteredAt: { $first: '$timestamp' },
          scrollPct: { $first: '$scrollPct' },
          device: { $first: '$device' },
          country: { $first: '$country' },
          geo: { $first: '$geo' },
          isNew: { $max: '$isNewVisitor' },
        },
      },
      { $sort: { lastSeen: -1 } },
      { $limit: 200 },
    ]),
    Visit.find({ timestamp: { $gte: minutesStart } })
      .sort({ timestamp: -1 })
      .limit(80)
      .select('timestamp kind sessionId visitorId path title event device country channel refHost')
      .lean(),
    Visit.aggregate([
      { $match: { kind: 'pageview', timestamp: { $gte: minutesStart } } },
      {
        $group: {
          _id: { $dateToString: { format: '%H:%M', date: '$timestamp', timezone: TZ } },
          pageviews: { $sum: 1 },
          sessions: { $addToSet: '$sessionId' },
        },
      },
    ]),
    Visit.distinct('sessionId', { kind: 'pageview', timestamp: { $gte: todayStart } }).then((a) => a.length),
    Visit.countDocuments({ kind: 'pageview', timestamp: { $gte: todayStart } }),
    Visit.distinct('sessionId', { kind: 'pageview', timestamp: { $gte: yStart, $lt: yNow } }).then((a) => a.length),
    Visit.countDocuments({ kind: 'pageview', timestamp: { $gte: yStart, $lt: yNow } }),
    Visit.aggregate([
      { $match: { kind: 'event', timestamp: { $gte: todayStart } } },
      { $group: { _id: '$event.name', n: { $sum: 1 } } },
    ]),
  ]);

  // Session context (start, pages, landing, source) for everyone online.
  const ids = active.map((a) => a._id);
  const recent = { timestamp: { $gte: new Date(now.getTime() - 12 * HOUR) } };
  const [ctxRows, evMap] = await Promise.all([
    ids.length
      ? Visit.aggregate([
        { $match: { kind: 'pageview', sessionId: { $in: ids }, ...recent } },
        { $sort: { timestamp: 1 } },
        { $group: { _id: '$sessionId', start: { $min: '$timestamp' }, pages: { $sum: 1 }, landing: { $first: PATHNAME }, channel: { $first: CHANNEL }, refHost: { $first: REFHOST } } },
      ])
      : [],
    ids.length ? loadEventsBySession({ sessionId: { $in: ids }, ...recent }) : new Map(),
  ]);
  const ctx = new Map(ctxRows.map((c) => [c._id, c]));

  const perMinuteMap = new Map(perMinuteRows.map((p) => [p._id, p]));
  const perMinute = [];
  for (let t = Math.floor(minutesStart.getTime() / 60000) * 60000 + 60000; t <= now.getTime(); t += 60000) {
    const k = minuteKey(new Date(t));
    perMinute.push({ t: k, pageviews: perMinuteMap.get(k)?.pageviews || 0, sessions: perMinuteMap.get(k)?.sessions.length || 0 });
  }

  const visitors = active.map((a) => {
    const c = ctx.get(a._id) || {};
    const ev = evMap.get(a._id);
    return {
      sessionId: a._id,
      visitorId: a.visitorId,
      path: a.path,
      title: cleanTitle(a.title),
      lastSeen: a.lastSeen,
      pageEnteredAt: a.pageEnteredAt,
      scrollPct: a.scrollPct || 0,
      device: a.device,
      country: a.country,
      city: a.geo?.city || '',
      isNew: a.isNew,
      sessionStart: c.start || a.pageEnteredAt,
      pages: c.pages || 1,
      landing: c.landing,
      channel: c.channel,
      refHost: c.refHost,
      ctas: ev?.ctas || 0,
      signUps: ev?.signUps || 0,
      demos: ev?.demos || 0,
      contacts: ev?.contacts || 0,
    };
  });

  const count = (fn) => visitors.reduce((m, v) => { const k = fn(v) || 'Unknown'; m[k] = (m[k] || 0) + 1; return m; }, {});
  const pageCounts = count((v) => v.path?.split('?')[0]);
  const evToday = Object.fromEntries(todayEvents.map((e) => [e._id, e.n]));
  const onPath = (p) => visitors.filter((v) => v.path?.split('?')[0] === p).length;

  return {
    at: now,
    windowMs: LIVE_WINDOW_MS,
    onlineNow: visitors.length,
    today: {
      sessions: todaySessions, pageviews: todayPageviews,
      ctaClicks: evToday.cta_click || 0, getStarted: evToday.get_started_start || 0,
      signUps: evToday.get_started_submit || 0, demos: evToday.demo_booked || 0, contacts: evToday.contact_submit || 0,
      blogReads: evToday.blog_read || 0,
    },
    yesterdaySoFar: { sessions: ySessions, pageviews: yPageviews },
    byDevice: count((v) => v.device?.type),
    byCountry: count((v) => v.country),
    byChannel: count((v) => v.channel),
    bySection: count((v) => pageGroup(v.path?.split('?')[0])),
    byPage: Object.entries(pageCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([path, n]) => ({ path, visitors: n })),
    onGetStarted: onPath('/get-started'),
    onPricing: onPath('/pricing'),
    onContact: onPath('/contact'),
    converted: visitors.filter((v) => v.signUps || v.demos).length,
    perMinute,
    visitors,
    feed: feed.map((f) => ({ ...f, title: cleanTitle(f.title) })),
  };
}

// GET /api/admin/visitors/live — who is on the site right now.
exports.getLive = async (req, res) => {
  try {
    return res.json(await buildLive());
  } catch (err) {
    console.error('[admin.visitors.live]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ── Sessions ────────────────────────────────────────────────────────────────
const legacyChannel = (ref = '') => {
  const h = hostOf(String(ref || '').split(' ')[0]);
  const refHost = h.includes('.') ? h : '';
  return classifyChannel({ refHost, utm: {}, referrer: ref || '' });
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EVENT_OUTCOMES = {
  signedUp: 'get_started_submit', demo: 'demo_booked', contact: 'contact_submit', cta: 'cta_click',
  startedGs: 'get_started_start', plan: 'pricing_plan_click', blogRead: 'blog_read', newsletter: 'newsletter_subscribe',
  outbound: OUTBOUND_EVENTS, converted: CONVERSION_EVENTS, lead: LEAD_EVENTS,
};

async function buildSessions(query = {}) {
  const r = parseRange(query);
  const match = inRange(r.start, r.end);
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.max(1, Math.min(2000, parseInt(query.limit, 10) || 25));
  const { q, device, channel, country, visitorType, outcome, visitorId, browser, os, landing, path } = query;
  const minPages = parseInt(query.minPages, 10) || 0;
  const sort = {
    recent: { start: -1 }, oldest: { start: 1 }, pages: { pageviews: -1, start: -1 }, duration: { durationMs: -1, start: -1 },
  }[query.sort] || { start: -1 };

  const post = {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : '');
  if (device) post['device.type'] = str(device);
  if (channel) post.channel = str(channel);
  if (country) post.country = str(country);
  if (browser) post['device.browser'] = str(browser);
  if (os) post['device.os'] = str(os);
  if (landing) post.landing = str(landing);
  if (path) post.paths = str(path);
  if (visitorType === 'new') post.isNew = true;
  if (visitorType === 'returning') { post.isNew = { $ne: true }; post.tracked = true; }
  if (minPages > 1) post.pageviews = { $gte: minPages };
  if (visitorId) post.visitorId = str(visitorId);

  if (EVENT_OUTCOMES[outcome]) {
    const names = EVENT_OUTCOMES[outcome];
    const withEvent = await Visit.distinct('sessionId', { kind: 'event', 'event.name': Array.isArray(names) ? { $in: names } : names, ...match });
    post._id = { $in: withEvent };
  }
  if (outcome === 'intent') post.viewedIntent = true;
  if (outcome === 'pricing') post.viewedPricing = true;
  if (outcome === 'getStarted') post.sawGetStarted = true;
  if (outcome === 'article') post.viewedArticle = true;
  if (outcome === 'bounced') post.pageviews = 1;
  if (outcome === 'engaged') post.$expr = { $or: [{ $gt: ['$pageviews', 1] }, { $gte: ['$durationMs', 10000] }] };

  if (q && String(q).trim()) {
    const re = new RegExp(escapeRe(String(q).trim().slice(0, 100)), 'i');
    post.$or = [
      { _id: re }, { visitorId: re }, { ipHash: re }, { landingPath: re }, { paths: re }, { refHost: re },
      { 'utm.source': re }, { 'utm.campaign': re }, { country: re }, { 'geo.city': re }, { 'geo.isp': re }, { 'device.model': re },
    ];
  }

  const [result] = await Visit.aggregate([
    ...sessionStages(match),
    {
      $addFields: {
        durationMs: {
          $min: [MAX_SESSION_MS, { $max: [{ $subtract: ['$end', '$start'] }, '$engagedMs', 0] }],
        },
      },
    },
    { $match: post },
    { $sort: sort },
    { $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: 'n' }] } },
  ]).allowDiskUse(true);

  const rows = result?.rows || [];
  const ids = rows.map((s) => s._id);
  const events = ids.length ? await loadEventsBySession({ sessionId: { $in: ids }, ...match }) : new Map();

  return {
    page,
    limit,
    total: result?.total?.[0]?.n || 0,
    range: { label: r.label, start: r.start, end: r.end },
    data: rows.map((s) => {
      const ev = events.get(s._id);
      return {
        sessionId: s._id,
        visitorId: s.visitorId,
        start: s.start,
        end: s.end,
        durationMs: s.durationMs,
        pageviews: s.pageviews,
        landing: s.landing,
        landingPath: s.landingPath,
        exit: s.exit,
        channel: s.channel,
        refHost: s.refHost,
        utm: s.utm,
        device: s.device,
        country: s.country,
        city: s.geo?.city || '',
        vpn: !!(s.geo?.proxy || s.geo?.hosting),
        lang: s.lang,
        tz: s.tz,
        net: s.net,
        screen: s.screen,
        viewport: s.viewport,
        ipHash: s.ipHash,
        isNew: !!s.isNew,
        tracked: !!s.tracked,
        maxScroll: s.maxScroll || 0,
        viewedPricing: !!s.viewedPricing,
        sawGetStarted: !!s.sawGetStarted,
        ctas: ev?.ctas || 0,
        gsStarts: ev?.gsStarts || 0,
        signUps: ev?.signUps || 0,
        demos: ev?.demos || 0,
        contacts: ev?.contacts || 0,
        plans: ev?.plans || 0,
        blogReads: ev?.blogReads || 0,
        outbound: ev?.outbound || 0,
        newsletter: ev?.newsletter || 0,
      };
    }),
  };
}

// GET /api/admin/visitors/sessions — filterable, paginated session list.
exports.listSessions = async (req, res) => {
  try {
    return res.json(await buildSessions(req.query));
  } catch (err) {
    console.error('[admin.visitors.sessions]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// ── One session ─────────────────────────────────────────────────────────────
async function buildSession(rawId) {
  const sessionId = String(rawId).slice(0, 64);
  const rows = await Visit.find({ sessionId }).sort({ timestamp: 1 }).lean();
  if (!rows.length) return null;

  const first = rows.find((r) => r.kind === 'pageview') || rows[0];
  const visitorId = first.visitorId || sessionId;
  const visitorMatch = first.visitorId ? { visitorId } : { sessionId };
  const sessionEvents = rows.filter((r) => r.kind === 'event');
  const bookingIds = sessionEvents.filter((e) => e.event?.name === 'demo_booked' && /^[a-f\d]{24}$/i.test(e.event?.ref || '')).map((e) => e.event.ref);

  const [history, totals, bookings] = await Promise.all([
    Visit.aggregate([
      { $match: { kind: 'pageview', ...visitorMatch } },
      { $sort: { timestamp: 1 } },
      sessionGroup,
      { $sort: { start: -1 } },
      { $limit: 50 },
    ]),
    Visit.aggregate([
      { $match: visitorMatch },
      {
        $group: {
          _id: null,
          firstSeen: { $min: '$timestamp' },
          lastSeen: { $max: '$lastSeen' },
          pageviews: { $sum: { $cond: [{ $eq: ['$kind', 'pageview'] }, 1, 0] } },
          timeMs: { $sum: { $ifNull: ['$durationMs', 0] } },
          sessions: { $addToSet: '$sessionId' },
          ctas: evCount('cta_click'),
          signUps: evCount('get_started_submit'),
          demos: evCount('demo_booked'),
          contacts: evCount('contact_submit'),
          blogReads: evCount('blog_read'),
          ipHashes: { $addToSet: '$ipHash' },
          countries: { $addToSet: '$country' },
          cities: { $addToSet: '$geo.city' },
          devices: { $addToSet: '$device.type' },
        },
      },
    ]),
    bookingIds.length ? DemoBooking.find({ _id: { $in: bookingIds } }).select('name email company phone start status createdAt').lean() : [],
  ]);

  const pageviews = rows.filter((r) => r.kind === 'pageview');
  const lastSeen = rows.reduce((m, r) => (r.lastSeen > m ? r.lastSeen : m), rows[0].lastSeen);
  const t = totals[0] || {};
  const evCountOf = (n) => sessionEvents.filter((e) => (Array.isArray(n) ? n.includes(e.event?.name) : e.event?.name === n)).length;

  return {
    session: {
      sessionId,
      visitorId,
      legacy: first.source === 'legacy',
      start: rows[0].timestamp,
      end: lastSeen,
      durationMs: Math.min(MAX_SESSION_MS, Math.max(0, new Date(lastSeen) - new Date(rows[0].timestamp), pageviews.reduce((s, p) => s + (p.durationMs || 0), 0))),
      pageviews: pageviews.length,
      live: new Date(lastSeen) >= new Date(Date.now() - LIVE_WINDOW_MS),
      landing: first.pathname || String(first.path || '').split('?')[0],
      channel: first.channel || legacyChannel(first.referrer),
      referrer: first.referrer,
      refHost: first.refHost ?? hostOf(first.referrer || ''),
      utm: first.utm,
      device: first.device,
      screen: first.screen,
      viewport: first.viewport,
      dpr: first.dpr,
      net: first.net,
      lang: first.lang,
      tz: first.tz,
      country: first.country,
      geo: first.geo || null,
      ipHash: first.ipHash,
      userAgent: first.userAgent,
      loadMs: pageviews.find((p) => p.loadMs)?.loadMs || null,
      ttfbMs: pageviews.find((p) => p.ttfbMs)?.ttfbMs || null,
      isNew: !!first.isNewVisitor,
      counts: {
        ctas: evCountOf('cta_click'), gsStarts: evCountOf('get_started_start'), signUps: evCountOf('get_started_submit'),
        demos: evCountOf('demo_booked'), contacts: evCountOf('contact_submit'), plans: evCountOf('pricing_plan_click'),
        blogReads: evCountOf('blog_read'), outbound: evCountOf(OUTBOUND_EVENTS),
      },
    },
    bookings: bookings.map((b) => ({ _id: b._id, name: b.name, email: b.email, company: b.company, phone: b.phone, start: b.start, status: b.status, createdAt: b.createdAt })),
    timeline: rows.map((r, i) => ({
      _id: r._id,
      kind: r.kind,
      timestamp: r.timestamp,
      lastSeen: r.lastSeen,
      path: r.path,
      title: cleanTitle(r.title),
      durationMs: r.durationMs || 0,
      scrollPct: r.scrollPct || 0,
      loadMs: r.loadMs || null,
      seq: r.kind === 'pageview' ? (r.source === 'legacy' ? rows.slice(0, i + 1).filter((x) => x.kind === 'pageview').length : r.seq) : undefined,
      event: r.event,
    })),
    visitor: {
      visitorId,
      firstSeen: t.firstSeen,
      lastSeen: t.lastSeen,
      sessions: t.sessions?.length || 0,
      pageviews: t.pageviews || 0,
      timeMs: t.timeMs || 0,
      ctas: t.ctas || 0,
      signUps: t.signUps || 0,
      demos: t.demos || 0,
      contacts: t.contacts || 0,
      blogReads: t.blogReads || 0,
      networks: (t.ipHashes || []).filter(Boolean).length,
      countries: (t.countries || []).filter(Boolean),
      cities: (t.cities || []).filter(Boolean),
      devices: (t.devices || []).filter(Boolean),
      history: history.map((h) => ({
        sessionId: h._id,
        start: h.start,
        durationMs: sessionDuration(h),
        pageviews: h.pageviews,
        landing: h.landing,
        exit: h.exit,
        channel: h.channel,
        device: h.device,
      })),
    },
  };
}

// GET /api/admin/visitors/sessions/:sessionId — full journey + visitor history.
exports.getSession = async (req, res) => {
  try {
    const data = await buildSession(req.params.sessionId);
    if (!data) return res.status(404).json({ success: false, message: 'Session not found' });
    return res.json(data);
  } catch (err) {
    console.error('[admin.visitors.session]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.buildOverview = buildOverview;
exports.buildLive = buildLive;
exports.buildSessions = buildSessions;
exports.buildSession = buildSession;
exports.parseRange = parseRange;
