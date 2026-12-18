// Daily social posts for AreaConnector's Facebook Page and/or Instagram,
// ported from Greener Books. Either platform works on its own.
//
// 5 to 8 posts a day (default 7; admin → Social posts, or
// SOCIAL_POSTS_PER_DAY), Lagos time, mixing pictures, Reels and the blog:
//   07:30  feature   a feature on a real app screen (picture)
//   10:00  tip       a practical security / management tip (Reel)
//   12:30  fun       question, this-or-that, relatable moment or finish-the-sentence (picture)
//   14:30  steps     "how it works": a journey Reel recorded on the real apps
//                    (journeys.js, demo site), or the studio's steps Reel if
//                    the demo site isn't set up
//   17:00  sector    one solution, pricing on Thursdays (picture)
//   19:00  reel      another feature, as a studio Reel
// Every Reel has sound: voiceover, original music and app sounds (audio.js).
//   20:30  article   a blog article not shared in the last 30 days (picture)
//   21:30  extra     a second fun post or tip (picture, only at 8 a day)
// With fewer than 8 a day the lowest-priority slots are left out (see PLAN);
// the priorities keep at least two Reels and the blog in every day.
// Pictures rotate theme and layout by day so they don't all look alike.
// Never more than 8 posts go out in a Lagos day, manual ones included.
//
// Pictures and Reels are drawn by the landing ad studio from a spec
// (studio.js) — the real landing mockups, never a separate design. The admin
// can override any part of a post's design (colours, theme, layout, phone
// screen, headline, points, image or Reel) and it's redrawn.
//
// Each slot is prepared ahead as a draft so a super admin can review it; at
// slot time the draft goes out as left. A slot nobody prepared is drawn and
// posted on the spot.
//
// Env vars:
//   SOCIAL_DAILY_POSTS_ENABLED  "true" to post on the schedule. Default: off.
//   SOCIAL_POSTS_PER_DAY        2–4. Default 3. The admin's choice (AppConfig) wins.
//
// Instagram safety (Meta restricted the account twice, Dec 2026, after 7–8
// posts a day, a night-time burst of 10 posts minutes apart, and 7 publish
// attempts against a blocked account). Every post, scheduled, Michael's
// "Post now" or Ada's, goes through postingGuard():
//   - at most maxPerDay (default 4) posts a Lagos day,
//   - at least minGapHours (default 2) between two posts,
//   - nothing in the quiet hours (default 22:30–07:00 Lagos),
//   (these live in AppConfig 'social.rules'; Ada can ask to change them,
//   only Michael's yes in admin → AI team does: setRules)
//   - an account-level Instagram error (permissions, restricted, spam, rate
//     limit) pauses ALL posting: 24h, then 48h, 96h… (max 7 days) on each new
//     strike. No retries while paused; the admin can resume it.

const mongoose = require('mongoose');
const SocialPost = require('../../models/SocialPost');
const Article = require('../../models/Article');
const Plan = require('../../models/Plan');
const C = require('./content');
const D = require('./designs');
const { renderStill, renderVideo, rendererStatus, transcodeForReels } = require('./studio');
const { writeFun, writeTip } = require('./ai');
const media = require('./media');
const fb = require('./facebook');
const ig = require('./instagram');

const TZ = 'Africa/Lagos';
const API_URL = (process.env.PUBLIC_API_URL || 'https://areaconnectapi-production.up.railway.app').replace(/\/+$/, '');
// Every slot a day can have; `pri` decides which stay when there are fewer
// than 8 a day (1 = always).
// `kind` is what goes out: picture, Reel or blog (shown in admin).
// Slots are at least MIN_GAP_HOURS apart in every combination the admin can pick.
const PLAN = [
  { key: 'feature', time: '07:30', pri: 1, kind: 'picture' },
  { key: 'steps',   time: '12:30', pri: 3, kind: 'reel' },
  { key: 'reel',    time: '18:30', pri: 2, kind: 'reel' },
  { key: 'article', time: '21:00', pri: 4, kind: 'blog' },
];
const MIN_PER_DAY = 2;
const MAX_PER_DAY = 4;
const MIN_GAP_HOURS = 2;
const QUIET = { from: '22:30', to: '07:00' }; // Lagos
const clampPerDay = (n) => Math.min(MAX_PER_DAY, Math.max(MIN_PER_DAY, Math.round(Number(n)) || 3));
let postsPerDay = clampPerDay(process.env.SOCIAL_POSTS_PER_DAY || 3);
const SETTINGS_KEY = 'social.postsPerDay';
const FORMATS = ['feature', 'steps', 'journey', 'sector', 'pricing', 'tip', 'fun', 'article'];
const PLATFORMS = ['facebook', 'instagram'];
const THEMES = [{ key: 'light', label: 'Light' }, { key: 'dark', label: 'Dark' }, { key: 'bold', label: 'Bold colour' }];
const LAYOUTS = [{ key: 'split', label: 'Text left, phone right' }, { key: 'center', label: 'Centred, phone below' }];
const SIZES = [{ key: 'feed', label: 'Feed 4:5' }, { key: 'square', label: 'Square 1:1' }];
const PICTURE_LOOKS = [
  { theme: 'light', layout: 'split' }, { theme: 'dark', layout: 'split' }, { theme: 'bold', layout: 'center' },
  { theme: 'dark', layout: 'center' }, { theme: 'light', layout: 'center' }, { theme: 'bold', layout: 'split' },
];
// Design fields the admin may override.
const DESIGN_FIELDS = ['accent', 'bg', 'theme', 'layout', 'size', 'tag', 'eyebrow', 'head', 'sub', 'points', 'phone', 'cta', 'greeting', 'festive'];

const isEnabled = () => process.env.SOCIAL_DAILY_POSTS_ENABLED === 'true';
const anyPlatform = () => fb.isFacebookConfigured() || ig.isInstagramEnabled();

const activePlan = () => PLAN.filter((p) => p.pri <= postsPerDay);
const dailySlots = () => activePlan().map((p) => p.time);
const getPostsPerDay = () => postsPerDay;

// The admin's choice, kept in AppConfig so every instance agrees.
async function loadSettings() {
  const AppConfig = require('../../models/AppConfig');
  await require('./journeys').demoStatus().catch(() => {}); // journey slot: is the demo site ready?
  const saved = (await AppConfig.findOne({ key: SETTINGS_KEY }).lean())?.value;
  if (saved) postsPerDay = clampPerDay(saved);
  return postsPerDay;
}
async function setPostsPerDay(n) {
  const AppConfig = require('../../models/AppConfig');
  postsPerDay = clampPerDay(n);
  await AppConfig.updateOne({ key: SETTINGS_KEY }, { $set: { value: postsPerDay } }, { upsert: true });
  return postsPerDay;
}

// ── Dates (Lagos is UTC+1 all year) ─────────────────────────────────
function lagosDate(now) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(now).reduce((o, p) => ({ ...o, [p.type]: p.value }), {});
}
const lagosInstant = ({ year, month, day }, time) => {
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(+year, +month - 1, +day, hh - 1, mm));
};
const lagosTime = (now) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
const dayIndex = (now) => { const { year, month, day } = lagosDate(now); return Math.floor(Date.UTC(+year, +month - 1, +day) / 864e5); };
const ymdKey = ({ year, month, day }) => `${year}-${month}-${day}`;

// ── Plan: which format and topic each slot gets ─────────────────────
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function planSlot(slotIdx, now = new Date()) {
  const d = dayIndex(now);
  const wd = WEEK.indexOf(lagosDate(now).weekday);
  const F = C.FEATURES;
  const feature = (i) => F[(d * 3 + i) % F.length].key; // three different features a day
  const slot = activePlan()[slotIdx] || PLAN[slotIdx % PLAN.length];
  switch (slot.key) {
    case 'feature': return { format: 'feature', topic: feature(0), postAs: 'image' };
    case 'reel':    return { format: 'feature', topic: feature(1), postAs: 'video' };
    case 'steps': {
      // The daily ~2-minute journey Reel on the real apps (a day at the
      // estate); the studio's steps Reel when the demo site isn't set up.
      const j = C.journeyByKey('day');
      const demo = require('./journeys').cachedDemoStatus();
      if (demo.ready) return { format: 'journey', topic: j.key, postAs: 'video' };
      return { format: 'steps', topic: j.steps, postAs: 'video', note: `Journey Reel skipped: ${demo.reason || 'demo site not ready'}` };
    }
    case 'sector':
      if (wd === 4) return { format: 'pricing', topic: 'plans', postAs: 'image' };
      // The plan is Lagos estates first: the estate solution every other
      // day, an estate feature on the days between (no other sectors).
      if (d % 2 === 0) return { format: 'sector', topic: 'estate', postAs: 'image' };
      return { format: 'feature', topic: F[(d * 3 + 3) % F.length].key, postAs: 'image' };
    case 'tip':     return { format: 'tip', topic: C.TIP_CATEGORIES[d % C.TIP_CATEGORIES.length].toLowerCase(), postAs: 'video' };
    case 'fun':     return { format: 'fun', topic: C.FUN_ORDER[d % C.FUN_ORDER.length], postAs: 'image' };
    case 'article': return { format: 'article', topic: 'latest', postAs: 'image', fallback: feature(2) };
    default:        // extra: the other of fun / tip, a different kind from earlier
      return d % 2
        ? { format: 'fun', topic: C.FUN_ORDER[(d + 2) % C.FUN_ORDER.length], postAs: 'image' }
        : { format: 'tip', topic: C.TIP_CATEGORIES[(d + 2) % C.TIP_CATEGORIES.length].toLowerCase(), postAs: 'image' };
  }
}

// ── Season ──────────────────────────────────────────────────────────
function seasonal(now, slotTime) {
  const { month, day } = lagosDate(now);
  if (month === '10' && day === '01') return { greeting: 'Happy Independence Day', captionGreeting: 'Happy Independence Day, Nigeria! 🇳🇬💚', accent: '#16a34a' };
  if (month === '01' && day === '01') return { greeting: 'Happy New Year', captionGreeting: 'Happy New Year from all of us at AreaConnector 🎉', festive: true };
  // Christmas Day gets a greeting (first post only); the rest of December
  // just looks festive. A greeting on every post read as a template.
  if (month === '12' && day === '25' && (!slotTime || slotTime < '12:00')) return { greeting: 'Merry Christmas', captionGreeting: 'Merry Christmas from all of us at AreaConnector 🎄', festive: true, accent: '#dc2626' };
  if (month === '12') return { festive: true };
  return null;
}

// ── Captions ────────────────────────────────────────────────────────
const greet = (s) => (s?.captionGreeting ? `${s.captionGreeting}\n\n` : '');
const tagLine = (extra = '') => `${C.BASE_TAGS} ${extra}`.trim();
const naira = (n) => `₦${Number(n).toLocaleString('en-NG')}`;

function itemCaption(item, s, cta) {
  return `${greet(s)}${item.caption}\n\n👉 ${cta}: ${C.SITE}${item.path || ''}\n\n${tagLine(item.tags)}`;
}

async function pricingData() {
  const rows = await Plan.find({ isActive: true, 'price.monthly': { $gt: 0 } }).sort({ 'price.monthly': 1 }).lean();
  const plans = rows.length ? rows.map((p) => ({
    // Names are stored in any case ("GROWTH"); badges are internal promo
    // labels, so they stay off public posts.
    name: p.name.charAt(0).toUpperCase() + p.name.slice(1).toLowerCase(),
    monthly: p.price.monthly,
    members: p.features?.maxResidents > 0 ? `Up to ${p.features.maxResidents} members` : 'Unlimited members',
    annualSave: p.price.annual > 0 ? Math.round((1 - p.price.annual / (p.price.monthly * 12)) * 100) : 0,
  })) : [
    { name: 'Starter', monthly: 20000, members: 'Up to 50 members', annualSave: 20 },
    { name: 'Growth', monthly: 47000, members: 'Up to 200 members', annualSave: 20 },
    { name: 'Premium', monthly: 80000, members: 'Up to 500 members', annualSave: 20 },
  ];
  const saves = plans.map((p) => p.annualSave).filter((n) => n > 0);
  return { plans: plans.slice(0, 3).map(({ annualSave, ...p }) => p), annualSave: saves.length ? Math.min(...saves) : 0, all: plans };
}

function pricingCaption(p, s) {
  return `${greet(s)}How much does AreaConnector cost? Simple monthly pricing, in naira 💚

${p.all.map((pl) => `▪️ ${pl.name}: ${naira(pl.monthly)}/month (${pl.members.toLowerCase()})`).join('\n')}
▪️ Enterprise and multi-site: custom pricing
${p.annualSave ? `\n💡 Pay annually and save ${p.annualSave}%.\n` : ''}
Every plan gets the manager dashboard, the AreaMates app for your members and the Guard app for your gate. Try it free for 14 days.

👉 See every plan: ${C.SITE}/pricing

${tagLine('#Pricing #EstateManagement #PropTech')}`;
}

async function recentHeadlines(format) {
  const rows = await SocialPost.find({ format, 'idea.headline': { $exists: true } }, { 'idea.headline': 1 }).sort({ createdAt: -1 }).limit(30).lean();
  return rows.map((r) => r.idea.headline);
}

// Newest published article not shared in the last 30 days, so there's a
// blog post every day (the blog has well over 30 articles).
async function pickArticle() {
  const shared = await SocialPost.distinct('article', { status: { $nin: ['failed', 'rejected'] }, article: { $ne: null }, createdAt: { $gte: new Date(Date.now() - 30 * 864e5) } });
  return Article.findOne({ status: 'published', publishedAt: { $lte: new Date() }, _id: { $nin: shared } })
    .sort({ publishedAt: -1 }).lean();
}

function articleCaption(a, s) {
  return `${greet(s)}📖 New on the AreaConnector blog: ${a.title}

${a.excerpt}

A ${a.readMinutes || 6}-minute read, free to share with your committee, staff or residents.

👉 Read it here: ${C.SITE}/blog/${a.slug}

${tagLine(`#${(a.category || 'Guide').replace(/\W/g, '')} #EstateManagement`)}`;
}

// Split a headline into the studio's two lines (second line in the accent).
function twoLines(text) {
  const t = String(text || '').trim();
  const stop = t.search(/[.?!:](\s|$)/);
  if (stop > 0 && stop < t.length - 2) return [t.slice(0, stop + 1), t.slice(stop + 1).trim()];
  const words = t.split(/\s+/);
  if (words.length < 4) return [t, ''];
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
}

// Only known design fields, trimmed; phone as [kind, id].
function clean(design = {}) {
  const out = {};
  for (const k of DESIGN_FIELDS) {
    const v = design[k];
    if (v === undefined || v === null || v === '') continue;
    if (k === 'accent' || k === 'bg') { if (/^#[0-9a-f]{6}$/i.test(v)) out[k] = v.toLowerCase(); continue; }
    if (k === 'theme') { if (THEMES.some((t) => t.key === v)) out[k] = v; continue; }
    if (k === 'layout') { if (LAYOUTS.some((t) => t.key === v)) out[k] = v; continue; }
    if (k === 'size') { if (SIZES.some((t) => t.key === v)) out[k] = v; continue; }
    if (k === 'phone') {
      const val = Array.isArray(v) ? v.join(':') : String(v);
      if (D.PHONES.some((p) => p.value === val)) out.phone = val.split(':');
      continue;
    }
    if (k === 'head') { if (Array.isArray(v)) out.head = v.slice(0, 2).map((x) => String(x || '').slice(0, 60)); continue; }
    if (k === 'points') { if (Array.isArray(v)) out.points = v.map((x) => String(x || '').trim().slice(0, 48)).filter(Boolean).slice(0, 4); continue; }
    if (k === 'festive') { out.festive = Boolean(v); continue; }
    out[k] = String(v).slice(0, k === 'sub' ? 160 : 60);
  }
  return out;
}

// ── The post: spec + caption ────────────────────────────────────────
// Returns { format, topic, spec, caption, idea?, article? }. `design` is the
// admin's overrides, applied last. Pass `idea` / `articleId` to keep words.
async function composePost({ format, topic, now = new Date(), slotTime, idea, articleId, design = {}, fallback }) {
  if (!FORMATS.includes(format)) throw new Error(`Unknown format ${format}`);
  const s = seasonal(now, slotTime);
  const season = s ? { greeting: s.greeting, festive: Boolean(s.festive), ...(s.accent ? { accent: s.accent } : {}) } : {};
  const finish = (r) => ({ ...r, spec: { size: 'feed', theme: 'light', layout: 'split', ...r.spec, ...clean(design) } });
  // Phone pictures change theme and layout by day and slot; a design's own
  // layout and the admin's choices still win.
  const salt = String(slotTime || '').split('').reduce((n, ch) => n + ch.charCodeAt(0), 0);
  const look = PICTURE_LOOKS[(dayIndex(now) + salt) % PICTURE_LOOKS.length];

  if (format === 'feature' || format === 'steps' || format === 'sector') {
    const list = format === 'feature' ? C.FEATURES : format === 'steps' ? C.STEPS : C.SECTORS;
    const looks = format === 'feature' ? D.FEATURE : format === 'steps' ? D.STEPS : D.SECTOR;
    const item = list.find((x) => x.key === topic) || list[dayIndex(now) % list.length];
    const cta = format === 'sector' ? `See AreaConnector for ${item.label.toLowerCase()} and book a free demo` : 'Start your 14-day free trial';
    return finish({
      format, topic: item.key, caption: itemCaption(item, s, cta),
      spec: {
        kind: 'phone', ...look, numbered: format === 'steps', eyebrow: format === 'sector' ? item.eyebrow : undefined,
        cta: format === 'sector' ? 'Book a free demo' : 'Start your free trial', ...(looks[item.key] || {}), ...season,
      },
    });
  }

  if (format === 'journey') {
    // Recorded on the real apps (journeys.js); no studio design. spec only
    // names the journey.
    const item = C.journeyByKey(topic) || C.JOURNEYS[dayIndex(now) % C.JOURNEYS.length];
    return {
      format, topic: item.key, caption: itemCaption(item, s, 'Start your 14-day free trial'),
      spec: { kind: 'journey', journey: item.key },
    };
  }

  if (format === 'pricing') {
    const p = await pricingData();
    return finish({
      format, topic: 'plans', caption: pricingCaption(p, s),
      spec: { kind: 'pricing', theme: 'dark', accent: '#10b981', tag: 'Pricing', head: ['One app for your whole site.', `From ${naira(p.plans[0]?.monthly || 0)} a month.`], pricing: { plans: p.plans, annualSave: p.annualSave }, ...season },
    });
  }

  if (format === 'article') {
    const a = articleId ? await Article.findById(articleId).lean() : await pickArticle();
    if (!a) {
      // Nothing new on the blog: another feature instead.
      return composePost({ format: 'feature', topic: fallback || C.FEATURES[(dayIndex(now) * 3 + 2) % C.FEATURES.length].key, now, slotTime, design });
    }
    const cover = a.cover?.url ? (/^https?:/.test(a.cover.url) ? a.cover.url : `${API_URL}${a.cover.url}`) : '';
    return finish({
      format: 'article', topic: a.slug, article: a._id, caption: articleCaption(a, s),
      spec: { kind: 'article', theme: 'dark', accent: '#10b981', tag: 'New on the blog', cta: 'Read the full guide', url: 'area-connector.com/blog', article: { title: a.title, excerpt: a.excerpt, cover, category: a.category, minutes: a.readMinutes }, ...season },
    });
  }

  // tip / fun: words from Gemini or the built-in bank
  let words = idea?.headline ? idea : null;
  if (!words) {
    const recent = await recentHeadlines(format);
    words = format === 'tip' ? await writeTip({ category: topic, recent }) : await writeFun({ kind: topic, recent, date: now });
  }
  if (format === 'tip') {
    const cat = words.category.toLowerCase();
    return finish({
      format, topic: cat, idea: words,
      caption: `${greet(s)}${words.body}\n\n🔐 AreaConnector: visitor passes, gate security and payments for estates, campuses, schools, hotels, workplaces and hospitals 👉 ${C.SITE}\n\n${tagLine('#SecurityTips #EstateManagement #SafetyFirst')}`,
      spec: { kind: 'tip', theme: 'bold', accent: D.TIP_ACCENT[cat] || '#0ea5e9', tag: `${words.category} tip`, eyebrow: 'Tip of the day', head: twoLines(words.headline), points: words.points, phone: D.phoneFor(`${words.headline} ${(words.points || []).join(' ')}`, D.TIP_PHONE[cat] || ['guard', 'guard']), ...season },
    });
  }
  return finish({
    format, topic: words.kind, idea: words,
    caption: `${greet(s)}${words.body}\n\n🏘️ AreaConnector: every gate, guest and payment in one place 👉 ${C.SITE}\n\n${tagLine('#EstateLife #Community #Naija')}`,
    spec: {
      kind: 'fun', theme: 'light', accent: D.FUN_ACCENT[words.kind] || '#ec4899', tag: 'Your turn', cta: 'Comment below',
      fun: { funKind: words.kind, label: C.FUN_KINDS[words.kind]?.label, question: words.headline, options: words.options || [], nudge: words.sub || 'Tell us in the comments' },
      phone: D.phoneFor(`${words.headline} ${words.body || ''}`), // peeks up under the question: the fix
      ...season,
    },
  });
}

// ── Drawing ─────────────────────────────────────────────────────────
// Draw the row's picture (and Reel when it's posted as a video). Runs in the
// background after a draft is made or changed; renderStatus tracks it.
async function renderRow(row) {
  // Each render gets an id. Only the newest render of a post may write its
  // result, and files are only deleted once nothing points at them — two
  // overlapping renders (switch to Reel, then save a design) used to delete
  // the video the post still pointed at.
  const renderId = new mongoose.Types.ObjectId().toString();
  const fresh = await SocialPost.findByIdAndUpdate(row._id, { $set: { renderStatus: 'rendering', renderId }, $unset: { renderError: 1 } }, { new: true });
  if (!fresh) return null;
  if (fresh.format === 'upload') return finishUpload(fresh, renderId);
  if (fresh.format === 'journey') return renderJourneyRow(fresh, renderId);
  let made = null;
  try {
    const image = await renderStill(fresh.spec);
    const set = { image, renderStatus: 'done', renderedAt: new Date() };
    if (fresh.postAs === 'video') {
      const { video, poster, seconds } = await renderVideo({ ...fresh.spec, size: 'story' }, { seconds: 12 });
      made = {
        videoId: await media.saveFile(video, `reel-${fresh._id}.mp4`, 'video/mp4'),
        posterId: await media.saveFile(poster, `reel-${fresh._id}.jpg`, 'image/jpeg'),
      };
      set.media = { ...made, seconds, size: video.length };
    }
    const done = await SocialPost.findOneAndUpdate({ _id: fresh._id, renderId }, { $set: set }, { new: true });
    if (!done) { // a newer render took over; drop ours
      if (made) { await media.deleteFile(made.videoId); await media.deleteFile(made.posterId); }
      return SocialPost.findById(fresh._id).select('+image');
    }
    if (fresh.media?.videoId && String(fresh.media.videoId) !== String(done.media?.videoId)) {
      await media.deleteFile(fresh.media.videoId);
      await media.deleteFile(fresh.media.posterId);
    }
    done.image = image;
    return done;
  } catch (err) {
    console.error(`[social] render ${fresh._id} failed: ${err.message}`);
    if (made) { await media.deleteFile(made.videoId); await media.deleteFile(made.posterId); }
    return SocialPost.findOneAndUpdate({ _id: fresh._id, renderId }, { $set: { renderStatus: 'failed', renderError: err.message } }, { new: true })
      .then((r) => r || SocialPost.findById(fresh._id));
  }
}

// Journey Reels: recorded on the real apps (journeys.js). If the demo site
// isn't set up, the post becomes the studio's steps Reel for the same
// journey and `note` says why (shown in admin).
async function renderJourneyRow(row, renderId) {
  const J = require('./journeys');
  let made = null;
  try {
    const status = await J.demoStatus();
    if (!status.ready) {
      const item = C.journeyByKey(row.topic) || C.JOURNEYS[0];
      console.warn(`[social] journey ${row.topic} → studio steps Reel: ${status.reason}`);
      const r = await composePost({ format: 'steps', topic: item.steps, now: row.scheduledFor || new Date(), slotTime: row.slotTime });
      const moved = await SocialPost.findOneAndUpdate({ _id: row._id, renderId }, {
        $set: { ...fieldsFrom(r), postAs: 'video', note: `Journey Reel skipped: ${status.reason}`, captionEdited: false },
      }, { new: true });
      return moved ? renderRow(moved) : SocialPost.findById(row._id);
    }
    const { video, poster, seconds, sound } = await J.renderJourney(row.topic);
    made = {
      videoId: await media.saveFile(video, `journey-${row._id}.mp4`, 'video/mp4'),
      posterId: await media.saveFile(poster, `journey-${row._id}.jpg`, 'image/jpeg'),
    };
    const done = await SocialPost.findOneAndUpdate({ _id: row._id, renderId }, {
      $set: { image: poster, postAs: 'video', media: { ...made, seconds, size: video.length }, renderStatus: 'done', renderedAt: new Date(), note: sound?.voiced ? '' : 'No voiceover this time (TTS unavailable): music and app sounds only' },
    }, { new: true });
    if (!done) { await media.deleteFile(made.videoId); await media.deleteFile(made.posterId); return SocialPost.findById(row._id); }
    if (row.media?.videoId && String(row.media.videoId) !== String(made.videoId)) {
      await media.deleteFile(row.media.videoId); await media.deleteFile(row.media.posterId);
    }
    return done;
  } catch (err) {
    console.error(`[social] journey ${row._id} failed: ${err.message}`);
    if (made) { await media.deleteFile(made.videoId); await media.deleteFile(made.posterId); }
    return SocialPost.findOneAndUpdate({ _id: row._id, renderId }, { $set: { renderStatus: 'failed', renderError: err.message } }, { new: true })
      .then((r) => r || SocialPost.findById(row._id));
  }
}

// Admin uploads: a picture is ready as is; a video is re-encoded to
// Instagram's Reel spec (H.264 + AAC, 30 fps, ≤1080×1920) so it's accepted.
async function finishUpload(row, renderId) {
  try {
    const set = { renderStatus: 'done', renderedAt: new Date() };
    if (row.postAs === 'video') {
      const raw = await media.readFile(row.uploaded.rawId);
      const { video, poster, seconds } = await transcodeForReels(raw);
      const videoId = await media.saveFile(video, `upload-${row._id}.mp4`, 'video/mp4');
      const posterId = await media.saveFile(poster, `upload-${row._id}.jpg`, 'image/jpeg');
      set.media = { videoId, posterId, seconds, size: video.length };
      set.image = poster; // list thumbnail
    }
    const done = await SocialPost.findOneAndUpdate({ _id: row._id, renderId }, { $set: set }, { new: true });
    if (done && row.media?.videoId && String(row.media.videoId) !== String(set.media?.videoId)) {
      await media.deleteFile(row.media.videoId); await media.deleteFile(row.media.posterId);
    }
    return done || SocialPost.findById(row._id);
  } catch (err) {
    console.error(`[social] upload ${row._id} failed: ${err.message}`);
    return SocialPost.findOneAndUpdate({ _id: row._id, renderId }, { $set: { renderStatus: 'failed', renderError: err.message } }, { new: true });
  }
}

// Fire-and-forget render (the studio queue runs one at a time).
const renderLater = (row) => { renderRow(row).catch((err) => console.error('[social] render', err.message)); };

const fieldsFrom = (r) => ({
  format: r.format, topic: r.topic, caption: r.caption, spec: r.spec, idea: r.idea || null, article: r.article || null,
  renderStatus: 'pending', renderError: undefined, note: undefined,
});

// ── Upcoming slots / drafts ─────────────────────────────────────────
function upcomingSlots({ days = 3, now = new Date() } = {}) {
  const out = [];
  const slots = dailySlots();
  for (let d = 0; d < days; d++) {
    const date = new Date(now.getTime() + d * 864e5);
    const ymd = lagosDate(date);
    slots.forEach((slotTime, slotIdx) => {
      const scheduledFor = lagosInstant(ymd, slotTime);
      if (scheduledFor <= now) return;
      out.push({ slotKey: `social:${ymdKey(ymd)}T${slotTime}`, slotIdx, slotTime, scheduledFor, ...planSlot(slotIdx, date) });
    });
  }
  return out;
}

async function prepareSlot(slot, { wait = false } = {}) {
  if (await SocialPost.exists({ slotKey: slot.slotKey })) return null;
  const r = await composePost({ format: slot.format, topic: slot.topic, fallback: slot.fallback, now: slot.scheduledFor, slotTime: slot.slotTime });
  let row;
  try {
    row = await SocialPost.create({ slotKey: slot.slotKey, status: 'draft', scheduledFor: slot.scheduledFor, slotTime: slot.slotTime, postAs: slot.postAs, ...fieldsFrom(r), ...(slot.note ? { note: slot.note } : {}) });
  } catch (err) {
    if (err.code === 11000) return null; // prepared meanwhile
    throw err;
  }
  try {
    row.caption = await require('../team/ada').writeCaption(row);
    row.captionBy = 'ada';
    await row.save();
  } catch (err) { console.warn(`[social] Ada couldn't write ${row.slotKey}: ${err.message}`); }
  if (wait) await renderRow(row); else renderLater(row);
  return row;
}

async function prepareUpcoming({ hours = 30, now = new Date() } = {}) {
  // Drafts at times the plan no longer has (posts a day changed): untouched
  // ones go; any an admin touched (edited, restored, redesigned) stay and
  // still post at their time.
  const orphans = await SocialPost.find({
    status: 'draft', slotTime: { $exists: true, $nin: [null, ...dailySlots()] }, scheduledFor: { $gt: now },
    captionEdited: { $ne: true }, editedBy: { $in: [null, ''] },
  });
  for (const o of orphans) {
    if (Object.keys(o.design || {}).length) continue;
    await media.deleteFile(o.media?.videoId);
    await media.deleteFile(o.media?.posterId);
    await SocialPost.deleteOne({ _id: o._id });
  }
  const until = new Date(now.getTime() + hours * 36e5);
  const made = [];
  for (const slot of upcomingSlots({ days: 3, now }).filter((s) => s.scheduledFor <= until && s.scheduledFor - now > 5 * 6e4)) {
    try {
      if (await prepareSlot(slot, { wait: true })) made.push(slot.slotKey);
    } catch (err) {
      console.error(`[social] couldn't prepare ${slot.slotKey}: ${err.message}`);
    }
  }
  return made;
}

// Redo a draft: another topic or format (new words), or just a new design
// (keepWords). The admin's design overrides are kept unless replaced.
async function redrawPost(row, { format, topic, design, postAs, keepWords = true, keepCaption = true, resetDesign = false } = {}) {
  const f = format || row.format;
  const same = f === row.format && (!topic || topic === row.topic);
  const nextDesign = resetDesign ? {} : { ...(row.design || {}), ...(design || {}) };
  const r = await composePost({
    format: f, topic: topic || (f === row.format ? row.topic : undefined), now: row.scheduledFor || new Date(), slotTime: row.slotTime,
    idea: keepWords && same && row.idea?.headline ? JSON.parse(JSON.stringify(row.idea)) : undefined,
    articleId: keepWords && same && row.article ? row.article : undefined,
    design: nextDesign,
  });
  const keep = keepCaption && same && row.captionEdited ? row.caption : null;
  Object.assign(row, fieldsFrom(r), { design: clean(nextDesign) });
  if (postAs) row.postAs = postAs;
  if (keep) row.caption = keep; else row.captionEdited = false;
  return row;
}

// Pictures are dropped after 30 days, Reels from drafts nobody posted after
// 14 days and from posted ones after 30.
async function pruneOld() {
  const now = Date.now();
  const res = await SocialPost.updateMany({ status: { $in: ['posted', 'failed', 'rejected'] }, renderedAt: { $lt: new Date(now - 30 * 864e5) } }, { $unset: { image: 1 } });
  const stale = await SocialPost.find({
    'media.videoId': { $exists: true },
    $or: [{ status: { $in: ['draft', 'rejected', 'failed'] }, createdAt: { $lt: new Date(now - 14 * 864e5) } }, { status: 'posted', postedAt: { $lt: new Date(now - 30 * 864e5) } }],
  });
  for (const row of stale) {
    await media.deleteFile(row.media.videoId);
    await media.deleteFile(row.media.posterId);
    await media.deleteFile(row.uploaded?.rawId);
    row.media = undefined;
    await row.save();
  }
  return res.modifiedCount + stale.length;
}

// ── Publishing ──────────────────────────────────────────────────────
// Default: every platform that's set up. Instagram alone is fine.
function platformsFor(row) {
  if (row.platforms?.length) return row.platforms;
  return [...(fb.isFacebookConfigured() ? ['facebook'] : []), ...(ig.isInstagramEnabled() ? ['instagram'] : [])];
}

const isVideo = (row) => row.postAs === 'video' && row.media?.videoId;

// Before posting: the picture (and Reel file) must really exist — a post
// pointing at a missing video is drawn again rather than sent broken.
async function ensureRendered(row) {
  let ok = row.renderStatus === 'done' && row.renderedAt;
  if (ok && row.postAs === 'video') ok = Boolean(row.media?.videoId) && await media.exists(row.media.videoId);
  if (ok && row.postAs !== 'video') ok = Boolean(row.image) || Boolean(await SocialPost.exists({ _id: row._id, image: { $exists: true } }));
  if (ok) return row;
  const done = await renderRow(row);
  if (!done || done.renderStatus !== 'done') throw new Error(`The picture couldn't be drawn: ${done?.renderError || 'unknown error'}`);
  Object.assign(row, { image: done.image, media: done.media, renderStatus: 'done', renderedAt: done.renderedAt, renderId: done.renderId });
  return row;
}

async function publishFacebook(row) {
  if (!fb.isFacebookConfigured()) throw new Error('Facebook is not connected on the server (FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN)');
  let res;
  if (isVideo(row)) {
    res = await fb.publishReel({ videoBuffer: await media.readFile(row.media.videoId), description: row.caption });
  } else {
    const image = row.image || (await SocialPost.findById(row._id).select('+image').lean())?.image;
    if (!image) throw new Error('This post has no picture yet — redraw it');
    res = await fb.publishPhoto({ imageBuffer: Buffer.from(image.buffer || image), caption: row.caption });
  }
  console.log(`[social] ${row.slotKey} → Facebook ${res.postUrl}`);
  return res;
}

// A failure is kept on row.instagram (the admin can retry) and never fails
// a Facebook post that went out.
async function publishInstagram(row) {
  if (row.instagram?.status === 'posted') return row.instagram;
  const caption = ig.instagramCaption(row.caption);
  try {
    if (!ig.isInstagramEnabled()) throw new Error('Instagram is not set up on the server (INSTAGRAM_ACCESS_TOKEN)');
    const { postId, postUrl } = isVideo(row)
      ? await ig.publishInstagramReel({ videoUrl: ig.publicMediaUrl(row._id, 'mp4'), coverUrl: ig.publicMediaUrl(row._id, 'jpg'), caption })
      : await ig.publishInstagramPhoto({ imageUrl: ig.publicMediaUrl(row._id, 'jpg'), caption });
    row.instagram = { status: 'posted', caption, postId, postUrl, postedAt: new Date() };
    console.log(`[social] ${row.slotKey} → Instagram ${postUrl}`);
    clearStrikes().catch(() => {});
  } catch (err) {
    row.instagram = { status: 'failed', caption, error: err.message };
    console.error(`[social] ${row.slotKey} Instagram failed: ${err.message}`);
    if (isAccountError(err.message)) await pausePosting(err.message).catch(() => {});
  }
  await row.save();
  return row.instagram;
}

// The Instagram account must answer before we spend a post on it (a wrong
// INSTAGRAM_USER_ID failed a whole evening of posts one by one).
let igOk = { at: 0, error: null };
async function instagramReady() {
  if (Date.now() - igOk.at < 20 * 6e4) { if (igOk.error) throw igOk.error; return; }
  try {
    await ig.igGet(await ig.instagramUserId(), 'id,username');
    igOk = { at: Date.now(), error: null };
  } catch (err) {
    const e = Object.assign(new Error(`Instagram account can't be reached, so nothing was posted (check INSTAGRAM_USER_ID and the token on the server): ${err.message}`), { keepDraft: true });
    igOk = { at: Date.now(), error: e };
    if (isAccountError(err.message)) await pausePosting(err.message).catch(() => {});
    require('../team/runner').log('ada', 'alert', e.message.slice(0, 400)).catch(() => {});
    throw e;
  }
}

// Ada writes the caption (scheduled posts start from a template) and Funmi
// signs it off. A weak post goes back to Ada once; still not right → held
// for Michael. Returns why it was held, or null. Michael's own edited
// captions go out as he wrote them.
async function vet(row, by) {
  if (row.captionEdited) return null;
  const Ada = require('../team/ada');
  const Q = require('../team/qa');
  if (by === 'schedule' && row.captionBy !== 'ada' && !/Ada/.test(row.editedBy || '')) { row.caption = await Ada.writeCaption(row); row.captionBy = 'ada'; }
  let v = await Q.vetPost(row);
  if (!v.ok && v.fixable) {
    row.caption = await Ada.writeCaption(row, { note: v.why });
    row.captionBy = 'ada';
    v = await Q.vetPost(row);
  }
  if (v.ok && v.caption) row.caption = v.caption;
  row.vetted = { by: 'Funmi', ok: v.ok, why: v.why, at: new Date() };
  return v.ok ? null : v.why;
}

// Post a draft now. `row` must already be claimed (status "posting").
async function publishRow(row, by = 'schedule') {
  try {
    const want = platformsFor(row);
    if (!want.length) throw new Error('No platform is set up — add the Instagram (or Facebook) token on the server');
    const g = await postingGuard();
    if (!g.ok) throw Object.assign(new Error(g.why), { keepDraft: true });
    // A draft article slot made before today's article was written moves to
    // the newest one, unless an admin edited the caption.
    const idx = dailySlots().indexOf(row.slotTime);
    if (idx >= 0 && row.format !== 'article' && planSlot(idx, row.scheduledFor).format === 'article' && !row.captionEdited && !Object.keys(row.design || {}).length && await pickArticle()) {
      await redrawPost(row, { format: 'article', keepWords: false });
    }
    if (want.includes('instagram') && row.instagram?.status !== 'posted') await instagramReady();
    const held = await vet(row, by);
    if (held) {
      Object.assign(row, { status: 'draft', error: `Held by Funmi: ${held}` });
      await row.save();
      require('../team/runner').log('funmi', 'alert', `Held a ${row.format} post (${row.slotTime || 'one-off'}): ${held}. It's in Social posts for you.`).catch(() => {});
      return { slotKey: row.slotKey, error: row.error, held: true };
    }
    await ensureRendered(row);
    if (want.includes('facebook') && !row.postId) {
      try {
        Object.assign(row, await publishFacebook(row), { error: undefined });
      } catch (err) {
        row.error = err.message;
        if (want.length === 1) throw err;
      }
    }
    if (want.includes('instagram')) await publishInstagram(row);
    if (!row.postId && row.instagram?.status !== 'posted') throw new Error(row.error || row.instagram?.error || 'Nothing was posted');
    Object.assign(row, { status: 'posted', postedAt: row.postedAt || new Date(), postedBy: by });
    await row.save();
    return { slotKey: row.slotKey, postUrl: row.postUrl, instagram: row.instagram?.postUrl || row.instagram?.error };
  } catch (err) {
    row.status = err.keepDraft ? 'draft' : 'failed';
    row.error = err.message;
    row.failAlertedAt = undefined; // a new failure is reported again
    await row.save();
    console.error(`[social] ${row.slotKey} failed: ${err.message}`);
    return { slotKey: row.slotKey, error: err.message };
  }
}

// Posts that went out today (Lagos), any kind.
async function postedToday(now = new Date()) {
  const start = lagosInstant(lagosDate(now), '00:00');
  return SocialPost.countDocuments({ status: 'posted', postedAt: { $gte: start } });
}

// Called at each slot time. slotKey makes it post at most once; a rejected
// draft is skipped.
async function runDailySlot(slotIdx, slotTime, now = new Date()) {
  if (!anyPlatform()) return { skipped: 'no platform configured' };
  const ymd = lagosDate(now);
  const slotKey = `social:${ymdKey(ymd)}T${slotTime}`;
  const draft = await SocialPost.findOneAndUpdate({ slotKey, status: 'draft' }, { $set: { status: 'posting' } }, { new: true }).select('+image');
  if (draft) return publishRow(draft);

  const plan = planSlot(slotIdx, now);
  let row;
  try {
    row = await SocialPost.create({ slotKey, status: 'posting', format: plan.format, topic: plan.topic, postAs: plan.postAs, slotTime, scheduledFor: lagosInstant(ymd, slotTime), ...(plan.note ? { note: plan.note } : {}) });
  } catch (err) {
    if (err.code === 11000) return { skipped: `already handled ${slotKey}` };
    throw err;
  }
  try {
    Object.assign(row, fieldsFrom(await composePost({ format: plan.format, topic: plan.topic, fallback: plan.fallback, now, slotTime })));
    await row.save();
  } catch (err) {
    Object.assign(row, { status: 'failed', error: err.message });
    await row.save();
    return { slotKey, error: err.message };
  }
  return publishRow(row);
}

// Reactions, comments and shares for the last two weeks of Facebook posts.
async function refreshEngagement({ days = 14 } = {}) {
  // Instagram likes and comments, so Ada can learn what works.
  let igUpdated = 0;
  if (ig.isInstagramEnabled()) {
    const igRows = await SocialPost.find({ 'instagram.status': 'posted', 'instagram.postId': { $exists: true }, 'instagram.postedAt': { $gte: new Date(Date.now() - days * 864e5) } });
    for (const row of igRows) {
      try {
        const m = await ig.igGet(row.instagram.postId, 'like_count,comments_count');
        row.instagram.likes = m.like_count || 0;
        row.instagram.comments = m.comments_count || 0;
        row.instagram.checkedAt = new Date();
        row.markModified('instagram');
        await row.save();
        igUpdated++;
      } catch (err) { console.warn(`[social] Instagram engagement for ${row.instagram.postId}: ${err.message}`); }
    }
  }
  if (!fb.isFacebookConfigured()) return { igUpdated, skipped: 'Facebook not connected' };
  const rows = await SocialPost.find({ status: 'posted', postId: { $exists: true }, postedAt: { $gte: new Date(Date.now() - days * 864e5) } });
  let updated = 0;
  let needsPermission = false;
  for (const row of rows) {
    try {
      const e = await fb.postEngagement(row.postId);
      if (e.needsPermission) { needsPermission = true; break; }
      row.engagement = { ...e, checkedAt: new Date() };
      await row.save();
      updated++;
    } catch (err) {
      console.warn(`[social] engagement for ${row.postId}: ${err.message}`);
    }
  }
  const followers = await fb.pageFollowers().catch(() => null);
  return { updated, igUpdated, needsPermission, followers };
}


// ── Posting guard (see the top of the file) ────────────────────────────
const PAUSE_KEY = 'social.pause';
const fmtLagos = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
// Account-level errors: Meta has blocked or limited the account or token.
// A problem with one picture (bad media, caption too long) is not one.
const ACCOUNT_ERROR = /does not exist, cannot be loaded|missing permission|not authori[sz]ed|permission|restricted|blocked|suspend|disabled|checkpoint|spam|limit reached|rate limit|too many|try again later|session has (expired|been invalidated)|access token|\(code (4|9|10|17|32|190|200|368|613|80002)\)/i;
const isAccountError = (msg) => ACCOUNT_ERROR.test(String(msg || ''));

async function getPause() {
  const AppConfig = require('../../models/AppConfig');
  return (await AppConfig.findOne({ key: PAUSE_KEY }).lean())?.value || { strikes: 0 };
}

// Called on an account-level error: stop everything, longer each time.
async function pausePosting(reason) {
  const AppConfig = require('../../models/AppConfig');
  const p = await getPause();
  if (p.until && new Date(p.until) > new Date()) return p; // already paused
  const strikes = (p.strikes || 0) + 1;
  const hours = Math.min(168, 24 * 2 ** (strikes - 1));
  const value = { until: new Date(Date.now() + hours * 36e5), reason: String(reason).slice(0, 400), strikes, since: new Date() };
  await AppConfig.updateOne({ key: PAUSE_KEY }, { $set: { value } }, { upsert: true });
  const msg = `Instagram said no (${String(reason).slice(0, 200)}). ALL posting is paused for ${hours} hours, until ${fmtLagos(value.until)}, so Meta doesn't see us hammering a blocked account. Open the Instagram app and clear any warning, check the token, then resume it in Social posts.`;
  console.error(`[social] PAUSED: ${msg}`);
  require('../team/runner').log('ada', 'alert', msg).catch(() => {});
  return value;
}

async function resumePosting(by = 'admin') {
  const AppConfig = require('../../models/AppConfig');
  const p = await getPause();
  // Strikes stay, so a quick relapse pauses for longer; a good post clears them.
  await AppConfig.updateOne({ key: PAUSE_KEY }, { $set: { value: { strikes: p.strikes || 0, resumedBy: by, resumedAt: new Date() } } }, { upsert: true });
  igOk = { at: 0, error: null };
}

async function clearStrikes() {
  const p = await getPause();
  if (!p.strikes && !p.until) return;
  if (p.until && new Date(p.until) > new Date()) return;
  const AppConfig = require('../../models/AppConfig');
  await AppConfig.updateOne({ key: PAUSE_KEY }, { $set: { value: { strikes: 0 } } }, { upsert: true });
}

async function lastPostedAt() {
  const r = await SocialPost.findOne({ $or: [{ status: 'posted' }, { 'instagram.status': 'posted' }] }).sort({ postedAt: -1 }).select('postedAt instagram.postedAt').lean();
  const r2 = await SocialPost.findOne({ 'instagram.status': 'posted' }).sort({ 'instagram.postedAt': -1 }).select('instagram.postedAt').lean();
  return [r?.postedAt, r?.instagram?.postedAt, r2?.instagram?.postedAt].filter(Boolean).map((d) => new Date(d)).sort((a, b) => b - a)[0] || null;
}

// ── Posting rules ────────────────────────────────────────────────────
// The guard's limits live in AppConfig 'social.rules' { maxPerDay,
// minGapHours, quiet: { from, to }, changedAt, changedBy }. Ada may ASK to
// change them (team posting-rules job); only Michael's yes changes them. The
// PLAN's 4 daily slots stay as they are: maxPerDay governs the guard (slots,
// one-offs, "Post now" and Ada's extras together).
const RULES_KEY = 'social.rules';
const DEFAULT_RULES = { maxPerDay: MAX_PER_DAY, minGapHours: MIN_GAP_HOURS, quiet: { ...QUIET } };
const RULE_LIMITS = { maxPerDay: [1, 12], minGapHours: [1, 8] };
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
let RULES = DEFAULT_RULES;
let rulesAt = 0;

// Fills gaps from `base` and refuses anything out of bounds (throws).
function cleanRules(want = {}, base = DEFAULT_RULES) {
  const out = { maxPerDay: base.maxPerDay, minGapHours: base.minGapHours, quiet: { ...base.quiet } };
  const n = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const mpd = n(want.maxPerDay), gap = n(want.minGapHours);
  if (mpd !== null) {
    if (!Number.isInteger(mpd) || mpd < RULE_LIMITS.maxPerDay[0] || mpd > RULE_LIMITS.maxPerDay[1]) throw new Error(`Posts a day must be a whole number from ${RULE_LIMITS.maxPerDay[0]} to ${RULE_LIMITS.maxPerDay[1]}`);
    out.maxPerDay = mpd;
  }
  if (gap !== null) {
    if (!Number.isFinite(gap) || gap < RULE_LIMITS.minGapHours[0] || gap > RULE_LIMITS.minGapHours[1]) throw new Error(`The gap between posts must be ${RULE_LIMITS.minGapHours[0]} to ${RULE_LIMITS.minGapHours[1]} hours`);
    out.minGapHours = Math.round(gap * 4) / 4;
  }
  const from = want.quiet?.from ?? want.quietFrom, to = want.quiet?.to ?? want.quietTo;
  if (from != null && from !== '') { if (!HM.test(from)) throw new Error('Quiet hours start must be HH:MM'); out.quiet.from = from; }
  if (to != null && to !== '') { if (!HM.test(to)) throw new Error('Quiet hours end must be HH:MM'); out.quiet.to = to; }
  if (out.quiet.from === out.quiet.to) throw new Error('Quiet hours must start and end at different times');
  return out;
}

// Cached for a minute: the guard runs every tick.
async function loadRules({ fresh = false } = {}) {
  if (!fresh && Date.now() - rulesAt < 60_000) return RULES;
  const AppConfig = require('../../models/AppConfig');
  const v = (await AppConfig.findOne({ key: RULES_KEY }).lean().catch(() => null))?.value;
  try { RULES = v ? { ...cleanRules(v), changedAt: v.changedAt || null, changedBy: v.changedBy || null } : DEFAULT_RULES; } catch { RULES = DEFAULT_RULES; }
  rulesAt = Date.now();
  return RULES;
}
async function setRules(next, by = 'Michael') {
  const AppConfig = require('../../models/AppConfig');
  const value = { ...cleanRules(next, await loadRules({ fresh: true })), changedAt: new Date(), changedBy: by };
  await AppConfig.updateOne({ key: RULES_KEY }, { $set: { value } }, { upsert: true });
  RULES = value;
  rulesAt = Date.now();
  return RULES;
}
const describeRules = (r = RULES) => `${r.maxPerDay} a day, ${r.minGapHours} h apart, quiet ${r.quiet.from}–${r.quiet.to}`;

// May anything be posted right now? → { ok } or { ok: false, why, until }.
async function postingGuard(now = new Date()) {
  const p = await getPause();
  if (p.until && new Date(p.until) > now) return { ok: false, paused: true, why: `Posting is paused until ${fmtLagos(new Date(p.until))} after Instagram said: ${p.reason}`, until: new Date(p.until) };
  const { maxPerDay, minGapHours, quiet } = await loadRules();
  const t = lagosTime(now);
  // Quiet hours either wrap midnight (22:30–07:00) or sit inside one day.
  const wraps = quiet.from > quiet.to;
  if (wraps ? t >= quiet.from || t < quiet.to : t >= quiet.from && t < quiet.to) {
    const until = lagosInstant(lagosDate(wraps && t >= quiet.from ? new Date(+now + 12 * 36e5) : now), quiet.to);
    return { ok: false, why: `No posting between ${quiet.from} and ${quiet.to} Lagos time (night-time bursts look like a bot to Instagram). It can go out from ${fmtLagos(until)}.`, until };
  }
  const today = await postedToday(now);
  if (today >= maxPerDay) return { ok: false, why: `Already ${today} posts today, and the limit is ${maxPerDay} a day to keep Instagram happy. Schedule it for tomorrow.`, until: lagosInstant(lagosDate(new Date(+now + 864e5)), quiet.to) };
  const last = await lastPostedAt();
  if (last && now - last < minGapHours * 36e5) {
    const until = new Date(+last + minGapHours * 36e5);
    return { ok: false, why: `The last post went out at ${fmtLagos(last)}. Posts must be ${minGapHours} hours apart, so this can go out from ${fmtLagos(until)}.`, until };
  }
  return { ok: true };
}

// ── Scheduler ───────────────────────────────────────────────────────
// A one-minute tick: post any slot whose time has come (within 20 minutes,
// so a restart doesn't miss it), prepare drafts hourly, tidy up nightly.
// Renders left pending by a restart are picked up again.
let timer;
let lastPrepare = 0;
let lastNightly = '';
let ticking = false;
async function tick(now = new Date()) {
  if (ticking) return; // a slow render must not stack ticks
  ticking = true;
  try {
    const ymd = lagosDate(now);
    // Nothing goes out (and nothing is claimed) while the guard says no; a
    // slot missed this way is skipped, never posted late in a burst.
    const guard = await postingGuard(now);
    for (const [i, t] of guard.ok ? dailySlots().entries() : []) {
      const at = lagosInstant(ymd, t);
      if (now >= at && now - at < 20 * 6e4 && !(await SocialPost.exists({ slotKey: `social:${ymdKey(ymd)}T${t}`, status: { $ne: 'draft' } }))) {
        const res = await runDailySlot(i, t, now).catch((err) => ({ error: err.message }));
        console.log(`[social] slot ${t}:`, JSON.stringify(res));
      }
    }
    // Other drafts that are due: one-offs (incl. uploads) an admin scheduled,
    // and edited drafts left at a time the plan no longer has.
    for (let n = 0; n < 1 && (await postingGuard(now)).ok; n++) { // one a tick; the guard spaces the rest
      const due = await SocialPost.findOneAndUpdate(
        {
          status: 'draft', scheduledFor: { $lte: now, $gte: new Date(now - 6 * 36e5) }, renderStatus: 'done',
          $or: [{ slotKey: /^social:manual:/ }, { slotTime: { $nin: dailySlots() } }],
        },
        { $set: { status: 'posting' } }, { new: true },
      ).select('+image');
      if (!due) break;
      const res = await publishRow(due, due.editedBy ? `schedule (${due.editedBy})` : 'schedule');
      console.log(`[social] scheduled one-off ${due._id}:`, JSON.stringify(res));
    }
    if (Date.now() - lastPrepare > 60 * 6e4) {
      lastPrepare = Date.now();
      await loadSettings().catch(() => {});
      // Drafts left half-drawn by a restart, or that failed (e.g. before Chrome
      // was installed), are drawn again.
      const stuck = await SocialPost.find({
        status: 'draft',
        $or: [{ renderStatus: { $in: ['pending', 'rendering'] }, updatedAt: { $lt: new Date(Date.now() - 20 * 6e4) } }, { renderStatus: 'failed' }],
      }).sort({ scheduledFor: 1 }).limit(8);
      for (const row of stuck) await renderRow(row);
      const made = await prepareUpcoming({ now }).catch((err) => (console.error('[social] prepare failed:', err.message), []));
      if (made.length) console.log(`[social] prepared drafts: ${made.join(', ')}`);
    }
    if (lagosTime(now) >= '03:00' && lastNightly !== ymdKey(ymd)) {
      lastNightly = ymdKey(ymd);
      await pruneOld().catch(() => {});
      await ig.refreshInstagramToken().catch((err) => console.error('[social] Instagram token refresh failed:', err.message));
      await refreshEngagement().catch(() => {});
    }
  } finally {
    ticking = false;
  }
}

function startSocialScheduler() {
  if (timer) return;
  loadSettings().catch(() => {});
  if (!isEnabled()) {
    console.log('📣 Social posts: DISABLED (SOCIAL_DAILY_POSTS_ENABLED != "true")');
    return;
  }
  const r = rendererStatus();
  console.log(`📣 Social posts: ENABLED (${postsPerDay} a day: ${dailySlots().join(', ')} Lagos; Chrome ${r.chrome ? 'found' : 'MISSING'}, ffmpeg ${r.ffmpeg ? 'found' : 'MISSING'})`);
  setTimeout(() => tick().catch((err) => console.error('[social] tick failed:', err.message)), 90_000);
  if (!r.chrome) console.error('📣 Social posts: no Chrome found — pictures and Reels can\'t be drawn (set CHROME_PATH)');
  timer = setInterval(() => tick().catch((err) => console.error('[social] tick failed:', err.message)), 60_000);
}

module.exports = {
  PLAN, MIN_PER_DAY, MAX_PER_DAY, MIN_GAP_HOURS, QUIET, RULE_LIMITS, DEFAULT_RULES, loadRules, setRules, cleanRules, describeRules, postingGuard, getPause, pausePosting, resumePosting, isAccountError, getPostsPerDay, setPostsPerDay, loadSettings, postedToday, activePlan,
  FORMATS, PLATFORMS, THEMES, LAYOUTS, SIZES, DESIGN_FIELDS, isEnabled, anyPlatform, dailySlots, planSlot, upcomingSlots,
  prepareSlot, prepareUpcoming, composePost, clean, fieldsFrom, renderRow, renderLater, redrawPost, publishRow,
  publishFacebook, publishInstagram, platformsFor, runDailySlot, refreshEngagement, pruneOld, startSocialScheduler,
};
