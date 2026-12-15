// Gemini as AreaConnector's social media manager: writes the daily tip and
// fun posts, and rewrites captions on request in the admin Social page.
// Everything falls back to the built-in banks in content.js when Gemini is
// off or fails, so the schedule never stops for want of AI.

const { GoogleGenerativeAI, SchemaType } = require('@google/generative-ai');
const { PRODUCT_FACTS } = require('../blogWriter');
const { TIPS, FUN, FUN_KINDS, FUN_ORDER, TIP_CATEGORIES } = require('./content');

// Captions people read: the stronger model (Dec 2026).
const MODEL = process.env.SOCIAL_MODEL || 'gemini-2.5-pro';
const isAiConfigured = () => Boolean(process.env.GEMINI_API_KEY);

let client;
function model(schema, temperature = 1) {
  client = client || new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  return client.getGenerativeModel({ model: MODEL, generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature } });
}

async function ask(schema, prompt, temperature) {
  const result = await Promise.race([
    model(schema, temperature).generateContent({ contents: [{ role: 'user', parts: [{ text: prompt }] }] }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('AI took too long — try again')), 90000)),
  ]);
  require('../team/usage').record(MODEL, result, 'social');
  return JSON.parse(result.response.text().replace(/```json|```/g, '').trim());
}

// An object so the price lines are read fresh each time it's interpolated
// (sector prices are adjustable from the admin).
const BRAND = { toString: () => `You are the social media manager for AreaConnector, a Nigerian visitor, security and payments platform (area-connector.com) for estates, universities, schools, hotels, industrial sites and hospitals. Your job is to grow the Facebook and Instagram audience: managers who might sign up, and the residents, students, parents and staff who use the apps.

Only these product facts are true; never claim anything beyond them:
${PRODUCT_FACTS}` };

const RULES = `Tone: warm, witty and confident, like a smart Lagos brand people enjoy following. Nigerian context is welcome (Lagos traffic, NEPA/generators, the estate WhatsApp group, the gateman, dispatch riders) and a light touch of Pidgin is fine, but keep it kind.
Never: invent statistics, customers, testimonials, prizes, giveaways, discounts or deadlines; mention politics or religion; mock any group; talk about real people.`;

// The picture's font has no emoji, so emoji stay in the caption only.
const plain = (s = '') => String(s).replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s{2,}/g, ' ').trim();
// Links and hashtags are added for us, so strip any Gemini wrote.
const bare = (s = '') => String(s).replace(/https?:\/\/\S+/g, '').replace(/(^|\s)#\w+/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();

const pick = (pool, recent) => {
  const fresh = pool.filter((i) => !recent.includes(i.headline));
  const from = fresh.length ? fresh : pool;
  return from[Math.floor(Math.random() * from.length)];
};

// ── Fun ─────────────────────────────────────────────────────────────
function fallbackFun(kind, recent) {
  const idea = pick(FUN[kind], recent);
  const nudge = kind === 'thisorthat' ? `${idea.options[0]} or ${idea.options[1]}? Tell us in the comments 👇` : 'Tell us in the comments 👇';
  return { kind, headline: idea.headline, sub: idea.sub || 'Tell us in the comments', options: idea.options || [], body: `${idea.headline}\n\n${nudge}` };
}

const FUN_BRIEF = {
  question: 'A fun, easy question about life in estates, campuses, offices or neighbourhoods that gets people commenting. headline = the question, sub = a short nudge to answer.',
  thisorthat: 'A playful two-way choice people will argue about (e.g. estate WhatsApp group vs a proper app, generator vs inverter). headline = a short question, options = exactly two short choices.',
  relatable: 'A funny, relatable moment from life at the gate, in the estate, the hostel or the office (the visitor at the wrong estate, the 400-message WhatsApp group). headline = the moment, sub = a short punchline.',
  fillblank: 'A finish-the-sentence prompt about neighbours, estates, campus or community life. headline = the sentence ending with ______ , sub = a short nudge to answer.',
};

async function writeFun({ kind, recent = [], date = new Date() }) {
  if (!FUN_KINDS[kind]) kind = FUN_ORDER[0];
  if (!isAiConfigured()) return fallbackFun(kind, recent);
  const schema = {
    type: SchemaType.OBJECT,
    properties: { headline: { type: SchemaType.STRING }, sub: { type: SchemaType.STRING }, options: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } }, caption: { type: SchemaType.STRING } },
    required: ['headline', 'caption'],
  };
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', weekday: 'long', day: 'numeric', month: 'long' }).format(date);
  const prompt = `${BRAND}

Today is ${day}. Write today's fun post (not an advert). Type: ${FUN_KINDS[kind].label}. ${FUN_BRIEF[kind]}
${RULES}
- headline: max 110 characters, no emoji, no hashtags, no quote marks around it.
- sub: max 50 characters, no emoji.
- options: only for this-or-that, exactly two choices of max 22 characters each; otherwise empty.
- caption: 2–4 short lines with 2–4 emoji, ending with an invitation to comment. No links, no hashtags. It may mention AreaConnector once, lightly, if it fits.
- Don't repeat any of these recent posts: ${recent.slice(0, 20).map((r) => `"${r}"`).join(', ') || 'none'}

Return JSON: {"headline": "...", "sub": "...", "options": [], "caption": "..."}`;
  try {
    const j = await ask(schema, prompt, 1);
    const headline = plain(j.headline).replace(/^["“'‘]+|["”'’]+$/g, '').slice(0, 140);
    const options = (j.options || []).map((o) => plain(o).slice(0, 28)).filter(Boolean).slice(0, 2);
    if (!headline || (kind === 'thisorthat' && options.length < 2)) throw new Error('incomplete idea');
    return { kind, headline, sub: plain(j.sub).slice(0, 70) || 'Tell us in the comments', options, body: bare(j.caption) || headline };
  } catch (err) {
    console.error(`[social] Gemini fun post failed (${err.message}); using a built-in one`);
    return fallbackFun(kind, recent);
  }
}

// ── Tips ────────────────────────────────────────────────────────────
function fallbackTip(category, recent) {
  const pool = TIPS.filter((t) => t.category.toLowerCase() === category);
  const t = pick(pool.length ? pool : TIPS, recent);
  return {
    kind: 'tip', category: t.category, headline: t.headline, points: t.points,
    body: `${t.headline}\n\n${t.points.map((p) => `✅ ${p}`).join('\n')}\n\nSave this for later and share it with your estate committee 🙌`,
  };
}

async function writeTip({ category, recent = [] }) {
  const cat = TIP_CATEGORIES.find((c) => c.toLowerCase() === String(category).toLowerCase()) || TIP_CATEGORIES[0];
  if (!isAiConfigured()) return fallbackTip(cat.toLowerCase(), recent);
  const schema = {
    type: SchemaType.OBJECT,
    properties: { headline: { type: SchemaType.STRING }, points: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } }, caption: { type: SchemaType.STRING } },
    required: ['headline', 'points', 'caption'],
  };
  const prompt = `${BRAND}

Write today's "${cat} tip": a genuinely useful, practical tip for people who run or live in Nigerian estates, campuses, schools, hotels, workplaces or hospitals. It should be worth saving and sharing even for someone who never uses AreaConnector.
${RULES}
- headline: the tip itself, max 80 characters, no emoji.
- points: exactly three short, concrete action points, max 48 characters each, no emoji.
- caption: 3–6 short lines expanding on the tip, with 2–4 emoji, ending by asking people to save or share it. You may mention, once, how AreaConnector helps, only using the product facts. No links, no hashtags.
- Don't repeat these recent tips: ${recent.slice(0, 20).map((r) => `"${r}"`).join(', ') || 'none'}

Return JSON: {"headline": "...", "points": ["...", "...", "..."], "caption": "..."}`;
  try {
    const j = await ask(schema, prompt, 0.9);
    const headline = plain(j.headline).slice(0, 110);
    const points = (j.points || []).map((p) => plain(p).slice(0, 70)).filter(Boolean).slice(0, 3);
    if (!headline || points.length < 3) throw new Error('incomplete tip');
    return { kind: 'tip', category: cat, headline, points, body: bare(j.caption) || headline };
  } catch (err) {
    console.error(`[social] Gemini tip failed (${err.message}); using a built-in one`);
    return fallbackTip(cat.toLowerCase(), recent);
  }
}

// ── Caption help (admin) ────────────────────────────────────────────
const CAPTION_PRESETS = [
  { key: 'shorter', label: 'Shorter', prompt: 'Make it noticeably shorter and punchier.' },
  { key: 'managers', label: 'For managers', prompt: 'Pitch it to estate managers and facility managers deciding whether to sign up: practical benefits, less chasing, more control.' },
  { key: 'residents', label: 'For residents', prompt: 'Speak to residents, students and parents who use the app every day: convenience and peace of mind.' },
  { key: 'naija', label: 'More Naija', prompt: 'Give it more Nigerian flavour: everyday Lagos life, a light touch of Pidgin, still clear to everyone.' },
  { key: 'question', label: 'Ask a question', prompt: 'Open with a question that invites comments.' },
  { key: 'festive', label: 'Festive', prompt: 'Give it a warm festive-season feel (Christmas and New Year, visitors coming home, owambe season) without being cheesy.' },
  { key: 'urgent', label: 'Safety first', prompt: 'Lead with safety and peace of mind, calmly, without fear-mongering.' },
];

const urlsIn = (text) => [...new Set(String(text).match(/https?:\/\/[^\s)]+/g) || [])];

async function suggestCaptions({ caption, instruction }) {
  if (!isAiConfigured()) throw new Error('GEMINI_API_KEY is not set — AI help is unavailable');
  const mustKeep = urlsIn(caption);
  const schema = { type: SchemaType.OBJECT, properties: { captions: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } } }, required: ['captions'] };
  const prompt = `${BRAND}

Rewrite this Facebook caption. Instruction: ${instruction || 'Improve it.'}
${RULES}
- Keep every one of these links exactly as written: ${mustKeep.join(' , ') || 'none'}
- Keep the hashtag line at the end (you may add at most two relevant hashtags).
- Plain text with emoji, no markdown.

Current caption:
"""
${caption}
"""

Return JSON: {"captions": [two different rewrites]}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const { captions = [] } = await ask(schema, prompt, 0.9);
    const ok = captions.map((c) => String(c || '').trim()).filter((c) => c && mustKeep.every((u) => c.includes(u)));
    if (ok.length) return ok.slice(0, 2);
  }
  throw new Error('AI suggestions dropped the link — try again or edit by hand');
}

module.exports = { isAiConfigured, writeFun, writeTip, suggestCaptions, CAPTION_PRESETS };
