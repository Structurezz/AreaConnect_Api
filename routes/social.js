// Admin Social page (super admins): upcoming Facebook / Instagram posts
// (drafts prepared ahead by the scheduler), their pictures, Reels and
// captions, and actions — edit the caption, change the design (colours,
// layout, phone screen, text), image or Reel, reject, or post now. Posted captions can be edited too (the change is pushed to Facebook).
const express = require('express');
const mongoose = require('mongoose');
const SocialPost = require('../models/SocialPost');
const { authenticate, authorize } = require('../middleware/auth');
const P = require('../services/social/publisher');
const { topicsFor } = require('../services/social/content');
const { isFacebookConfigured, updatePostMessage } = require('../services/social/facebook');
const { isInstagramEnabled, verifyMediaSig, toJpeg } = require('../services/social/instagram');
const { suggestCaptions, CAPTION_PRESETS, isAiConfigured } = require('../services/social/ai');
const { rendererStatus, studioUrl, STUDIO_URL, prepareImage } = require('../services/social/studio');
const multer = require('multer');
const D = require('../services/social/designs');
const media = require('../services/social/media');

const router = express.Router();

// Instagram fetches post images from here (it won't take an upload). No
// login: the link is signed per post, so only posts we've handed to
// Instagram can be fetched. Served as JPEG, the only photo type it accepts.
router.get('/ig/:id/:file', async (req, res) => {
  try {
    const [sig, ext] = String(req.params.file).split('.');
    if (!['jpg', 'mp4'].includes(ext) || !mongoose.isValidObjectId(req.params.id) || !verifyMediaSig(req.params.id, sig, ext)) return res.status(404).end();
    const row = await SocialPost.findById(req.params.id).select('+image').lean();
    if (!row) return res.status(404).end();
    if (ext === 'mp4') {
      // Instagram's fetcher wants a length (and may ask for ranges).
      const info = row.media?.videoId && await media.stat(row.media.videoId);
      if (!info) return res.status(404).end();
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || '');
      res.set({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' });
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, info.length - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), info.length - 1) : info.length - 1;
        if (start >= info.length || start > end) return res.status(416).set('Content-Range', `bytes */${info.length}`).end();
        res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${info.length}`, 'Content-Length': String(end - start + 1) });
        return media.streamFile(row.media.videoId, { start, end: end + 1 }).on('error', () => res.end()).pipe(res);
      }
      res.set('Content-Length', String(info.length));
      return media.streamFile(row.media.videoId).on('error', () => res.end()).pipe(res);
    }
    // A Reel's cover is its poster frame; otherwise the picture.
    if (row.postAs === 'video' && row.media?.posterId) {
      const info = await media.stat(row.media.posterId);
      if (!info) return res.status(404).end();
      res.set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(info.length), 'Cache-Control': 'public, max-age=3600' });
      return media.streamFile(row.media.posterId).on('error', () => res.end()).pipe(res);
    }
    if (!row.image) return res.status(404).end();
    const jpg = toJpeg(Buffer.from(row.image.buffer || row.image));
    res.set({ 'Content-Type': 'image/jpeg', 'Content-Length': String(jpg.length), 'Cache-Control': 'public, max-age=3600' }).end(jpg);
  } catch (err) {
    console.error('[social] ig media', err.message);
    res.status(500).end();
  }
});

// Public: area-connector.com/links, the Instagram link-in-bio page. The
// latest posts, each pointing at the page it's about, tagged so admin →
// Visitor insights shows what Instagram brings in.
const LINK_FOR = {
  sector: { estate: '/estates', university: '/universities', school: '/schools', hotel: '/hotels', industrial: '/industries', hospital: '/hospitals' },
  format: { feature: '/features', steps: '/get-started', journey: '/features', pricing: '/pricing', tip: '/blog', fun: '/' },
};
const firstLine = (t = '') => String(t).split('\n').map((l) => l.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/https?:\/\/\S+|#\S+/g, '').trim()).find((l) => l.length > 8) || '';
let linksCache = { at: 0, body: null };
router.get('/links', async (req, res) => {
  try {
    if (!linksCache.body || Date.now() - linksCache.at > 5 * 6e4) {
      const { publicMediaUrl } = require('../services/social/instagram');
      const rows = await SocialPost.find({ status: 'posted', $or: [{ 'instagram.status': 'posted' }, { postId: { $exists: true } }] })
        .sort({ postedAt: -1 }).limit(12).select('format topic postAs caption idea.headline spec.article.title postedAt instagram.postUrl').lean();
      const posts = rows.map((r) => {
        const href = r.format === 'article' ? `/blog/${r.topic}` : r.format === 'sector' ? (LINK_FOR.sector[r.topic] || '/estates') : (LINK_FOR.format[r.format] || '/');
        let image = null;
        try { image = publicMediaUrl(r._id, 'jpg'); } catch { /* no signing secret */ }
        return {
          id: String(r._id), at: r.postedAt, format: r.format, video: r.postAs === 'video',
          title: (r.spec?.article?.title || r.idea?.headline || firstLine(r.caption)).slice(0, 110),
          href, image, instagram: r.instagram?.postUrl || null,
          cta: r.format === 'article' ? 'Read the guide' : r.format === 'pricing' ? 'See pricing' : r.format === 'fun' ? 'Join the conversation' : r.format === 'tip' ? 'More tips' : 'Learn more',
        };
      });
      const seen = new Set();
      linksCache = { at: Date.now(), body: { posts: posts.filter((p) => p.title && !seen.has(p.title) && seen.add(p.title)).slice(0, 9) } };
    }
    res.set('Cache-Control', 'public, max-age=120').json(linksCache.body);
  } catch (err) { res.status(500).json({ message: err.message }); }
});

router.use(authenticate, authorize('super_admin'));

const who = (req) => req.user?.email || 'admin';
const fail = (res, err, status = 500) => {
  if (status === 500) console.error('[social]', err.message);
  res.status(status).json({ message: err.message || 'Something went wrong' });
};
const EDITABLE = ['draft', 'rejected', 'failed'];

async function findPost(req, res, { image = false } = {}) {
  if (!mongoose.isValidObjectId(req.params.id)) { res.status(404).json({ message: 'Post not found' }); return null; }
  const q = SocialPost.findById(req.params.id);
  const row = await (image ? q.select('+image') : q);
  if (!row) res.status(404).json({ message: 'Post not found' });
  return row;
}

// Rows go out without the image bytes; hasImage + renderedAt let the admin
// fetch (and cache) the picture separately.
function shape(row) {
  const o = row.toObject ? row.toObject() : { ...row };
  delete o.image;
  return {
    ...o,
    hasImage: Boolean(o.renderedAt) && o.renderStatus !== 'pending',
    hasVideo: Boolean(o.media?.videoId),
    previewUrl: o.spec ? studioUrl(o.spec) : null,
    platforms: P.platformsFor(o),
  };
}

router.get('/options', async (req, res) => {
  await P.loadSettings().catch(() => {});
  res.json({
    postedToday: await P.postedToday().catch(() => 0),
    enabled: P.isEnabled(),
    facebookConfigured: isFacebookConfigured(),
    instagramEnabled: isInstagramEnabled(),
    aiConfigured: isAiConfigured(),
    renderer: rendererStatus(),
    studioUrl: STUDIO_URL,
    defaultPlatforms: P.platformsFor({}),
    slots: P.dailySlots(),
    plan: P.activePlan().map(({ time, kind }) => ({ time, kind })),
    postsPerDay: P.getPostsPerDay(),
    minPerDay: P.MIN_PER_DAY,
    // The guard's live rules (AppConfig 'social.rules'); maxSlots is the
    // most daily slots the plan has (the settings picker's upper bound).
    ...await P.loadRules().then((r) => ({ maxPerDay: r.maxPerDay, minGapHours: r.minGapHours, quiet: r.quiet, rules: { ...r, text: P.describeRules(r) } })).catch(() => ({ maxPerDay: P.MAX_PER_DAY, minGapHours: P.MIN_GAP_HOURS, quiet: P.QUIET })),
    maxSlots: P.MAX_PER_DAY,
    pause: await P.getPause().catch(() => null),
    guard: await P.postingGuard().catch(() => null),
    formats: P.FORMATS,
    topics: Object.fromEntries(P.FORMATS.map((f) => [f, topicsFor(f)])),
    themes: P.THEMES,
    layouts: P.LAYOUTS,
    sizes: P.SIZES,
    swatches: D.SWATCHES,
    phones: D.PHONES,
    presets: CAPTION_PRESETS.map(({ key, label }) => ({ key, label })),
  });
});

// Resume posting after an automatic pause (once the account is cleared).
router.post('/resume', async (req, res) => {
  try {
    await P.resumePosting(who(req));
    res.json({ pause: await P.getPause(), guard: await P.postingGuard() });
  } catch (err) {
    fail(res, err);
  }
});

// How many posts a day (2–4). Drafts at times the new plan doesn't have
// are tidied on the next prepare; untouched ones are redrawn for new slots.
router.patch('/settings', async (req, res) => {
  try {
    const n = Number(req.body?.postsPerDay);
    if (!(n >= P.MIN_PER_DAY && n <= P.MAX_PER_DAY)) return res.status(400).json({ message: `Choose between ${P.MIN_PER_DAY} and ${P.MAX_PER_DAY} posts a day` });
    const postsPerDay = await P.setPostsPerDay(n);
    P.prepareUpcoming().catch((err) => console.error('[social] prepare after settings', err.message));
    res.json({ postsPerDay, slots: P.dailySlots(), plan: P.activePlan().map(({ time, kind }) => ({ time, kind })) });
  } catch (err) {
    fail(res, err);
  }
});

// The next few days of slots, each with its draft if prepared, plus one-off
// drafts not yet posted.
router.get('/upcoming', async (req, res) => {
  try {
    await P.loadSettings().catch(() => {});
    const days = Math.min(7, Math.max(1, Number(req.query.days) || 3));
    const slots = P.upcomingSlots({ days });
    const [rows, oneOffs] = await Promise.all([
      SocialPost.find({ slotKey: { $in: slots.map((s) => s.slotKey) } }).lean(),
      SocialPost.find({ slotKey: /^social:manual:/, status: { $in: ['draft', 'posting', 'failed'] } }).sort({ createdAt: -1 }).lean(),
    ]);
    const byKey = new Map(rows.map((r) => [r.slotKey, r]));
    const items = slots.map((s) => (byKey.has(s.slotKey) ? shape(byKey.get(s.slotKey)) : { ...s, status: 'planned', hasImage: false }));
    res.set('Cache-Control', 'no-store').json({ items, oneOffs: oneOffs.map(shape) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/history', async (req, res) => {
  try {
    const rows = await SocialPost.find({
      status: { $in: ['posted', 'failed', 'rejected'] },
      $or: [{ scheduledFor: { $lte: new Date() } }, { scheduledFor: null }, { status: 'posted' }],
    }).sort({ postedAt: -1, scheduledFor: -1, createdAt: -1 }).limit(Math.min(100, Number(req.query.limit) || 40)).lean();
    res.set('Cache-Control', 'no-store').json({ items: rows.map(shape) });
  } catch (err) {
    fail(res, err);
  }
});

// Read reactions / comments / shares back from Facebook now (also nightly).
router.post('/stats/refresh', async (req, res) => {
  try {
    res.json(await P.refreshEngagement());
  } catch (err) {
    fail(res, err);
  }
});

// Draw the draft for one upcoming slot now (otherwise the hourly tick does).
router.post('/prepare', async (req, res) => {
  try {
    const slot = P.upcomingSlots({ days: 7 }).find((s) => s.slotKey === req.body?.slotKey);
    if (!slot) return res.status(404).json({ message: 'That slot is not upcoming' });
    await P.prepareSlot(slot);
    res.json({ post: shape(await SocialPost.findOne({ slotKey: slot.slotKey })) });
  } catch (err) {
    fail(res, err);
  }
});

// A one-off post outside the schedule (drafted; post it with /publish).
router.post('/posts', async (req, res) => {
  try {
    const { format = 'feature', topic, design = {}, postAs = 'image' } = req.body || {};
    if (!P.FORMATS.includes(format)) return res.status(400).json({ message: 'Unknown format' });
    const r = await P.composePost({ format, topic, design });
    const row = await SocialPost.create({
      slotKey: `social:manual:${new mongoose.Types.ObjectId()}`, status: 'draft', editedBy: who(req),
      postAs: postAs === 'video' ? 'video' : 'image', design: P.clean(design), ...P.fieldsFrom(r),
    });
    P.renderLater(row);
    res.status(201).json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

// One post, for polling while it's being drawn.
// The admin's own picture or video, with their own caption. A picture is
// fitted to Instagram's shapes; a video is re-encoded to the Reel spec in
// the background (renderStatus tracks it).
const uploadFile = multer({ storage: multer.memoryStorage(), limits: { fileSize: 150 * 1024 * 1024, files: 1 } });
router.post('/posts/upload', (req, res, next) => uploadFile.single('file')(req, res, (err) => (err ? res.status(400).json({ message: err.code === 'LIMIT_FILE_SIZE' ? 'That file is too big (150 MB max)' : err.message }) : next())), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ message: 'Choose a picture or video' });
    const video = /^video\//.test(file.mimetype);
    if (!video && !/^image\/(jpeg|png|webp)$/.test(file.mimetype)) return res.status(400).json({ message: 'Use a JPEG, PNG or WebP picture, or an MP4 / MOV video' });
    const caption = String(req.body?.caption || '').trim().slice(0, 2200);
    if (!caption) return res.status(400).json({ message: 'Write a caption' });
    let platforms = [];
    try { platforms = JSON.parse(req.body?.platforms || '[]'); } catch { /* default */ }
    platforms = P.PLATFORMS.filter((p) => platforms.includes(p));
    const scheduledFor = req.body?.scheduledFor ? new Date(req.body.scheduledFor) : null;
    if (scheduledFor && (Number.isNaN(+scheduledFor) || scheduledFor < new Date())) return res.status(400).json({ message: 'Pick a time in the future' });
    const id = new mongoose.Types.ObjectId();
    const base = {
      _id: id, slotKey: `social:manual:${id}`, status: 'draft', format: 'upload', topic: file.originalname.slice(0, 80),
      caption, captionEdited: true, editedBy: who(req), postAs: video ? 'video' : 'image',
      ...(platforms.length ? { platforms } : {}), ...(scheduledFor ? { scheduledFor } : {}),
      uploaded: { name: file.originalname.slice(0, 200), contentType: file.mimetype, size: file.size },
    };
    let row;
    if (video) {
      base.uploaded.rawId = await media.saveFile(file.buffer, file.originalname, file.mimetype);
      row = await SocialPost.create({ ...base, renderStatus: 'pending' });
      P.renderLater(row);
    } else {
      const image = await prepareImage(file.buffer);
      row = await SocialPost.create({ ...base, image, renderStatus: 'done', renderedAt: new Date() });
    }
    res.status(201).json({ post: shape(row) });
  } catch (err) {
    fail(res, err, /picture|video|file/i.test(err.message) ? 400 : 500);
  }
});

router.get('/posts/:id', async (req, res) => {
  try {
    const row = await findPost(req, res);
    if (row) res.set('Cache-Control', 'no-store').json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/posts/:id/video', async (req, res) => {
  try {
    const row = await findPost(req, res);
    if (!row) return;
    if (!row.media?.videoId) return res.status(404).json({ message: 'No video yet' });
    res.set({ 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=86400' });
    media.streamFile(row.media.videoId).on('error', () => res.status(404).end()).pipe(res);
  } catch (err) {
    fail(res, err);
  }
});

router.get('/posts/:id/image', async (req, res) => {
  try {
    const row = await findPost(req, res, { image: true });
    if (!row) return;
    if (!row.image) return res.status(404).json({ message: 'No image yet' });
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' }).send(row.image);
  } catch (err) {
    fail(res, err);
  }
});

// Override the caption. On a posted post the change goes to Facebook.
router.patch('/posts/:id', async (req, res) => {
  try {
    const caption = String(req.body?.caption ?? '').trim();
    if (!caption) return res.status(400).json({ message: 'Caption cannot be empty' });
    if (caption.length > 5000) return res.status(400).json({ message: 'Caption is too long' });
    const row = await findPost(req, res);
    if (!row) return;
    if (row.status === 'posted') {
      if (!row.postId) return res.status(409).json({ message: "This post isn't on Facebook, and Instagram captions can't be changed after posting" });
      await updatePostMessage(row.postId, caption);
    } else if (!EDITABLE.includes(row.status)) {
      return res.status(409).json({ message: `Can't edit a post that is ${row.status}` });
    }
    Object.assign(row, { caption, captionEdited: true, editedBy: who(req) });
    await row.save();
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

// Redraw: another topic, format or look; keepWords keeps the tip / fun idea
// or the article.
router.post('/posts/:id/redraw', async (req, res) => {
  try {
    const row = await findPost(req, res);
    if (!row) return;
    if (!EDITABLE.includes(row.status)) return res.status(409).json({ message: `Can't change a post that is ${row.status}` });
    // design: the admin's overrides (colours, theme, layout, phone, text…).
    // keepWords (default true) keeps a tip / fun idea or the article.
    if (row.format === 'upload') {
      // Your own upload can't be redesigned; this just processes it again.
      row.renderStatus = 'pending';
      await row.save();
      P.renderLater(row);
      return res.json({ post: shape(row) });
    }
    const { format, topic, design, postAs, keepWords = true, resetDesign = false } = req.body || {};
    if (format && !P.FORMATS.includes(format)) return res.status(400).json({ message: 'Unknown format' });
    if (postAs && !['image', 'video'].includes(postAs)) return res.status(400).json({ message: 'postAs must be image or video' });
    await P.redrawPost(row, { format, topic, design, postAs, keepWords: Boolean(keepWords), resetDesign: Boolean(resetDesign) });
    row.editedBy = who(req);
    await row.save();
    P.renderLater(row);
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/posts/:id/reject', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Post not found' });
    const row = await SocialPost.findOneAndUpdate(
      { _id: req.params.id, status: { $in: ['draft', 'failed'] } },
      { $set: { status: 'rejected', rejectedBy: who(req) } }, { new: true },
    );
    if (!row) return res.status(409).json({ message: 'Only drafts can be rejected' });
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

// Back to draft: un-reject, or retry a failed post on its slot.
router.post('/posts/:id/restore', async (req, res) => {
  try {
    const row = await findPost(req, res);
    if (!row) return;
    if (!['rejected', 'failed'].includes(row.status)) return res.status(409).json({ message: 'Only rejected or failed posts can be restored' });
    if (row.slotTime && row.scheduledFor && row.scheduledFor <= new Date()) return res.status(409).json({ message: 'Its time has passed — use Post now instead' });
    Object.assign(row, { status: 'draft', rejectedBy: undefined, error: undefined });
    await row.save();
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/posts/:id/platforms', async (req, res) => {
  try {
    const platforms = [...new Set(Array.isArray(req.body?.platforms) ? req.body.platforms : [])];
    if (!platforms.length || platforms.some((p) => !P.PLATFORMS.includes(p))) return res.status(400).json({ message: 'Pick Facebook, Instagram or both' });
    const row = await findPost(req, res);
    if (!row) return;
    if (!EDITABLE.includes(row.status)) return res.status(409).json({ message: `Can't change a post that is ${row.status}` });
    Object.assign(row, { platforms: P.PLATFORMS.filter((p) => platforms.includes(p)), editedBy: who(req) });
    await row.save();
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

// Send a posted post to a platform it hasn't reached yet (after a failure,
// or one it wasn't chosen for).
router.post('/posts/:id/send/:platform', async (req, res) => {
  try {
    const { platform } = req.params;
    if (!P.PLATFORMS.includes(platform)) return res.status(404).json({ message: 'Unknown platform' });
    if (platform === 'instagram' && !isInstagramEnabled()) return res.status(400).json({ message: 'Instagram is not set up on the server (INSTAGRAM_ACCESS_TOKEN)' });
    if (platform === 'facebook' && !isFacebookConfigured()) return res.status(400).json({ message: 'Facebook is not connected on the server' });
    const row = await findPost(req, res, { image: true });
    if (!row) return;
    if (row.status !== 'posted') return res.status(409).json({ message: 'Use Post now for a post that has not gone out yet' });
    if (platform === 'facebook' ? row.postId : row.instagram?.status === 'posted') return res.status(409).json({ message: 'Already posted there' });
    const current = P.platformsFor(row);
    if (!current.includes(platform)) row.platforms = P.PLATFORMS.filter((p) => p === platform || current.includes(p));
    if (platform === 'instagram') {
      const g = await P.postingGuard();
      if (!g.ok) return res.status(409).json({ message: g.why, until: g.until });
      const result = await P.publishInstagram(row);
      if (result.status !== 'posted') return res.status(502).json({ message: result.error, post: shape(row) });
    } else {
      try {
        Object.assign(row, await P.publishFacebook(row), { error: undefined });
      } catch (err) {
        row.error = err.message;
        await row.save();
        return res.status(502).json({ message: err.message, post: shape(row) });
      }
      await row.save();
    }
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

// Post now, to the platforms chosen for it. A scheduled slot is then used up.
router.post('/posts/:id/publish', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Post not found' });
    const g = await P.postingGuard();
    if (!g.ok) return res.status(409).json({ message: g.why, until: g.until });
    const peek = (await SocialPost.findById(req.params.id).select('platforms renderStatus').lean()) || {};
    if (['pending', 'rendering'].includes(peek.renderStatus)) return res.status(409).json({ message: 'Still drawing this post — try again when the picture is ready' });
    const want = P.platformsFor(peek);
    if (!want.length) return res.status(400).json({ message: 'No platform is set up — add the Instagram (or Facebook) token on the server' });
    if (want.includes('facebook') && !isFacebookConfigured()) return res.status(400).json({ message: 'Facebook is not connected on the server (FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN)' });
    if (want.includes('instagram') && !isInstagramEnabled()) return res.status(400).json({ message: 'Instagram is not set up on the server (INSTAGRAM_ACCESS_TOKEN)' });
    const row = await SocialPost.findOneAndUpdate({ _id: req.params.id, status: { $in: EDITABLE } }, { $set: { status: 'posting' } }, { new: true }).select('+image');
    if (!row) return res.status(409).json({ message: 'This post is already posted or being posted' });
    const result = await P.publishRow(row, who(req));
    if (result.error) return res.status(502).json({ message: result.error, post: shape(row) });
    res.json({ post: shape(row) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/posts/:id/ai', async (req, res) => {
  try {
    const row = await findPost(req, res);
    if (!row) return;
    const preset = CAPTION_PRESETS.find((p) => p.key === req.body?.preset);
    const instruction = [preset?.prompt, String(req.body?.instruction || '').slice(0, 500)].filter(Boolean).join(' ');
    const captions = await suggestCaptions({ caption: String(req.body?.caption || row.caption || ''), instruction });
    res.json({ captions });
  } catch (err) {
    fail(res, err, /GEMINI|link|too long/.test(err.message) ? 422 : 500);
  }
});

module.exports = router;
