// Facebook Page publisher (Meta Graph API), ported from Greener Books. Posts
// to the AreaConnector Page as the Page itself.
//
// Token: create a System User in Meta Business Settings, assign it the
// AreaConnector Page and the Meta app, and generate a token with
// pages_manage_posts + pages_read_engagement (+ pages_read_user_content to
// read reactions and comments back). System User tokens don't expire.
//
// Env vars:
//   FACEBOOK_PAGE_ID            Numeric Page id (Page → About → Page transparency)
//   FACEBOOK_PAGE_ACCESS_TOKEN  The token above
//   FACEBOOK_GRAPH_VERSION      Optional. Default: v21.0

const GRAPH = `https://graph.facebook.com/${process.env.FACEBOOK_GRAPH_VERSION || 'v21.0'}`;

const isFacebookConfigured = () => Boolean(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN);

function config() {
  if (!isFacebookConfigured()) throw new Error('FACEBOOK_PAGE_ID and FACEBOOK_PAGE_ACCESS_TOKEN must be set');
  return { pageId: process.env.FACEBOOK_PAGE_ID.trim(), token: process.env.FACEBOOK_PAGE_ACCESS_TOKEN.trim() };
}

// Graph errors come back as { error: { message, code } }. Meta's message is
// usually specific ("(#200) Requires pages_manage_posts permission").
async function graphFetch(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.error) {
    const e = body.error || {};
    throw new Error(`Facebook ${res.status}: ${e.message || 'unknown error'}${e.code ? ` (code ${e.code})` : ''}`);
  }
  return body;
}

// If FACEBOOK_PAGE_ID isn't a Page the token manages (e.g. the Page's
// profile id was pasted) but it manages exactly one Page, post there.
let pageCache = null;
async function postingPage() {
  const { pageId, token } = config();
  if (pageCache?.source === `${pageId}|${token}`) return pageCache.value;
  let value = pageId;
  try {
    const pages = (await graphFetch(`${GRAPH}/me/accounts?fields=id,name&access_token=${encodeURIComponent(token)}`)).data || [];
    if (pages.length === 1 && pages[0].id !== pageId) {
      value = pages[0].id;
      console.warn(`[facebook] FACEBOOK_PAGE_ID ${pageId} isn't a Page this token manages — posting to "${pages[0].name}" (${value})`);
    }
  } catch { /* keep the configured id */ }
  pageCache = { source: `${pageId}|${token}`, value };
  return value;
}

// A System User token must be exchanged for a Page token to post as the
// Page; a Page token comes back unchanged.
let tokenCache = null;
async function pageToken() {
  const { token } = config();
  if (tokenCache?.source === token) return tokenCache.value;
  const pageId = await postingPage();
  const res = await graphFetch(`${GRAPH}/${pageId}?fields=access_token&access_token=${encodeURIComponent(token)}`).catch(() => ({}));
  tokenCache = { source: token, value: res.access_token || token };
  return tokenCache.value;
}

async function publishPhoto({ imageBuffer, caption }) {
  const pageId = await postingPage();
  const form = new FormData();
  form.append('caption', caption || '');
  form.append('access_token', await pageToken());
  form.append('source', new Blob([imageBuffer], { type: 'image/png' }), 'post.png');
  const res = await graphFetch(`${GRAPH}/${pageId}/photos`, { method: 'POST', body: form });
  const postId = res.post_id || res.id;
  return { postId, postUrl: `https://www.facebook.com/${postId}` };
}

// Reels: three-phase upload (start → binary to rupload → finish). The file
// only has to exist here; no public URL needed.
async function publishReel({ videoBuffer, description }) {
  const pageId = await postingPage();
  const token = await pageToken();
  const post = (params) => graphFetch(`${GRAPH}/${pageId}/video_reels`, { method: 'POST', body: new URLSearchParams({ ...params, access_token: token }) });
  const { video_id: videoId } = await post({ upload_phase: 'start' });
  await graphFetch(`https://rupload.facebook.com/video-upload/${process.env.FACEBOOK_GRAPH_VERSION || 'v21.0'}/${videoId}`, {
    method: 'POST',
    headers: { Authorization: `OAuth ${token}`, offset: '0', file_size: String(videoBuffer.length) },
    body: videoBuffer,
  });
  await post({ upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: description || '' });
  return { postId: videoId, postUrl: `https://www.facebook.com/reel/${videoId}` };
}

// Change the text of a post already on the Page.
async function updatePostMessage(postId, message) {
  const form = new URLSearchParams({ message: message || '', access_token: await pageToken() });
  await graphFetch(`${GRAPH}/${postId}`, { method: 'POST', body: form });
}

async function graphGet(path, fields) {
  return graphFetch(`${GRAPH}/${path}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(await pageToken())}`);
}

async function graphPost(path, params) {
  return graphFetch(`${GRAPH}/${path}`, { method: 'POST', body: new URLSearchParams({ ...params, access_token: await pageToken() }) });
}

async function pageFollowers() {
  const res = await graphGet(await postingPage(), 'followers_count,fan_count');
  return res.followers_count ?? res.fan_count ?? null;
}

// Without pages_read_user_content Meta says so by name: reported as
// needsPermission rather than thrown.
async function postEngagement(postId) {
  const single = !String(postId).includes('_'); // photo id, not a feed post id
  try {
    const res = single
      ? await graphGet(postId, 'likes.summary(total_count),comments.summary(total_count)')
      : await graphGet(postId, 'reactions.summary(total_count),comments.summary(total_count),shares');
    return {
      reactions: (single ? res.likes : res.reactions)?.summary?.total_count ?? 0,
      comments: res.comments?.summary?.total_count ?? 0,
      shares: res.shares?.count ?? 0,
    };
  } catch (err) {
    if (/pages_read_user_content|read_insights/i.test(err.message)) return { needsPermission: true, error: err.message };
    throw err;
  }
}

// For scripts/socialDaily.js check: the Page, what the token may do.
async function checkFacebookConnection() {
  const { pageId, token } = config();
  const page = await graphFetch(`${GRAPH}/${pageId}?fields=id,name,link&access_token=${encodeURIComponent(token)}`);
  const debug = await graphFetch(`${GRAPH}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`).catch(() => null);
  const accounts = await graphFetch(`${GRAPH}/me/accounts?fields=id,name&access_token=${encodeURIComponent(token)}`).catch(() => null);
  return { page, managedPages: accounts?.data || [], scopes: debug?.data?.scopes || [] };
}

module.exports = { isFacebookConfigured, publishPhoto, publishReel, updatePostMessage, pageFollowers, postEngagement, checkFacebookConnection, graphGet, graphPost, postingPage };
