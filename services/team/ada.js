// Ada's hands on Instagram and Facebook (the jobs live in agents.js):
//   socialPost   an extra post, never a repeat of the last week's topics,
//                posted straight away on autopilot after Funmi reads it
//   trendPost    finds what Nigeria (Lagos especially) is talking about
//                today and joins in with an on-brand post
//   community    answers new comments as the brand, flags possible buyers
//                to Tunde, holds anything touchy for Michael
//   dedupeDrafts clears repeated drafts out of the queue
// On autopilot (the default) Ada posts and replies herself; with it off
// everything waits in admin → AI team.

const mongoose = require('mongoose');
const SocialPost = require('../../models/SocialPost');
const SocialComment = require('../../models/SocialComment');
const AppConfig = require('../../models/AppConfig');
const { think, isAiConfigured, COMPANY } = require('./brain');
const { similarity, closest } = require('./similar');

const DAY = 864e5;
const P = () => require('../social/publisher');
const C = () => require('../social/content');
const auto = (ctx) => ctx.settings?.autopilot?.ada !== false;

// What went out or is queued recently, to avoid saying it again.
async function recentPosts(days = 7) {
  return SocialPost.find({ createdAt: { $gte: new Date(Date.now() - days * DAY) }, status: { $ne: 'rejected' } })
    .select('format topic postAs caption idea.headline status createdAt').lean();
}
const label = (r) => `${r.format}:${r.topic || ''} ${r.idea?.headline || ''}`;

// A free-text topic ("WhatsApp visitor passes with QR") → the nearest real
// feature/sector key, avoiding ones used in the last week.
function pickTopic(format, wanted, recent) {
  const list = format === 'feature' ? C().FEATURES : format === 'sector' ? C().SECTORS : null;
  if (!list) return wanted || undefined;
  const used = new Set(recent.filter((r) => r.format === format).map((r) => r.topic));
  const scored = list.map((x) => ({ key: x.key, score: wanted ? similarity(wanted, `${x.key.replace(/-/g, ' ')} ${x.label}`) : 0 }));
  const exact = list.find((x) => x.key === wanted);
  if (exact && !used.has(exact.key)) return exact.key;
  const fresh = scored.filter((x) => !used.has(x.key)).sort((a, b) => b.score - a.score);
  return fresh[0]?.key || null; // null: every one was used this week
}

// Post a draft now if we can; else it stays a draft for Michael.
async function publishNow(row) {
  const pub = P();
  if (!pub.anyPlatform()) return { posted: false, why: 'no Instagram or Facebook connection on the server' };
  if (await pub.postedToday() >= pub.MAX_PER_DAY) return { posted: false, why: `already ${pub.MAX_PER_DAY} posts today` };
  const claimed = await SocialPost.findOneAndUpdate({ _id: row._id, status: 'draft' }, { $set: { status: 'posting' } }, { new: true }).select('+image');
  if (!claimed) return { posted: false, why: 'someone already handled it' };
  const res = await pub.publishRow(claimed, 'Ada (AI team)');
  return res.error ? { posted: false, why: res.error } : { posted: true, url: res.instagram && /^https?:/.test(res.instagram) ? res.instagram : res.postUrl };
}

// Create the row, let Funmi read the caption, then post (autopilot) or draft.
async function finishPost(ctx, composed, { postAs = 'image', what }) {
  const pub = P();
  const id = new mongoose.Types.ObjectId();
  const row = await SocialPost.create({ _id: id, slotKey: `social:manual:${id}`, status: 'draft', postAs: postAs === 'video' ? 'video' : 'image', editedBy: 'Ada (AI team)', ...pub.fieldsFrom(composed) });
  const qa = await require('./qa').reviewPublic(row.caption, 'post');
  if (!qa.ok) {
    await require('./runner').log('funmi', 'alert', `Held Ada's ${what} for you: ${qa.why}`);
    pub.renderLater(row);
    return { summary: `Made a ${what}, but Funmi held it for you: ${qa.why}`, result: { post: String(id), held: qa.why } };
  }
  if (!auto(ctx)) {
    pub.renderLater(row);
    return { summary: `Drafted a ${what} in Social posts → One-off drafts, ready for you to post`, result: { post: String(id) } };
  }
  const out = await publishNow(row);
  if (out.posted) {
    ctx.log('done', `Posted a ${what}${out.url ? ` → ${out.url}` : ''}`);
    return { summary: `Posted a ${what} (checked by Funmi)`, result: { post: String(id), url: out.url } };
  }
  if (!/already handled/.test(out.why)) pub.renderLater(row);
  return { summary: `Made a ${what} but couldn't post it (${out.why}); it's in Social posts → One-off drafts`, result: { post: String(id), why: out.why } };
}

async function socialPost(ctx, input = {}) {
  const pub = P();
  const format = pub.FORMATS.includes(input.format) ? input.format : 'feature';
  const recent = await recentPosts(7);
  // Never two of the same in a row: the last 24 h of extra posts, and the
  // topic itself across the week.
  const lastDay = recent.filter((r) => Date.now() - new Date(r.createdAt) < DAY && r.format === format);
  if (lastDay.length >= 2) return { summary: `Skipped: already ${lastDay.length} ${format} posts in the last 24 h` };
  const topic = pickTopic(format, input.topic, recent);
  if (topic === null) return { summary: `Skipped: every ${format} topic was posted this week. Try a tip, a fun post or a trend instead` };
  const composed = await pub.composePost({ format, topic });
  const dup = closest(label(composed), recent.map(label), 0.85);
  if (dup && ['tip', 'fun'].includes(format)) return { summary: `Skipped: too close to a recent post (“${dup.text.slice(0, 80)}”)` };
  return finishPost(ctx, composed, { postAs: input.postAs, what: `${input.postAs === 'video' ? 'Reel' : 'picture'} (${format}${composed.topic ? `: ${composed.topic}` : ''})` });
}

async function trendPost(ctx) {
  if (!isAiConfigured()) return { summary: 'Skipped: Gemini is off' };
  const recent = await recentPosts(10);
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());
  const pick = await think(`${COMPANY}

You are Ada, AreaConnector's social media manager. ${require('./agents').byKey.ada.expertise}

${await require('./marketing').briefText()}
Today is ${day}. Search the web and social media for what people in Nigeria, especially Lagos, are talking about TODAY or this week: trending topics, viral moments, memes, big matches, holidays and seasons (e.g. December visitors and owambe season), Lagos news people chat about (traffic, rain, light, security, estates, rent).
Pick the ONE trend that AreaConnector can join naturally and in good taste, tied to life in estates, gates, visitors, neighbours, security or service charges. Never touch tragedies, deaths, crime victims, politics, religion, tribe or anything divisive; if nothing safe is trending, use a seasonal moment.
Then write the post. Choose the format that fits:
- "fun": a question, this-or-that, relatable moment or fill-in-the-blank that gets comments
- "tip": a useful tip with exactly 3 short points

Recent posts to avoid repeating: ${recent.map((r) => r.idea?.headline || `${r.format} ${r.topic}`).slice(0, 25).join(' | ')}

Return ONLY JSON: {"trend": string (what's trending and why it's safe), "format": "fun"|"tip", "kind": "question"|"thisorthat"|"relatable"|"fillblank" (fun only), "category": "Security"|"Management"|"Payments"|"Community"|"Safety" (tip only), "headline": string (max 110 chars, no emoji or hashtags), "sub": string (max 50 chars), "options": [string] (this-or-that only: exactly 2, max 22 chars each), "points": [string] (tip only: exactly 3, max 70 chars each), "caption": string (2–4 short lines that ride the trend, 2–4 emoji, ends with an invitation to comment; no links or hashtags)}`, { search: true, smart: true, temperature: 0.9, timeoutMs: 120_000 }).catch(() => null);
  if (!pick?.headline || !pick?.caption) return { summary: 'Looked for trends but found nothing safe to join today' };
  const dup = closest(pick.headline, recent.map((r) => r.idea?.headline || '').filter(Boolean), 0.7);
  if (dup) return { summary: `Skipped the trend post: too close to “${dup.text.slice(0, 80)}”` };
  const isTip = pick.format === 'tip' && Array.isArray(pick.points) && pick.points.length >= 3;
  const idea = isTip
    ? { kind: 'tip', category: C().TIP_CATEGORIES.includes(pick.category) ? pick.category : 'Community', headline: String(pick.headline).slice(0, 110), points: pick.points.slice(0, 3).map((p) => String(p).slice(0, 70)), body: pick.caption }
    : { kind: C().FUN_KINDS[pick.kind] ? pick.kind : 'question', headline: String(pick.headline).slice(0, 140), sub: String(pick.sub || 'Tell us in the comments').slice(0, 70), options: (pick.options || []).slice(0, 2), body: pick.caption };
  if (idea.kind === 'thisorthat' && idea.options.length < 2) idea.kind = 'question';
  const composed = await P().composePost({ format: isTip ? 'tip' : 'fun', topic: isTip ? idea.category.toLowerCase() : idea.kind, idea });
  ctx.log('insight', `Trending today: ${String(pick.trend).slice(0, 200)}`);
  return finishPost(ctx, composed, { postAs: 'image', what: `trend post (“${idea.headline.slice(0, 60)}”)` });
}

// ── Ada writes every caption ────────────────────────────────────────
// Scheduled posts start from a factual template; before anything goes out
// Ada rewrites it the way the best social media manager would, knowing
// what she posted lately (never the same opener twice) and what worked.
const HOOK_BANS = /season.?s greetings|from all of us|we are excited|introducing|did you know\?|in today.?s world|look no further/i;
async function writeCaption(row, { note } = {}) {
  if (!isAiConfigured()) return row.caption;
  const recent = await SocialPost.find({ _id: { $ne: row._id }, createdAt: { $gte: new Date(Date.now() - 14 * DAY) }, status: { $in: ['posted', 'draft', 'posting'] } })
    .sort({ createdAt: -1 }).limit(25).select('caption engagement instagram.likes instagram.comments status').lean();
  const firstLine = (c) => String(c || '').split('\n').find((l) => l.trim()) || '';
  const score = (r) => (r.engagement?.reactions || 0) + (r.instagram?.likes || 0) + 3 * ((r.engagement?.comments || 0) + (r.instagram?.comments || 0));
  const best = recent.filter((r) => r.status === 'posted' && score(r) > 0).sort((a, b) => score(b) - score(a)).slice(0, 4);
  const original = String(row.caption || '');
  const link = (original.match(/https?:\/\/\S+/) || [])[0] || '';
  const tags = (original.match(/(^|\s)#\w+/g) || []).map((t) => t.trim()).slice(0, 6).join(' ');
  const what = row.idea?.headline || row.spec?.head || row.topic || row.format;
  const r = await think(`${COMPANY}

You are Ada, the best social media manager in the world, writing for AreaConnector's Instagram (Lagos estates, gates, visitors, levies, neighbours). ${require('./agents').byKey.ada.expertise}

${await require('./marketing').briefText()}
The post: a ${row.postAs === 'video' ? 'Reel' : 'picture'} (${row.format}${row.topic ? `: ${row.topic}` : ''}) about "${what}".
The facts you may use (the only product claims allowed; don't add features, prices or numbers):
"""${original.replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#\w+/g, '').slice(0, 1500)}"""
${note ? `\nFunmi (quality) sent your last version back: "${note}". Fix that.\n` : ''}
Openers used in the last two weeks (never reuse or echo one):
${recent.map((x) => `- ${firstLine(x.caption).slice(0, 90)}`).join('\n') || '- none'}
${best.length ? `\nWhat got the most engagement lately (learn from the angle, don't copy):\n${best.map((x) => `- ${firstLine(x.caption).slice(0, 90)} (score ${score(x)})`).join('\n')}` : ''}

Write the caption like a world-class operator, not a brochure:
- Line 1 is a scroll-stopping hook under 80 characters: a specific, relatable Lagos estate moment, tension or bold claim. Never a greeting, never "Season's greetings", "from all of us", "Did you know", "Introducing" or a feature name.
- Then 1–3 short lines: one idea only, the payoff for the reader (a manager, resident or guard), in natural Naija-smart English with personality. No bullet lists of features; at most 3 emoji in total.
- End with ONE clear next step: a question that invites comments, or "link in bio" for a free trial or demo.
- Perfect spelling and grammar. Under 600 characters before the link.
Return ONLY JSON: {"caption": string (no links, no hashtags), "hook": string (line 1)}`, { temperature: 0.85, smart: true, timeoutMs: 60_000 }).catch(() => null);
  const body = String(r?.caption || '').replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#\w+/g, '').trim();
  if (!body || HOOK_BANS.test(firstLine(body))) return original;
  return `${body}${link ? `\n\n👉 ${link}` : ''}${tags ? `\n\n${tags}` : ''}`;
}

// ── Comments ────────────────────────────────────────────────────────
const PERM_KEY = 'team.ada.commentPermission';
async function community(ctx) {
  const { fetchNew, replyTo } = require('../social/community');
  const { items, needsPermission } = await fetchNew();
  if (needsPermission.length) {
    const last = (await AppConfig.findOne({ key: PERM_KEY }).lean())?.value;
    if (!last || Date.now() - new Date(last) > DAY) {
      ctx.log('alert', `I can't read or answer comments on ${needsPermission.join(' and ')} yet: the token needs the comment permissions (${needsPermission.includes('instagram') ? 'instagram_business_manage_comments' : ''}${needsPermission.length > 1 ? ', ' : ''}${needsPermission.includes('facebook') ? 'pages_read_user_content + pages_manage_engagement' : ''})`);
      await AppConfig.updateOne({ key: PERM_KEY }, { $set: { value: new Date() } }, { upsert: true });
    }
  }
  if (!items.length) return { summary: needsPermission.length ? `No access to comments on ${needsPermission.join(' and ')}` : 'No new comments to answer' };

  let plan = null;
  if (isAiConfigured()) {
    plan = await think(`${COMPANY}

You are Ada, AreaConnector's social media manager, answering comments on our Instagram and Facebook posts as the brand. ${require('./agents').byKey.ada.expertise}

For each comment decide:
- "reply": almost always. Warm, human, short (under 35 words), in their register (a little Pidgin if they used it). Answer questions with the product facts only; for prices, demos or "how do I get this for my estate", point them to area-connector.com or a free demo at area-connector.com/contact (or "send us a DM"). Thank compliments. Join the fun on fun posts. No hashtags, at most one emoji.
- "hold": complaints about a real problem, angry or legal threats, refunds, anything about a specific customer's account, press, or anything you're unsure about: Michael answers those.
- "skip": spam, bots, scams, abuse, or emoji-only/one-word comments that need nothing.
Mark "lead": true when the person sounds like they run or influence an estate, facility, school, hotel or residents' association, or asks how to get it.
Never promise features, prices, discounts or dates that aren't in the facts. Never argue.

Comments:
${items.map((c, i) => `${i + 1}. [${c.platform}] ${c.from}: "${c.text.slice(0, 400)}"`).join('\n')}

Return ONLY JSON: [{"n": number, "action": "reply"|"hold"|"skip", "reply": string, "lead": boolean, "why": string (short, for hold/skip)}]`, { temperature: 0.6, timeoutMs: 45_000, thinking: 512 }).catch(() => null);
  }
  const { reviewPublic } = require('./qa');
  let replied = 0, waiting = 0, skipped = 0, leads = 0;
  for (const [i, c] of items.entries()) {
    const d = Array.isArray(plan) ? plan.find((x) => x.n === i + 1) : null;
    const doc = new SocialComment({ ...c, lead: Boolean(d?.lead) });
    if (doc.lead) {
      leads++;
      await require('./runner').log('tunde', 'insight', `Possible lead in the comments (${c.platform}) from ${c.from}: “${c.text.slice(0, 160)}”${c.postUrl ? ` ${c.postUrl}` : ''}`);
    }
    if (!d) { Object.assign(doc, { status: 'waiting', why: isAiConfigured() ? 'Ada couldn\'t draft a reply' : 'Gemini is off' }); waiting++; await doc.save(); continue; }
    if (d.action === 'skip') { Object.assign(doc, { status: 'skipped', why: String(d.why || 'nothing to answer').slice(0, 200) }); skipped++; await doc.save(); continue; }
    const text = String(d.reply || '').trim().slice(0, 600);
    const qa = d.action === 'reply' && text ? await reviewPublic(text, 'reply', { fast: true }) : { ok: false, why: d.why || 'Ada wants you to answer this one' };
    if (d.action !== 'reply' || !qa.ok || !auto(ctx)) {
      Object.assign(doc, { status: 'waiting', reply: text, why: String(!auto(ctx) && qa.ok ? 'Autopilot is off' : qa.why || d.why || '').slice(0, 200) });
      waiting++;
      await doc.save();
      continue;
    }
    await replyTo(doc, text, 'ada');
    if (doc.status === 'replied') replied++; else waiting++;
  }
  if (replied) ctx.log('done', `Answered ${replied} comment${replied === 1 ? '' : 's'} on our posts`);
  if (waiting) ctx.log('alert', `${waiting} comment${waiting === 1 ? '' : 's'} waiting for you in AI team → Comments`);
  return { summary: `${items.length} new comment${items.length === 1 ? '' : 's'}: ${replied} answered, ${waiting} waiting for you, ${skipped} skipped${leads ? `, ${leads} possible lead${leads === 1 ? '' : 's'} flagged to Tunde` : ''}` };
}

// Repeated drafts (same format and topic, or near-identical words) in the
// next few days: keep the first, reject the rest. Admin-edited ones stay.
async function dedupeDrafts(ctx) {
  const rows = await SocialPost.find({ status: 'draft', $or: [{ scheduledFor: { $gte: new Date(Date.now() - DAY), $lte: new Date(Date.now() + 4 * DAY) } }, { scheduledFor: null }] })
    .sort({ scheduledFor: 1, createdAt: 1 }).select('format topic idea.headline caption captionEdited editedBy slotKey slotTime');
  const kept = [];
  let removed = 0;
  for (const r of rows) {
    const mine = !r.captionEdited && (!r.editedBy || /AI team/.test(r.editedBy));
    const dup = kept.find((k) => (k.format === r.format && k.topic && k.topic === r.topic && !['tip', 'fun', 'article'].includes(r.format)) || (r.idea?.headline && k.idea?.headline && similarity(k.idea.headline, r.idea.headline) >= 0.8));
    if (dup && mine) {
      r.status = 'rejected'; r.rejectedBy = 'Ada (duplicate)';
      await r.save();
      removed++;
    } else kept.push(r);
  }
  if (removed) ctx.log('note', `Removed ${removed} repeated draft${removed === 1 ? '' : 's'} from the queue (you can restore them in Social posts)`);
  return removed;
}

module.exports = { socialPost, trendPost, community, dedupeDrafts, publishNow, writeCaption, HOOK_BANS };
