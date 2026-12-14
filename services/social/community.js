// Comments on our Instagram and Facebook posts: find the new ones nobody
// has answered, and reply as the brand. Used by Ada (services/team) and by
// admin → AI team → Comments.
//
// Instagram needs instagram_business_manage_comments (Instagram login) or
// instagram_manage_comments; Facebook needs pages_read_user_content and
// pages_manage_engagement. Without them, fetchNew() says so instead of
// failing.

const SocialPost = require('../../models/SocialPost');
const SocialComment = require('../../models/SocialComment');
const ig = require('./instagram');
const fb = require('./facebook');

// A deleted post answers "does not exist, cannot be loaded due to missing
// permissions" (code 100): that's not a permission problem, just skip it.
const PERMISSION_RE = /\(#10\)|\(#200\)|code (10|200|190)\)|requires? (the )?\w*(manage_comments|pages_read_user_content|pages_manage_engagement)|OAuth/i;
const isGone = (msg) => /code 100\)|does not exist/i.test(msg);

let igMe = null;
async function myInstagramName() {
  if (igMe) return igMe;
  const id = await ig.instagramUserId();
  igMe = (await ig.igGet(id, 'username').catch(() => ({}))).username || '';
  return igMe;
}

// New, unanswered comments on posts from the last `days` days.
// Returns { items: [{ platform, commentId, post, postUrl, from, text, at }], needsPermission: [platform] }.
async function fetchNew({ days = 10, limit = 30 } = {}) {
  const since = new Date(Date.now() - days * 864e5);
  const rows = await SocialPost.find({ status: 'posted', postedAt: { $gte: since } }).select('postId postUrl instagram caption').sort({ postedAt: -1 }).limit(40).lean();
  const items = [];
  const needsPermission = new Set();

  if (ig.isInstagramEnabled()) {
    const me = (await myInstagramName().catch(() => '')).toLowerCase();
    for (const r of rows.filter((x) => x.instagram?.postId)) {
      try {
        const res = await ig.igGet(`${r.instagram.postId}/comments`, 'id,text,username,timestamp,replies{username}');
        for (const c of res.data || []) {
          if (String(c.username || '').toLowerCase() === me) continue;
          if ((c.replies?.data || []).some((x) => String(x.username || '').toLowerCase() === me)) continue;
          items.push({ platform: 'instagram', commentId: c.id, post: r._id, postUrl: r.instagram.postUrl, from: c.username ? `@${c.username}` : 'someone', text: c.text || '', at: c.timestamp ? new Date(c.timestamp) : new Date() });
        }
      } catch (err) {
        if (isGone(err.message)) continue;
        if (PERMISSION_RE.test(err.message)) { needsPermission.add('instagram'); break; }
        console.warn('[community] instagram comments', err.message);
      }
    }
  }

  if (fb.isFacebookConfigured()) {
    const pageId = String(await fb.postingPage().catch(() => ''));
    for (const r of rows.filter((x) => x.postId)) {
      try {
        const res = await fb.graphGet(`${r.postId}/comments`, 'id,message,from,created_time,comments{from}');
        for (const c of res.data || []) {
          if (String(c.from?.id) === pageId) continue;
          if ((c.comments?.data || []).some((x) => String(x.from?.id) === pageId)) continue;
          items.push({ platform: 'facebook', commentId: c.id, post: r._id, postUrl: r.postUrl, from: c.from?.name || 'someone', text: c.message || '', at: c.created_time ? new Date(c.created_time) : new Date() });
        }
      } catch (err) {
        if (isGone(err.message)) continue;
        if (PERMISSION_RE.test(err.message)) { needsPermission.add('facebook'); break; }
        console.warn('[community] facebook comments', err.message);
      }
    }
  }

  // Only ones we haven't handled already.
  const known = new Set((await SocialComment.find({ commentId: { $in: items.map((i) => i.commentId) } }).select('commentId').lean()).map((c) => c.commentId));
  return { items: items.filter((i) => !known.has(i.commentId) && i.text.trim()).sort((a, b) => a.at - b.at).slice(0, limit), needsPermission: [...needsPermission] };
}

async function sendReply(platform, commentId, message) {
  if (platform === 'instagram') return ig.igPost(`/${commentId}/replies`, { message });
  return fb.graphPost(`${commentId}/comments`, { message });
}

// Reply to a stored comment and record it.
async function replyTo(doc, message, by = 'ada') {
  try {
    await sendReply(doc.platform, doc.commentId, message);
    Object.assign(doc, { status: 'replied', reply: message, repliedAt: new Date(), repliedBy: by, why: '' });
  } catch (err) {
    Object.assign(doc, { status: 'failed', reply: message, why: err.message.slice(0, 300) });
  }
  await doc.save();
  return doc;
}

module.exports = { fetchNew, replyTo, sendReply, PERMISSION_RE };
