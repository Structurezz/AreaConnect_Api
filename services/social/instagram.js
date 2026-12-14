// Instagram publisher (content publishing API), ported from Greener Books.
// Each post can be cross-posted to the AreaConnector Instagram account.
//
// Instagram has its own token, separate from Facebook's:
//   - an Instagram-login token (starts "IG", from the app's "Instagram API
//     with Instagram Login" → Generate token) talks to graph.instagram.com.
//     It lasts 60 days; refreshInstagramToken() renews it weekly and keeps
//     the new one in AppConfig ("social.instagramToken").
//   - any other token (a System User token with instagram_content_publish)
//     talks to graph.facebook.com and needs INSTAGRAM_USER_ID.
//
// Instagram won't take an upload: it fetches the image from a public URL.
// publicMediaUrl() gives a signed link to /api/social/ig/…, which serves the
// post as JPEG (Instagram accepts only JPEG photos).
//
// Env vars:
//   INSTAGRAM_ENABLED       Optional. "false" switches Instagram off; on whenever a token is set
//   INSTAGRAM_ACCESS_TOKEN  The Instagram token (or INSTAGRAM_PAGE_ACCESS_TOKEN)
//   INSTAGRAM_USER_ID       The Instagram account id (optional with an "IG" token)
//   SOCIAL_MEDIA_SECRET     Optional. Signs the public media links (default JWT_SECRET)
//   PUBLIC_API_URL          Public base URL of this API, where Instagram fetches media

const crypto = require('crypto');
const mongoose = require('mongoose');
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const AppConfig = require('../../models/AppConfig');

const API_URL = (process.env.PUBLIC_API_URL || 'https://areaconnectapi-production.up.railway.app').replace(/\/+$/, '');
const SITE_TEXT = 'area-connector.com';
const VERSION = process.env.INSTAGRAM_GRAPH_VERSION || 'v21.0';
const TOKEN_KEY = 'social.instagramToken';

// INSTAGRAM_PAGE_ACCESS_TOKEN is accepted too (the name used in our .env).
const envToken = () => (process.env.INSTAGRAM_ACCESS_TOKEN || process.env.INSTAGRAM_PAGE_ACCESS_TOKEN || '').trim();
const isIgLogin = (t) => t.startsWith('IG');
const graphFor = (t) => `https://graph.${isIgLogin(t) ? 'instagram' : 'facebook'}.com/${VERSION}`;
const fingerprint = (t) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);

// Instagram works on its own: no Facebook Page is needed.
const isInstagramEnabled = () => process.env.INSTAGRAM_ENABLED !== 'false' && Boolean(envToken());

// The last refreshed token, unless the env token has been replaced since.
async function token() {
  const env = envToken();
  if (!env) throw new Error('INSTAGRAM_ACCESS_TOKEN is not set');
  if (!isIgLogin(env) || mongoose.connection.readyState !== 1) return env;
  const saved = (await AppConfig.findOne({ key: TOKEN_KEY }).lean())?.value;
  return saved?.from === fingerprint(env) && saved.token ? saved.token : env;
}

async function igFetch(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error || {};
    throw new Error(`Instagram ${res.status}: ${e.error_user_msg || e.message || 'unknown error'}${e.code ? ` (code ${e.code})` : ''}`);
  }
  return body;
}
const igGet = async (path, fields) => {
  const t = await token();
  return igFetch(`${graphFor(t)}/${path}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(t)}`);
};
const igPost = async (path, params) => {
  const t = await token();
  return igFetch(`${graphFor(t)}${path}`, { method: 'POST', body: new URLSearchParams({ ...params, access_token: t }) });
};

let userCache = null;
async function instagramUserId() {
  if (process.env.INSTAGRAM_USER_ID) return process.env.INSTAGRAM_USER_ID.trim();
  const env = envToken();
  if (!isIgLogin(env)) throw new Error('Set INSTAGRAM_USER_ID (the Instagram account id)');
  if (userCache?.from === env) return userCache.value;
  const me = await igGet('me', 'user_id,username');
  userCache = { from: env, value: me.user_id || me.id };
  return userCache.value;
}

// Instagram-login tokens last 60 days; renew when the saved one is a week old.
async function refreshInstagramToken({ force = false } = {}) {
  const env = envToken();
  if (!env || !isIgLogin(env)) return { skipped: 'not an Instagram-login token' };
  const saved = (await AppConfig.findOne({ key: TOKEN_KEY }).lean())?.value;
  const current = saved?.from === fingerprint(env) ? saved : null;
  if (!force && current?.refreshedAt && Date.now() - new Date(current.refreshedAt) < 7 * 864e5) return { skipped: 'refreshed recently' };
  const res = await igFetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(current?.token || env)}`);
  const value = { from: fingerprint(env), token: res.access_token, refreshedAt: new Date(), expiresAt: new Date(Date.now() + (res.expires_in || 0) * 1000) };
  await AppConfig.updateOne({ key: TOKEN_KEY }, { $set: { value } }, { upsert: true });
  return { refreshed: true, expiresAt: value.expiresAt };
}

async function checkInstagramConnection() {
  const id = await instagramUserId();
  const account = await igGet(id, 'id,username,name,followers_count,media_count');
  const limit = await igGet(`${id}/content_publishing_limit`, 'config,quota_usage').catch((err) => ({ error: err.message }));
  return { account, publishingLimit: limit.data?.[0] || limit, host: graphFor(envToken()) };
}

// ── Public media links ──────────────────────────────────────────────
const secret = () => process.env.SOCIAL_MEDIA_SECRET || process.env.JWT_SECRET || '';
const sign = (id, ext) => crypto.createHmac('sha256', secret()).update(`ig:${id}:${ext}`).digest('hex').slice(0, 32);

// ext: jpg (the picture, or a Reel's cover) or mp4 (the Reel).
function publicMediaUrl(id, ext = 'jpg') {
  if (!secret()) throw new Error('Set SOCIAL_MEDIA_SECRET (or JWT_SECRET) to sign Instagram media links');
  return `${API_URL}/api/social/ig/${id}/${sign(String(id), ext)}.${ext}`;
}

function verifyMediaSig(id, sig, ext = 'jpg') {
  if (!secret()) return false;
  const a = Buffer.from(String(sig || '')), b = Buffer.from(sign(String(id), ext));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function toJpeg(buffer, quality = 90) {
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return buffer;
  const png = PNG.sync.read(buffer);
  return Buffer.from(jpeg.encode({ data: png.data, width: png.width, height: png.height }, quality).data);
}

// ── Captions ────────────────────────────────────────────────────────
// Links aren't clickable on Instagram: drop them and point to the bio.
// Instagram allows 30 hashtags and 2,200 characters.
const IG_TAGS = ['#AreaConnector', '#Lagos', '#Naija', '#PropTech', '#SecurityTech', '#SmartEstate'];

function instagramCaption(caption = '') {
  let lines = String(caption)
    .replace(/\s*👉[^\n]*https?:\/\/\S+/g, '')
    .replace(/https?:\/\/(www\.)?area-connector\.com\S*/gi, SITE_TEXT)
    .replace(/https?:\/\/\S+/g, '')
    .split('\n').map((l) => l.replace(/\s+$/, ''));
  const tagLine = lines.findLastIndex((l) => /^#\S+(\s+#\S+)*\s*$/.test(l.trim()));
  const tags = tagLine >= 0 ? lines.splice(tagLine, 1)[0].trim().split(/\s+/) : [];
  for (const t of IG_TAGS) if (!tags.some((x) => x.toLowerCase() === t.toLowerCase())) tags.push(t);
  if (!lines.some((l) => /link in bio/i.test(l))) lines.push('', `🔗 Start your free trial at ${SITE_TEXT} (link in bio)`);
  const text = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n\n${tags.slice(0, 30).join(' ')}`;
  return text.length > 2200 ? `${text.slice(0, 2199)}…` : text;
}

// A container is made from the URL, Instagram fetches and processes it,
// then it's published. Photos take seconds; Reels a minute or two.
async function publishContainer(params, timeoutMs) {
  const userId = await instagramUserId();
  const { id } = await igPost(`/${userId}/media`, params);
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { status_code: code, status } = await igGet(id, 'status_code,status');
    if (code === 'FINISHED') break;
    if (code === 'ERROR' || code === 'EXPIRED') throw new Error(`Instagram couldn't process the media: ${status || code}`);
    if (Date.now() > until) throw new Error('Instagram is still processing the media — try again shortly');
    await new Promise((r) => setTimeout(r, 4000));
  }
  const { id: postId } = await igPost(`/${userId}/media_publish`, { creation_id: id });
  const { permalink } = await igGet(postId, 'permalink').catch(() => ({}));
  return { postId, postUrl: permalink || 'https://www.instagram.com/' };
}

const publishInstagramPhoto = ({ imageUrl, caption }) => publishContainer({ image_url: imageUrl, caption: caption || '' }, 60_000);

const publishInstagramReel = ({ videoUrl, coverUrl, caption }) => publishContainer({
  media_type: 'REELS', video_url: videoUrl, caption: caption || '', share_to_feed: 'true', ...(coverUrl ? { cover_url: coverUrl } : {}),
}, 5 * 60_000);

module.exports = {
  isInstagramEnabled, refreshInstagramToken, checkInstagramConnection, publicMediaUrl, verifyMediaSig, toJpeg,
  instagramCaption, publishInstagramPhoto, publishInstagramReel, igGet, igPost, instagramUserId,
};
