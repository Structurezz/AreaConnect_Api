// Daily social posts for AreaConnector's Facebook Page and Instagram,
// ported from Greener Books (greenerbooks backend, socialPublisher). Four
// slots a day, Lagos time:
//
//   08:00  feature  one feature from the apps (steps on Wed and Sat: how a
//                   visitor gets in, how dues get paid…)
//   12:30  tip/fun  alternate days: a practical tip, or a question,
//                   this-or-that, relatable moment or finish-the-sentence
//   17:30  sector   one solution (estates, universities, schools, hotels,
//                   industrial sites, hospitals); pricing on Thursdays
//   20:00  article  the newest blog article (a tip when there's none new)
//
// Each slot is prepared ahead as a draft (image + caption) so a super admin
// can review it in the admin Social page: edit the caption, change the look
// or topic, reject it or post it now. At slot time the draft goes out as
// left; a slot nobody prepared is drawn and posted on the spot.
//
// December uses the Christmas look on the morning post (New Year on 1 Jan,
// Independence on 1 Oct); otherwise each app has its own colour.
//
// Env vars:
//   SOCIAL_DAILY_POSTS_ENABLED  "true" to post on the schedule. Default: off.
//   SOCIAL_DAILY_SLOTS          Comma-separated Lagos times. Default: 08:00,12:30,17:30,20:00

const mongoose = require('mongoose');
const { GridFSBucket, ObjectId } = require('mongodb');
const SocialPost = require('../../models/SocialPost');
const Article = require('../../models/Article');
const Plan = require('../../models/Plan');
const C = require('./content');
const { LOOK, LOOK_FOR_APP, buildSvg, renderPng } = require('./render');
const { writeFun, writeTip } = require('./ai');
const fb = require('./facebook');
const ig = require('./instagram');

const TZ = 'Africa/Lagos';
const DEFAULT_SLOTS = ['08:00', '12:30', '17:30', '20:00'];
const FORMATS = ['feature', 'steps', 'sector', 'pricing', 'tip', 'fun', 'article'];
const PLATFORMS = ['facebook', 'instagram'];

const isEnabled = () => process.env.SOCIAL_DAILY_POSTS_ENABLED === 'true';

function dailySlots() {
  const raw = (process.env.SOCIAL_DAILY_SLOTS || '').split(',').map((s) => s.trim()).filter((s) => /^\d{2}:\d{2}$/.test(s));
  return raw.length ? raw : DEFAULT_SLOTS;
}

// ── Dates (Lagos is UTC+1 all year, no daylight saving) ─────────────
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
  const slot = slotIdx % 4;
  if (slot === 0) {
    if (wd === 3 || wd === 6) return { format: 'steps', topic: C.STEPS[Math.floor(d / 3) % C.STEPS.length].key };
    return { format: 'feature', topic: C.FEATURES[d % C.FEATURES.length].key };
  }
  if (slot === 1) {
    return d % 2
      ? { format: 'fun', topic: C.FUN_ORDER[Math.floor(d / 2) % C.FUN_ORDER.length] }
      : { format: 'tip', topic: C.TIP_CATEGORIES[Math.floor(d / 2) % C.TIP_CATEGORIES.length].toLowerCase() };
  }
  if (slot === 2) {
    if (wd === 4) return { format: 'pricing', topic: 'plans' };
    return { format: 'sector', topic: C.SECTORS[d % C.SECTORS.length].key };
  }
  return { format: 'article', topic: 'latest' };
}

// ── Looks ───────────────────────────────────────────────────────────
const TEMPLATES = [
  { key: 'auto', label: 'Automatic', hint: 'Seasonal on the morning post, otherwise each app\'s own colour' },
  ...Object.entries(LOOK).map(([key, l]) => ({ key, label: l.label, bg: l.bg, hi: l.hi })),
];

function seasonal(now, slotTime) {
  const { month, day } = lagosDate(now);
  if (month === '10' && day === '01') return { key: 'naija', greeting: 'Happy Independence Day', captionGreeting: 'Happy Independence Day, Nigeria! 🇳🇬💚' };
  if (month === '01' && day === '01') return { key: 'newyear', greeting: 'Happy New Year', captionGreeting: 'Happy New Year from all of us at AreaConnector 🎉' };
  if (month === '12' && (!slotTime || slotTime < '12:00')) {
    return day === '25'
      ? { key: 'christmas', greeting: 'Merry Christmas', captionGreeting: 'Merry Christmas from all of us at AreaConnector 🎄' }
      : { key: 'christmas', greeting: 'Season\'s greetings', captionGreeting: 'Season\'s greetings from all of us at AreaConnector 🎄' };
  }
  return null;
}

function lookFor({ template = 'auto', format, item, now, slotTime }) {
  if (template !== 'auto' && LOOK[template]) {
    const s = seasonal(now, slotTime);
    // A forced festive look still carries the day's greeting.
    const greet = s && s.key === template ? s : {};
    return { key: template, ...LOOK[template], greeting: greet.greeting, captionGreeting: greet.captionGreeting };
  }
  const s = seasonal(now, slotTime);
  if (s) return { ...LOOK[s.key], ...s };
  const key = format === 'feature' ? LOOK_FOR_APP[item?.app] || 'brand'
    : format === 'fun' ? 'coral'
      : format === 'tip' || format === 'pricing' ? 'midnight'
        : 'brand';
  return { key, ...LOOK[key] };
}

// ── Captions ────────────────────────────────────────────────────────
const greet = (look) => (look.captionGreeting ? `${look.captionGreeting}\n\n` : '');
const tagLine = (extra = '') => `${C.BASE_TAGS} ${extra}`.trim();

function itemCaption(item, look, cta) {
  return `${greet(look)}${item.caption}\n\n👉 ${cta}: ${C.SITE}${item.path || ''}\n\n${tagLine(item.tags)}`;
}

const naira = (n) => `₦${Number(n).toLocaleString('en-NG')}`;

// ── Data for each format ────────────────────────────────────────────
async function pricingData() {
  const rows = await Plan.find({ isActive: true, 'price.monthly': { $gt: 0 } }).sort({ 'price.monthly': 1 }).lean();
  const plans = rows.length ? rows.map((p) => ({
    // Plan names are stored in any case ("GROWTH"); badges are internal
    // promo labels, so they stay off public posts.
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
  return { plans, enterprise: true, annualSave: saves.length ? Math.min(...saves) : 0 };
}

function pricingCaption(p, look) {
  return `${greet(look)}How much does AreaConnector cost? Simple monthly pricing, in naira 💚

${p.plans.map((pl) => `▪️ ${pl.name}: ${naira(pl.monthly)}/month (${pl.members.toLowerCase()})`).join('\n')}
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

// Newest published article from the last 3 days not already shared.
async function pickArticle() {
  const shared = await SocialPost.distinct('article', { status: { $nin: ['failed', 'rejected'] }, article: { $ne: null } });
  return Article.findOne({ status: 'published', publishedAt: { $lte: new Date(), $gte: new Date(Date.now() - 3 * 864e5) }, _id: { $nin: shared } })
    .sort({ publishedAt: -1 }).lean();
}

// The cover from GridFS (/files/:id), inlined. resvg draws PNG and JPEG only.
async function coverUri(url) {
  const id = String(url || '').match(/\/files\/([a-f0-9]{24})/i)?.[1];
  if (!id || !mongoose.connection?.db) return null;
  try {
    const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
    const chunks = [];
    for await (const c of bucket.openDownloadStream(new ObjectId(id))) chunks.push(c);
    const buf = Buffer.concat(chunks);
    const type = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : null;
    return type ? `data:${type};base64,${buf.toString('base64')}` : null;
  } catch {
    return null;
  }
}

function articleCaption(a, look) {
  return `${greet(look)}📖 New on the AreaConnector blog: ${a.title}

${a.excerpt}

A ${a.readMinutes || 6}-minute read, free to share with your committee, staff or residents.

👉 Read it here: ${C.SITE}/blog/${a.slug}

${tagLine(`#${(a.category || 'Guide').replace(/\W/g, '')} #EstateManagement`)}`;
}

// ── Drawing ─────────────────────────────────────────────────────────
// Draw one post: { png, caption, look, topic, idea, article }. Pass `idea`
// (tip/fun) or `articleId` to keep the same words / article in a redraw.
async function drawPost({ format, topic, template = 'auto', now = new Date(), slotTime, idea, articleId }) {
  if (!FORMATS.includes(format)) throw new Error(`Unknown format ${format}`);

  if (format === 'feature' || format === 'steps' || format === 'sector') {
    const list = format === 'feature' ? C.FEATURES : format === 'steps' ? C.STEPS : C.SECTORS;
    const item = list.find((x) => x.key === topic) || list[dayIndex(now) % list.length];
    const look = lookFor({ template, format, item, now, slotTime });
    const cta = format === 'sector' ? `See AreaConnector for ${item.label.toLowerCase()} and book a free demo` : 'Start your 14-day free trial';
    const svg = buildSvg(format, item, look, { greeting: look.greeting });
    return { png: renderPng(svg), svg, caption: itemCaption(item, look, cta), look: look.key, topic: item.key };
  }

  if (format === 'pricing') {
    const look = lookFor({ template, format, now, slotTime });
    const data = await pricingData();
    const svg = buildSvg('pricing', data, look, { greeting: look.greeting });
    return { png: renderPng(svg), svg, caption: pricingCaption(data, look), look: look.key, topic: 'plans' };
  }

  if (format === 'article') {
    const a = articleId ? await Article.findById(articleId).lean() : await pickArticle();
    if (!a) {
      // Nothing new on the blog: post a tip instead.
      return drawPost({ format: 'tip', topic: C.TIP_CATEGORIES[dayIndex(now) % C.TIP_CATEGORIES.length].toLowerCase(), template, now, slotTime });
    }
    const look = lookFor({ template, format, now, slotTime });
    const svg = buildSvg('article', { ...a, coverUri: await coverUri(a.cover?.url) }, look, { greeting: look.greeting });
    return { png: renderPng(svg), svg, caption: articleCaption(a, look), look: look.key, topic: a.slug, article: a._id, format: 'article' };
  }

  // tip / fun
  const look = lookFor({ template, format, now, slotTime });
  let words = idea?.headline ? idea : null;
  if (!words) {
    const recent = await recentHeadlines(format);
    words = format === 'tip' ? await writeTip({ category: topic, recent }) : await writeFun({ kind: topic, recent, date: now });
  }
  const label = format === 'fun' ? C.FUN_KINDS[words.kind]?.label : undefined;
  const svg = buildSvg(format, { ...words, label }, look, { greeting: look.greeting });
  const tail = format === 'tip'
    ? `🔐 AreaConnector: visitor passes, gate security and payments for estates, campuses, schools, hotels, workplaces and hospitals 👉 ${C.SITE}\n\n${tagLine('#SecurityTips #EstateManagement #SafetyFirst')}`
    : `🏘️ AreaConnector: every gate, guest and payment in one place 👉 ${C.SITE}\n\n${tagLine('#EstateLife #Community #Naija')}`;
  return {
    png: renderPng(svg), svg, look: look.key, format,
    topic: format === 'tip' ? words.category.toLowerCase() : words.kind,
    idea: words, caption: `${greet(look)}${words.body}\n\n${tail}`,
  };
}

const fieldsFrom = (r, format) => ({
  format: r.format || format, topic: r.topic, look: r.look, caption: r.caption, image: r.png,
  idea: r.idea || null, article: r.article || null, renderedAt: new Date(),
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
      const { format, topic } = planSlot(slotIdx, date);
      out.push({ slotKey: `social:${ymdKey(ymd)}T${slotTime}`, slotIdx, slotTime, scheduledFor, format, topic });
    });
  }
  return out;
}

async function prepareSlot(slot) {
  if (await SocialPost.exists({ slotKey: slot.slotKey })) return null;
  const r = await drawPost({ format: slot.format, topic: slot.topic, now: slot.scheduledFor, slotTime: slot.slotTime });
  try {
    return await SocialPost.create({ slotKey: slot.slotKey, status: 'draft', scheduledFor: slot.scheduledFor, slotTime: slot.slotTime, ...fieldsFrom(r, slot.format) });
  } catch (err) {
    if (err.code === 11000) return null; // prepared meanwhile
    throw err;
  }
}

// Drafts for every slot in the next `hours`, so admins can review them.
async function prepareUpcoming({ hours = 30, now = new Date() } = {}) {
  const until = new Date(now.getTime() + hours * 36e5);
  const made = [];
  for (const slot of upcomingSlots({ days: 3, now }).filter((s) => s.scheduledFor <= until && s.scheduledFor - now > 5 * 6e4)) {
    try {
      if (await prepareSlot(slot)) made.push(slot.slotKey);
    } catch (err) {
      console.error(`[social] couldn't prepare ${slot.slotKey}: ${err.message}`);
    }
  }
  return made;
}

// Redraw a draft: another topic / format / look, keeping the words if asked.
async function redrawPost(row, { format, topic, template, keepWords = false, keepCaption = false } = {}) {
  const f = format || row.format;
  const same = f === row.format;
  const r = await drawPost({
    format: f,
    topic: topic || (same ? row.topic : undefined),
    template: template || 'auto',
    now: row.scheduledFor || new Date(),
    slotTime: row.slotTime,
    idea: keepWords && same && row.idea?.headline ? JSON.parse(JSON.stringify(row.idea)) : undefined,
    articleId: keepWords && same && row.article ? row.article : undefined,
  });
  const keep = keepCaption && row.captionEdited ? row.caption : null;
  Object.assign(row, fieldsFrom(r, f));
  if (keep) row.caption = keep;
  else row.captionEdited = false;
  return row;
}

// Prune saved pictures (≈0.5 MB each) after 30 days.
async function pruneOldImages(days = 30) {
  const before = new Date(Date.now() - days * 864e5);
  const res = await SocialPost.updateMany({ status: { $in: ['posted', 'failed', 'rejected'] }, renderedAt: { $lt: before } }, { $unset: { image: 1, renderedAt: 1 } });
  return res.modifiedCount;
}

// ── Publishing ──────────────────────────────────────────────────────
function platformsFor(row) {
  if (row.platforms?.length) return row.platforms;
  return ['facebook', ...(ig.isInstagramEnabled() ? ['instagram'] : [])];
}

async function publishFacebook(row) {
  if (!fb.isFacebookConfigured()) throw new Error('Facebook is not connected on the server (FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN)');
  const image = row.image || (await SocialPost.findById(row._id).select('+image').lean())?.image;
  if (!image) throw new Error('This post has no picture — redraw it first');
  const res = await fb.publishPhoto({ imageBuffer: Buffer.from(image.buffer || image), caption: row.caption });
  console.log(`[social] ${row.slotKey} → Facebook ${res.postUrl}`);
  return res;
}

// A failure is kept on row.instagram (the admin can retry) and never fails
// the Facebook post.
async function publishInstagram(row) {
  if (row.instagram?.status === 'posted') return row.instagram;
  const caption = ig.instagramCaption(row.caption);
  try {
    if (!ig.isInstagramEnabled()) throw new Error('Instagram is not set up on the server (INSTAGRAM_ENABLED / INSTAGRAM_ACCESS_TOKEN)');
    const { postId, postUrl } = await ig.publishInstagramPhoto({ imageUrl: ig.publicMediaUrl(row._id), caption });
    row.instagram = { status: 'posted', caption, postId, postUrl, postedAt: new Date() };
    console.log(`[social] ${row.slotKey} → Instagram ${postUrl}`);
  } catch (err) {
    row.instagram = { status: 'failed', caption, error: err.message };
    console.error(`[social] ${row.slotKey} Instagram failed: ${err.message}`);
  }
  await row.save();
  return row.instagram;
}

// Post a draft now. `row` must already be claimed (status "posting").
async function publishRow(row, by = 'schedule') {
  try {
    // A draft article post made before today's article was written moves to
    // the newest one, unless an admin edited the caption.
    const idx = dailySlots().indexOf(row.slotTime);
    if (idx >= 0 && row.format === 'tip' && planSlot(idx, row.scheduledFor).format === 'article' && !row.captionEdited) {
      const fresh = await pickArticle();
      if (fresh) await redrawPost(row, { format: 'article' });
    }
    const want = platformsFor(row);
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
    row.status = 'failed';
    row.error = err.message;
    await row.save();
    console.error(`[social] ${row.slotKey} failed: ${err.message}`);
    return { slotKey: row.slotKey, error: err.message };
  }
}

// Called at each slot time. slotKey makes it post at most once; a rejected
// draft is skipped.
async function runDailySlot(slotIdx, slotTime, now = new Date()) {
  if (!fb.isFacebookConfigured() && !ig.isInstagramEnabled()) return { skipped: 'no platform configured' };
  const ymd = lagosDate(now);
  const slotKey = `social:${ymdKey(ymd)}T${slotTime}`;
  const draft = await SocialPost.findOneAndUpdate({ slotKey, status: 'draft' }, { $set: { status: 'posting' } }, { new: true }).select('+image');
  if (draft) return publishRow(draft);

  const { format, topic } = planSlot(slotIdx, now);
  let row;
  try {
    row = await SocialPost.create({ slotKey, status: 'posting', format, topic, slotTime, scheduledFor: lagosInstant(ymd, slotTime) });
  } catch (err) {
    if (err.code === 11000) return { skipped: `already handled ${slotKey}` };
    throw err;
  }
  try {
    Object.assign(row, fieldsFrom(await drawPost({ format, topic, now, slotTime }), format));
  } catch (err) {
    Object.assign(row, { status: 'failed', error: err.message });
    await row.save();
    return { slotKey, error: err.message };
  }
  return publishRow(row);
}

// Reactions, comments and shares for the last two weeks of posts.
async function refreshEngagement({ days = 14 } = {}) {
  if (!fb.isFacebookConfigured()) return { skipped: 'Facebook not connected' };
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
  return { updated, needsPermission, followers };
}

// ── Scheduler ───────────────────────────────────────────────────────
// A one-minute tick: post any slot whose time has come (within 20 minutes,
// so a restart doesn't miss it), prepare drafts hourly, tidy up nightly.
let timer;
let lastPrepare = 0;
let lastNightly = '';
async function tick(now = new Date()) {
  const hhmm = lagosTime(now);
  const ymd = lagosDate(now);
  const slots = dailySlots();
  for (const [i, t] of slots.entries()) {
    const at = lagosInstant(ymd, t);
    if (now >= at && now - at < 20 * 6e4) {
      const exists = await SocialPost.exists({ slotKey: `social:${ymdKey(ymd)}T${t}`, status: { $ne: 'draft' } });
      if (!exists) {
        const res = await runDailySlot(i, t, now).catch((err) => ({ error: err.message }));
        console.log(`[social] slot ${t}:`, JSON.stringify(res));
      }
    }
  }
  if (Date.now() - lastPrepare > 60 * 6e4) {
    lastPrepare = Date.now();
    const made = await prepareUpcoming({ now }).catch((err) => (console.error('[social] prepare failed:', err.message), []));
    if (made.length) console.log(`[social] prepared drafts: ${made.join(', ')}`);
  }
  if (hhmm >= '03:00' && lastNightly !== ymdKey(ymd)) {
    lastNightly = ymdKey(ymd);
    await pruneOldImages().catch(() => {});
    await ig.refreshInstagramToken().catch((err) => console.error('[social] Instagram token refresh failed:', err.message));
    await refreshEngagement().catch(() => {});
  }
}

function startSocialScheduler() {
  if (timer) return;
  if (!isEnabled()) {
    console.log('📣 Social posts: DISABLED (SOCIAL_DAILY_POSTS_ENABLED != "true")');
    return;
  }
  console.log(`📣 Social posts: ENABLED (${dailySlots().join(', ')} Lagos)`);
  setTimeout(() => tick().catch((err) => console.error('[social] tick failed:', err.message)), 90_000);
  timer = setInterval(() => tick().catch((err) => console.error('[social] tick failed:', err.message)), 60_000);
}

module.exports = {
  FORMATS, PLATFORMS, TEMPLATES, isEnabled, dailySlots, planSlot, upcomingSlots, prepareSlot, prepareUpcoming,
  drawPost, fieldsFrom, redrawPost, publishRow, publishFacebook, publishInstagram, platformsFor, runDailySlot,
  refreshEngagement, pruneOldImages, startSocialScheduler,
};
