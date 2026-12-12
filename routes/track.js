// Public landing-site visitor beacon (landing/src/lib/visitorBeacon.js).
// Mounted at /api/hit — a deliberately plain path so common ad/tracker
// blocklists (".../track/pageview", ".../analytics/...") don't drop it.
//
//   POST /api/hit/view   pageview
//   POST /api/hit/ping   heartbeat: time on page, scroll depth, settled title
//   POST /api/hit/event  visitor action (CTA click, demo booked, …)
//
// Never rejects: every failure answers 204 so tracking can't break a page.
// Bodies usually arrive as text/plain JSON from navigator.sendBeacon (which
// can't send a CORS preflight), so they're parsed here.
const express = require('express');
const Visit = require('../models/Visit');
const {
  isBot, parseUserAgent, hostOf, classifyChannel, countryFrom, hashIp, clientIp, resolveGeo,
} = require('../utils/visitorUtils');

const router = express.Router();
router.use(require('../middleware/rateLimits').beacon);
router.use(express.json({ limit: '8kb', type: ['application/json', 'text/plain'] }));

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : '');
const id = (v) => (typeof v === 'string' && /^[\w-]{4,64}$/.test(v) ? v : '');
const num = (v, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n) : undefined;
};
const dims = (w, h) => {
  const W = num(w, 20000), H = num(h, 20000);
  return W && H ? { w: W, h: H } : undefined;
};

// ── POST /api/hit/view ───────────────────────────────────────────────────
router.post('/view', async (req, res) => {
  res.status(204).end();
  try {
    const b = req.body || {};
    const ua = req.headers['user-agent'] || '';
    const sessionId = id(b.sessionId);
    const path = str(b.path, 500);
    const screen = dims(b.screenW, b.screenH);
    if (!sessionId || !path.startsWith('/') || isBot(ua, screen)) return;

    const utmIn = b.utm && typeof b.utm === 'object' ? b.utm : {};
    const utm = {
      source: str(utmIn.source, 100).toLowerCase(),
      medium: str(utmIn.medium, 100).toLowerCase(),
      campaign: str(utmIn.campaign, 150),
      term: str(utmIn.term, 150),
      content: str(utmIn.content, 150),
    };
    const referrer = str(b.referrer, 500);
    const refHost = /^https?:\/\//i.test(referrer) ? hostOf(referrer) : '';
    const tz = str(b.tz, 64);
    const lang = str(b.lang, 20);
    const now = new Date();
    const dpr = Number(b.dpr);
    const seq = Math.max(1, Math.min(10000, Number(b.seq) || 1));
    const ip = clientIp(req);

    await Visit.create({
      timestamp: now,
      lastSeen: now,
      kind: 'pageview',
      visitorId: id(b.visitorId) || sessionId,
      sessionId,
      pageviewId: id(b.pageviewId) || undefined,
      seq,
      isNewVisitor: b.isNewVisitor === true,
      path,
      pathname: path.split(/[?#]/)[0] || '/',
      title: str(b.title, 200),
      referrer,
      refHost,
      channel: classifyChannel({ refHost, utm, referrer }),
      utm,
      device: parseUserAgent(ua),
      screen,
      viewport: dims(b.viewportW, b.viewportH),
      dpr: Number.isFinite(dpr) && dpr > 0 && dpr < 10 ? Math.round(dpr * 100) / 100 : undefined,
      lang,
      tz,
      net: str(b.net, 10),
      country: countryFrom({ cfCountry: req.headers['cf-ipcountry'], tz, lang }),
      ipHash: hashIp(ip),
      userAgent: ua.slice(0, 400),
      loadMs: num(b.loadMs, 120000),
      ttfbMs: num(b.ttfbMs, 120000),
    });

    // First page of a session: look the IP up once (ip-api, 45/min) and
    // stamp city/ISP on the session. A VPN or datacenter IP reports the
    // server's country, so the timezone-based country is kept for those.
    if (seq === 1) {
      resolveGeo(ip).then((g) => {
        if (!g) return null;
        const set = { geo: { city: g.city, region: g.region, isp: g.isp, proxy: g.proxy, hosting: g.hosting } };
        if (g.countryCode && !g.proxy && !g.hosting) set.country = g.countryCode;
        return Visit.updateMany({ sessionId }, { $set: set });
      }).catch(() => {});
    }
  } catch (err) {
    console.error('[track.view]', err.message);
  }
});

// ── POST /api/hit/ping ───────────────────────────────────────────────────
router.post('/ping', async (req, res) => {
  res.status(204).end();
  try {
    const b = req.body || {};
    const pageviewId = id(b.pageviewId);
    if (!pageviewId) return;
    const set = { lastSeen: new Date() };
    const dwell = Number(b.dwellMs);
    if (Number.isFinite(dwell) && dwell >= 0 && dwell < 6 * 60 * 60 * 1000) set.durationMs = Math.round(dwell);
    const title = str(b.title, 200);
    if (title) set.title = title;
    const update = { $set: set };
    const scroll = Number(b.scrollPct);
    if (Number.isFinite(scroll)) update.$max = { scrollPct: Math.max(0, Math.min(100, Math.round(scroll))) };
    await Visit.updateOne({ pageviewId, kind: 'pageview' }, update);
  } catch (err) {
    console.error('[track.ping]', err.message);
  }
});

const EVENTS = new Set([
  'cta_click', 'get_started_start', 'get_started_submit', 'demo_booked', 'contact_submit', 'pricing_plan_click',
  'blog_read', 'app_store_click', 'whatsapp_click', 'email_click', 'phone_click', 'outbound_click',
  'newsletter_subscribe', 'search',
]);

// ── POST /api/hit/event ──────────────────────────────────────────────────
router.post('/event', async (req, res) => {
  res.status(204).end();
  try {
    const b = req.body || {};
    const ua = req.headers['user-agent'] || '';
    const sessionId = id(b.sessionId);
    if (!sessionId || !EVENTS.has(b.name) || isBot(ua)) return;

    const now = new Date();
    const path = str(b.path, 500);
    const value = Number(b.value);
    const label = b.name === 'search' ? str(b.label, 120).trim().toLowerCase() : str(b.label, 200).trim();
    if (b.name === 'search' && !label) return;
    const tz = str(b.tz, 64);

    await Visit.create({
      timestamp: now,
      lastSeen: now,
      kind: 'event',
      visitorId: id(b.visitorId) || sessionId,
      sessionId,
      path,
      pathname: path.split(/[?#]/)[0] || '',
      event: {
        name: b.name,
        label,
        target: str(b.target, 300),
        value: Number.isFinite(value) && value >= 0 && value < 1e9 ? Math.round(value * 100) / 100 : undefined,
        ref: str(b.ref, 64),
      },
      device: parseUserAgent(ua),
      country: countryFrom({ cfCountry: req.headers['cf-ipcountry'], tz }),
      ipHash: hashIp(clientIp(req)),
    });
  } catch (err) {
    console.error('[track.event]', err.message);
  }
});

module.exports = router;
