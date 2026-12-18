// Cover photos for blog articles. Gemini suggests a stock-photo search, a
// free stock library finds a matching landscape photo, and the image is
// downloaded into GridFS (bucket "uploads", served by /files/:id) like every
// other image in the system. Each article stores the /files URL plus the
// photographer credit.
// Providers: Pixabay (PIXABAY_API_KEY — preferred; its terms ask you to store
// images on your own server) or Pexels (PEXELS_API_KEY). Without either,
// articles keep the landing page's fallback cover.
const axios = require('axios');
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const fs = require('fs');
const path = require('path');

const provider = () => (process.env.PIXABAY_API_KEY ? 'pixabay' : process.env.PEXELS_API_KEY ? 'pexels' : null);
const isConfigured = () => !!process.env.GEMINI_API_KEY || !!provider();

// ── Our signature models ─────────────────────────────────────────────
// Our own Nigerian cast (assets/models/*.jpg): the only faces on the blog,
// so readers get to know them, like Brit Books' cast. At least three per
// site type we serve, each with a real job there. Each photo is made by
// Gemini from the model's reference portrait, so the face stays the same.
// Gemini picks who suits the article and the scene; stock photos are only
// the fallback when Gemini can't make one. To add a model: a square studio
// headshot in assets/models/<key>.jpg (+ thumbs/<key>.jpg) and a line here.
const MODEL_DIR = path.join(__dirname, '..', 'assets', 'models');
const MODELS = {
  // Estates
  tolu: { name: 'Tolu', sectors: ['estate', 'industrial'], role: 'estate / facility manager', who: 'Tolu, a Nigerian woman aged 34 with dark brown skin, natural black hair in a neat low bun and small gold stud earrings' },
  emeka: { name: 'Emeka', sectors: ['estate'], role: 'residents\' association chairman, landlord or property developer', who: 'Emeka, a Nigerian man aged 46 with dark skin, short low-cut hair greying slightly at the temples and a neatly trimmed beard' },
  musa: { name: 'Musa', sectors: ['estate', 'industrial', 'hospital'], role: 'head of security / chief security officer', who: 'Musa, a Nigerian man aged 38 with dark skin, a lean face, short cropped hair and a clean-shaven face' },
  ibrahim: { name: 'Ibrahim', sectors: ['estate', 'school', 'hotel'], role: 'gate security guard / gateman', who: 'Ibrahim, a Nigerian man aged 29 with dark skin, short cropped hair and a thin moustache' },
  amaka: { name: 'Amaka', sectors: ['estate', 'hotel'], role: 'young resident or tenant, working professional', who: 'Amaka, a Nigerian woman aged 27 with medium-brown skin and long black box braids' },
  chioma: { name: 'Chioma', sectors: ['estate', 'school'], role: 'resident mother / parent', who: 'Chioma, a Nigerian woman aged 38 with medium-dark skin and shoulder-length relaxed black hair' },
  // Schools
  bisi: { name: 'Bisi', sectors: ['school'], role: 'school principal / head teacher', who: 'Bisi, a Nigerian woman aged 52 with dark skin, short neatly styled black hair and slim rimless glasses' },
  femi: { name: 'Femi', sectors: ['school', 'university'], role: 'teacher', who: 'Femi, a Nigerian man aged 33 with dark brown skin, a short neat haircut and thin-framed glasses' },
  halima: { name: 'Halima', sectors: ['school', 'hospital'], role: 'school bursar / administrator', who: 'Halima, a Nigerian woman aged 40 with brown skin, wearing a simple coloured hijab' },
  // Universities
  zainab: { name: 'Zainab', sectors: ['university'], role: 'university student', who: 'Zainab, a Nigerian woman aged 21 with light-brown skin and a short natural afro' },
  obinna: { name: 'Obinna', sectors: ['university', 'school'], role: 'campus chief security officer / registrar', who: 'Obinna, a Nigerian man aged 44 with dark skin, a bald head and a full short beard' },
  ekaette: { name: 'Ekaette', sectors: ['university'], role: 'lecturer / hall warden', who: 'Ekaette, a Nigerian woman aged 39 with dark skin and natural hair in neat cornrows swept back' },
  // Hotels
  dayo: { name: 'Dayo', sectors: ['hotel', 'estate'], role: 'hotel front-office manager, tech-savvy resident', who: 'Dayo, a Nigerian man aged 30 with brown skin, short twists and a light beard' },
  ifeoma: { name: 'Ifeoma', sectors: ['hotel'], role: 'hotel receptionist / guest relations', who: 'Ifeoma, a Nigerian woman aged 26 with medium-brown skin and a sleek straight black bob' },
  segun: { name: 'Segun', sectors: ['hotel', 'estate'], role: 'hotel general manager / business owner', who: 'Segun, a Nigerian man aged 50 with dark skin, short grey-flecked hair and a clean-shaven face' },
  // Hospitals
  kunle: { name: 'Kunle', sectors: ['hospital'], role: 'doctor', who: 'Kunle, a Nigerian man aged 41 with dark brown skin, short black hair and a neat moustache and goatee' },
  blessing: { name: 'Blessing', sectors: ['hospital'], role: 'nurse', who: 'Blessing, a Nigerian woman aged 31 with dark skin and black hair pulled back into a neat bun' },
  yetunde: { name: 'Yetunde', sectors: ['hospital'], role: 'hospital administrator', who: 'Yetunde, a Nigerian woman aged 47 with brown skin, short tapered natural hair and small pearl earrings' },
  // Industrial and offices
  garba: { name: 'Garba', sectors: ['industrial'], role: 'factory floor supervisor / safety officer', who: 'Garba, a Nigerian man aged 43 with dark skin, a broad face, short hair and a short greying beard' },
  nneka: { name: 'Nneka', sectors: ['industrial'], role: 'HR / operations manager', who: 'Nneka, a Nigerian woman aged 36 with dark brown skin and long black braids tied up in a high bun' },
  osaze: { name: 'Osaze', sectors: ['industrial'], role: 'warehouse / logistics worker', who: 'Osaze, a Nigerian man aged 27 with dark skin, a low fade haircut and a clean-shaven face' },
};
// Fallback casting when Gemini doesn't choose: someone from the sector,
// for estates by the article's subject.
const BY_CATEGORY = { Security: ['musa', 'ibrahim'], Payments: ['tolu', 'emeka', 'amaka'], Community: ['amaka', 'chioma', 'emeka'], Management: ['tolu', 'emeka'], Guide: ['tolu', 'emeka', 'amaka', 'dayo'], Product: ['amaka', 'dayo', 'chioma'] };
const castFor = ({ sector, category }) => {
  const pool = sector && sector !== 'estate' && sector !== 'all' ? Object.keys(MODELS).filter((k) => MODELS[k].sectors[0] === sector) : (BY_CATEGORY[category] || BY_CATEGORY.Guide);
  return [pool[Math.floor(Math.random() * pool.length)]];
};
const parseCast = (v) => { const l = (Array.isArray(v) ? v : String(v ?? '').split(/[,&+ ]+/)).map((k) => String(k).trim().toLowerCase()).filter((k) => MODELS[k]); return l.length ? [...new Set(l)].slice(0, 2) : null; };
const portrait = (k) => fs.readFileSync(path.join(MODEL_DIR, `${k}.jpg`));
const modelList = () => Object.entries(MODELS).map(([k, m]) => ({ key: k, name: m.name, role: m.role, sectors: m.sectors, thumb: `data:image/jpeg;base64,${fs.readFileSync(path.join(MODEL_DIR, 'thumbs', `${k}.jpg`)).toString('base64')}` }));

// Gemini casts the article: who suits it and what they're doing.
async function castScene({ title, excerpt, sector = 'estate', category }) {
  const fallback = { cast: castFor({ sector, category }), scene: '' };
  if (!process.env.GEMINI_API_KEY) return fallback;
  try {
    const model = new GoogleGenerativeAI(process.env.GEMINI_API_KEY).getGenerativeModel({ model: process.env.BLOG_MODEL || 'gemini-2.5-flash', generationConfig: { responseMimeType: 'application/json', temperature: 0.7 } });
    const res = await model.generateContent(`You art-direct the header photo for an AreaConnector blog article (software for Nigerian estates, schools, hotels, hospitals and workplaces: gate passes, security, dues payments, community).
Title: "${title}"
Summary: "${excerpt || ''}"
Sector: ${sector}
Our models (the only people allowed in our photos), with the sites they appear at:
${Object.entries(MODELS).map(([k, m]) => `- ${k}: ${m.name}, ${m.role} (${m.sectors.join(', ')})`).join('\n')}
Pick 1 model (2 only if the article is about two people dealing with each other, e.g. a guard and a resident) whose job fits the article's reader or subject and who belongs to its sector (${sector}), and describe ONE realistic, positive scene in Lagos that shows what the article is about: what they wear, what they're doing, where (a gatehouse, estate office, residential street in Lekki/Ikoyi/Magodo, school entrance, hotel lobby, hospital corridor, a living room…). One or two sentences, no names of real places' businesses, nothing negative (no crime, no poverty).
Return ONLY JSON: {"cast": [string], "scene": string}`);
    require('./team/usage').record(process.env.BLOG_MODEL || 'gemini-2.5-flash', res, 'articles');
    const j = JSON.parse(res.response.text().trim().replace(/^```json\s*|```$/g, ''));
    return { cast: parseCast(j.cast) || fallback.cast, scene: String(j.scene || '').slice(0, 500) };
  } catch { return fallback; }
}

const SCENE_MODELS = ['gemini-3.1-flash-image', 'gemini-2.5-flash-image'];
async function sceneImage(prompt, ratio, cast) {
  const refs = cast.map((k) => ({ inlineData: { mimeType: 'image/jpeg', data: portrait(k).toString('base64') } }));
  for (const model of SCENE_MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({ contents: [{ parts: [...refs, { text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: ratio } } }),
      });
      const j = await r.json();
      const part = j?.candidates?.[0]?.content?.parts?.find((x) => x.inlineData?.data);
      if (part) { require('./team/usage').record(model, j, 'articles'); return { buf: Buffer.from(part.inlineData.data, 'base64'), mime: part.inlineData.mimeType || 'image/png' }; }
      console.warn(`[blog] ${model} made no image: ${JSON.stringify(j?.error || j?.candidates?.[0]?.finishReason || '').slice(0, 160)}`);
    } catch (err) { console.warn(`[blog] ${model} failed: ${err.message}`); }
  }
  return null;
}

// 1200 px wide, ~120 KB: fast pages, and WhatsApp only shows link-preview
// images under ~300 KB (Gemini's originals are 600–800 KB).
async function webJpeg(buf, mime = 'image/jpeg') {
  try {
    const out = await require('sharp')(buf).resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer();
    return { buf: out, contentType: 'image/jpeg' };
  } catch (err) {
    console.warn(`[blog] couldn't compress the photo: ${err.message}`);
    return { buf, contentType: /png/.test(mime) ? 'image/png' : 'image/jpeg' };
  }
}

async function storeImage(buf, contentType, filename, metadata) {
  const db = mongoose.connection?.db;
  if (!db) throw new Error('Database not ready');
  const up = new GridFSBucket(db, { bucketName: 'uploads' }).openUploadStream(filename, { contentType, metadata: { ...metadata, size: buf.length } });
  await new Promise((resolve, reject) => { up.once('error', reject); up.once('finish', resolve); up.end(buf); });
  return up.id.toString();
}

/** A header photo starring our models, made for this article.
 *  `cast` forces the model(s); `scene` forces what they're doing. */
async function modelCover({ title, excerpt, sector = 'estate', category, slug, cast, scene }) {
  if (!process.env.GEMINI_API_KEY) return null;
  const picked = await castScene({ title, excerpt, sector, category });
  const who = parseCast(cast) || picked.cast;
  const what = String(scene || '').trim() || picked.scene;
  const many = who.length > 1;
  const prompt = `Editorial photograph for the header of a Nigerian property-tech blog article titled "${title}"${excerpt ? ` (${String(excerpt).slice(0, 240)})` : ''}. Starring ${who.map((k) => MODELS[k].who).join(' and ')} (the person${many ? 's' : ''} in the reference photo${many ? 's, in that order' : ''}); keep the face${many ? 's' : ''}, hair and features exactly as in the reference, only clothes, pose and setting change. ${what || `A realistic, positive scene in Lagos that shows what the article is about.`} Nobody else's face is in the frame: no other people in the background. Modern, well-kept, aspirational Lagos setting. Wide landscape framing with the subject off-centre, 35mm lens, warm natural light, magazine quality, realistic skin and hands. Uniforms and clothes have no badges, lettering or logos; phone and tablet screens show no readable text. No signs, no words, no logos, no watermarks anywhere.`;
  const img = await sceneImage(prompt, '16:9', who);
  if (!img) return null;
  const { buf, contentType } = await webJpeg(img.buf, img.mime);
  const id = await storeImage(buf, contentType, `blog-${slug || Date.now()}.${contentType === 'image/png' ? 'png' : 'jpg'}`, { source: 'gemini', cast: who, articleSlug: slug || null });
  return { url: `/files/${id}`, alt: String(title || '').slice(0, 200), photographer: '', photographerUrl: '', sourceUrl: '', provider: 'gemini', photoId: `gemini-${id}`, query: what.slice(0, 300), cast: who };
}
const SECTOR_HINT = {
  estate: 'gated residential estate', university: 'university campus', school: 'school',
  hotel: 'hotel', industrial: 'factory or office', hospital: 'hospital',
};
// Safe, on-topic searches tried when the article-specific ones find nothing that fits
const SECTOR_FALLBACK = {
  estate: ['security guard gate', 'modern residential estate', 'apartment building entrance'],
  university: ['university campus students', 'students walking campus', 'university building'],
  school: ['school building entrance', 'students classroom teacher', 'parents children school'],
  hotel: ['hotel reception desk', 'hotel lobby', 'hotel room'],
  industrial: ['factory workers safety helmet', 'warehouse workers', 'modern office reception'],
  hospital: ['hospital corridor', 'hospital reception', 'doctor nurse hospital'],
};

/** 2–5 word stock-photo search that fits the article (no people's names, no text). */
async function imageQuery({ title, excerpt, sector = 'estate' }) {
  const fallback = `${SECTOR_HINT[sector] || ''} security`.trim();
  if (!process.env.GEMINI_API_KEY) return fallback;
  try {
    const model = new GoogleGenerativeAI(process.env.GEMINI_API_KEY).getGenerativeModel({
      model: process.env.BLOG_MODEL || 'gemini-2.5-flash',
      generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
    });
    const prompt = `Suggest a stock-photo search for the cover image of this blog article for a ${SECTOR_HINT[sector] || 'residential'} audience in Nigeria.
Title: "${title}"
Summary: "${excerpt || ''}"
Rules: 2–5 plain words describing a realistic, positive, professional scene (e.g. "hospital corridor visitors", "school entrance parents", "hotel reception desk", "security guard gate", "factory workers safety helmet"). No brand names, no text, no abstract concepts.
Return ONLY JSON: {"query": string}`;
    const res = await model.generateContent(prompt);
    require('./team/usage').record(process.env.BLOG_MODEL || 'gemini-2.5-flash', res, 'articles');
    const q = String(JSON.parse(res.response.text().trim().replace(/^```json\s*|```$/g, '')).query || '').trim();
    return q.split(/\s+/).slice(0, 6).join(' ') || fallback;
  } catch {
    return fallback;
  }
}

// Both providers normalised to { id, src, alt, photographer, photographerUrl, sourceUrl }
async function search(query) {
  if (provider() === 'pixabay') {
    const { data } = await axios.get('https://pixabay.com/api/', {
      params: { key: process.env.PIXABAY_API_KEY, q: query.slice(0, 100), image_type: 'photo', orientation: 'horizontal', safesearch: true, per_page: 30, min_width: 1200 },
      timeout: 15000,
    });
    return (data.hits || []).map((h) => ({
      id: `pixabay-${h.id}`, src: h.largeImageURL || h.webformatURL, thumb: h.webformatURL || h.previewURL, alt: h.tags || '',
      photographer: h.user || '', photographerUrl: h.user ? `https://pixabay.com/users/${h.user}-${h.user_id}/` : '', sourceUrl: h.pageURL || '',
    }));
  }
  const { data } = await axios.get('https://api.pexels.com/v1/search', {
    headers: { Authorization: process.env.PEXELS_API_KEY },
    params: { query, orientation: 'landscape', per_page: 30 },
    timeout: 15000,
  });
  return (data.photos || []).map((p) => ({
    id: `pexels-${p.id}`, src: p.src?.landscape || p.src?.large2x || p.src?.large, thumb: p.src?.medium || p.src?.small, alt: p.alt || '',
    photographer: p.photographer || '', photographerUrl: p.photographer_url || '', sourceUrl: p.url || '',
  }));
}


// GET with a couple of retries (stock CDNs occasionally reset connections)
async function fetchBytes(url, timeout = 30000) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return await axios.get(url, { responseType: 'arraybuffer', timeout }); }
    catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
  }
  throw last;
}

// Gemini looks at the candidate thumbnails and picks the one that best fits
// the article (or none). Returns an index into `cands`, or -1.
async function pickBest(cands, { title, excerpt, sector }) {
  if (!process.env.GEMINI_API_KEY || !cands.length) return cands.length ? 0 : -1;
  const parts = [];
  const shown = [];
  for (const c of cands) {
    try {
      const r = await fetchBytes(c.thumb, 15000);
      parts.push({ text: `Photo ${shown.length}:` }, { inlineData: { mimeType: String(r.headers['content-type'] || 'image/jpeg').split(';')[0], data: Buffer.from(r.data).toString('base64') } });
      shown.push(c);
    } catch { /* skip unreachable thumbnails */ }
  }
  if (!shown.length) return -1;
  const model = new GoogleGenerativeAI(process.env.GEMINI_API_KEY).getGenerativeModel({
    model: process.env.BLOG_MODEL || 'gemini-2.5-flash',
    generationConfig: { responseMimeType: 'application/json', temperature: 0 },
  });
  const prompt = `Choose the best cover photo for a blog article read by people running ${SECTOR_HINT[sector] || 'residential estates'} in Nigeria.
Title: "${title}"
Summary: "${excerpt || ''}"
This is a professional software company's blog, so the photo must look modern, positive and trustworthy.
Pick a photo ONLY if it clearly shows the place, people or activity the article is about (e.g. a front desk, a gate with a guard, a school entrance, a hospital ward or corridor, a campus, a factory floor with workers in safety gear, an estate entrance).
Ideally African or Nigerian context, but relevance and a professional look matter more.
REJECT: poverty, hardship, slums, pollution, smoke, disasters, accidents, crime, weapons, sad or distressed people, children in poor conditions, abstract art, illustrations, anything with visible text, logos or watermarks, and anything only loosely related.
If no photo clearly fits, answer -1.
Return ONLY JSON: {"best": number (photo number) or -1 if none fit}`;
  try {
    const res = await model.generateContent([{ text: prompt }, ...parts]);
    require('./team/usage').record(process.env.BLOG_MODEL || 'gemini-2.5-flash', res, 'articles');
    const best = Number(JSON.parse(res.response.text().trim().replace(/^```json\s*|```$/g, '')).best);
    return Number.isInteger(best) && best >= 0 && best < shown.length ? cands.indexOf(shown[best]) : -1;
  } catch { return 0; }
}

/**
 * Finds a photo for the query that no other article uses yet, preferring
 * Nigerian / African results, and stores it in GridFS.
 * Returns { url, alt, photographer, photographerUrl, sourceUrl, provider, photoId, query } or null.
 */
async function coverFor({ title, excerpt, sector, category, usedIds = new Set(), slug }) {
  const made = await modelCover({ title, excerpt, sector, category, slug }).catch((err) => { console.warn(`[blog] model photo failed: ${err.message}`); return null; });
  if (made) return made;
  if (!provider()) return null;
  const query = await imageQuery({ title, excerpt, sector });
  let photo = null;
  const seen = new Set();
  const safe = SECTOR_FALLBACK[sector] || SECTOR_FALLBACK.estate;
  let firstSafe = null; // last resort: the top unused hit of a safe sector search
  for (const q of [`${query} Nigeria`, `${query} Africa`, query, ...safe]) {
    let hits = [];
    try { hits = await search(q); } catch (err) { console.warn(`[blog] photo search "${q}" failed: ${err.message}`); continue; }
    const cands = hits.filter((p) => !usedIds.has(String(p.id)) && !seen.has(p.id) && p.thumb).slice(0, 8);
    cands.forEach((c) => seen.add(c.id));
    if (!cands.length) continue;
    if (!firstSafe && safe.includes(q)) firstSafe = cands[0];
    const i = await pickBest(cands, { title, excerpt, sector });
    if (i >= 0) { photo = cands[i]; break; }
  }
  // Every article must have a picture: if Gemini turned every candidate down,
  // use a photo from the safe, on-topic sector searches.
  if (!photo) photo = firstSafe;
  if (!photo) return null;

  const img = await fetchBytes(photo.src);
  const contentType = String(img.headers['content-type'] || 'image/jpeg').split(';')[0];
  if (!/^image\/(jpeg|png|webp)$/.test(contentType)) return null;

  const db = mongoose.connection?.db;
  if (!db) throw new Error('Database not ready');
  const bucket = new GridFSBucket(db, { bucketName: 'uploads' });
  const upload = bucket.openUploadStream(`blog-${slug || photo.id}.jpg`, {
    contentType,
    metadata: { source: provider(), photoId: photo.id, articleSlug: slug || null, size: img.data.byteLength },
  });
  await new Promise((resolve, reject) => {
    upload.once('error', reject);
    upload.once('finish', resolve);
    upload.end(Buffer.from(img.data));
  });

  return {
    url: `/files/${upload.id.toString()}`,
    alt: String(title || photo.alt || '').slice(0, 200),
    photographer: photo.photographer,
    photographerUrl: photo.photographerUrl,
    sourceUrl: photo.sourceUrl,
    provider: provider(),
    photoId: photo.id,
    query,
  };
}

module.exports = { isConfigured, provider, coverFor, modelCover, webJpeg, storeImage, imageQuery, MODELS, modelList, parseCast };
