// Tunde's lead finder. Asking Gemini for "people with their own email"
// returned nothing (it gives up rather than guess), so it works in steps:
//   1. search: real Lagos companies in this channel and area, with their
//      website and the named people who run them (Gemini + Google Search);
//   2. their own website: the home, contact, about and team pages are read
//      and every address published there is collected;
//   3. each named leader is matched to a personal address. Never a guess:
//      only addresses the site actually publishes.
// A company with a named leader but only a shared inbox is still saved, so
// the 'direct-emails' job can look for that person's own address later.

const Prospect = require('../../models/Prospect');
const AppConfig = require('../../models/AppConfig');
const { isGenericEmail, canReceive } = require('../../utils/emailQuality');

const CHECKED_KEY = 'leads.checkedDomains'; // sites already read, so each run finds new ones
const PAGES = ['', '/contact', '/contact-us', '/about', '/about-us', '/team', '/our-team', '/management', '/leadership', '/our-people'];
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g;
const UA = { 'user-agent': 'Mozilla/5.0 (compatible; AreaConnectorBot/1.0)' };

const domainOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const parseJson = (t) => {
  const s = String(t || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try { return JSON.parse(s); } catch { const m = s.match(/\[[\s\S]*\]/); try { return m ? JSON.parse(m[0]) : null; } catch { return null; } }
};

async function get(url, ms = 8000) {
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(ms), headers: UA });
    return r.ok ? { url: r.url, html: await r.text() } : null;
  } catch { return null; }
}

// Google's grounding links are redirects: follow to the company's real site.
async function realSite(url) {
  if (!/^https?:\/\//i.test(url || '')) return '';
  if (!/vertexaisearch|google\.com\/url/i.test(url)) return new URL(url).origin;
  const r = await get(url, 10_000);
  return r?.url ? new URL(r.url).origin : '';
}

// Every address the site itself publishes.
async function siteEmails(origin) {
  const domain = domainOf(origin);
  const found = new Set();
  await Promise.all(PAGES.map(async (p) => {
    const r = await get(origin + p);
    if (!r) return;
    const html = r.html.toLowerCase().replace(/&#64;|&#x40;|\s*\[at\]\s*|\s*\(at\)\s*/g, '@').replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/g, '.');
    for (const e of html.match(EMAIL_RE) || []) {
      if (/\.(png|jpe?g|gif|webp|svg|css|js)$/.test(e) || /sentry|wixpress|example\.|domain\.com|yourdomain|email\.com$/.test(e)) continue;
      found.add(e);
    }
  }));
  // Addresses on the company's own domain (or a personal Gmail/Yahoo) first.
  return [...found].sort((a, b) => Number(b.endsWith(domain)) - Number(a.endsWith(domain)));
}

// Does this address belong to this person? Their first or last name (3+
// letters) must be in it, or initial + surname (jcleland@, j.cleland@).
function belongsTo(email, name) {
  const local = email.split('@')[0].replace(/[^a-z]/g, '');
  const parts = String(name).toLowerCase().replace(/[^a-z\s-]/g, '').split(/[\s-]+/).filter((x) => x.length >= 3);
  if (!parts.length) return false;
  const first = parts[0], last = parts[parts.length - 1];
  return parts.some((p) => local.includes(p)) || local === `${first[0]}${last}` || local === `${last}${first[0]}`;
}

const realPerson = (n = '') => /^[A-Za-z][A-Za-z.'-]+(\s+[A-Za-z][A-Za-z.'-]+)+$/.test(String(n).trim()) && !/team|management|department|office|unknown|n\/a/i.test(n);

// Does this page really publish this address?
async function publishedOn(email, url) {
  if (!/^https?:\/\//i.test(url || '')) return false;
  const r = await get(url, 10_000);
  if (!r) return false;
  return r.html.toLowerCase().replace(/&#64;|&#x40;|\s*\[at\]\s*|\s*\(at\)\s*/g, '@').replace(/\s*\[dot\]\s*|\s*\(dot\)\s*/g, '.').includes(String(email).toLowerCase());
}

// One run: up to `want` new organisations for this channel and place.
// channel: { keywords, roles, types, sector?, dirs?, sharedOk? }. With
// sharedOk (schools, hotels, clinics: the owner reads the info@ inbox), a
// named head with only the published shared inbox is ready to email too.
async function findLeads({ channel, area, state = 'Lagos', want = 12, type }) {
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  const known = new Set((await Prospect.distinct('website')).map(domainOf).filter(Boolean));
  const checked = new Set((await AppConfig.findOne({ key: CHECKED_KEY }).lean())?.value || []);
  const companies = (await Prospect.distinct('company', channel.sector ? { sector: channel.sector } : {})).slice(-80);
  const place = state && !new RegExp(state, 'i').test(area) ? `${area}, ${state}` : area;

  const model = new GoogleGenerativeAI(process.env.GEMINI_API_KEY).getGenerativeModel({ model: 'gemini-2.5-flash', tools: [{ googleSearch: {} }] });
  const res = await model.generateContent(`Use Google Search to find ${want + 8} real ${channel.keywords} in ${place}, Nigeria. Look at their own websites, LinkedIn, Google Maps listings, news and directories (${channel.dirs || 'Nigeria Property Centre, PropertyPro, REDAN, IFMA Nigeria, NIESV'}).
Each must have its own website. For each: the website, and the named people who run it (${channel.roles.join(', ')}) exactly as published on their site, LinkedIn or in the news. Leave people out rather than guess a name. A person's email only if you saw it published for them.
Skip these, we already have them: ${companies.join(', ')}.
Return ONLY a JSON array: [{"company": "", "website": "https://…", "city": "", "phone": "", "people": [{"name": "", "title": "", "email": ""}]}]`);
  require('./usage').record('gemini-2.5-flash', res, 'search');
  const rows = (parseJson(res.response.text()) || []).filter((r) => r?.company && r.website).slice(0, want + 8);

  const out = [];
  const seenNow = new Set();
  const taken = new Set();
  const one = async (c) => {
    if (out.length >= want) return;
    const origin = await realSite(c.website);
    const domain = domainOf(origin);
    if (!domain || known.has(domain) || checked.has(domain) || seenNow.has(domain) || /linkedin|facebook|instagram|google|propertypro|nigeriapropertycentre|wikipedia|finelib|vconnect|hotels\.ng|booking\.com|tripadvisor|schoolings/.test(domain)) return;
    seenNow.add(domain);
    const onSite = await siteEmails(origin);
    checked.add(domain);
    const people = (Array.isArray(c.people) ? c.people : []).filter((p) => realPerson(p?.name));
    const personal = [...new Set([...onSite, ...people.map((p) => String(p.email || '').toLowerCase())])].filter((e) => e.includes('@') && !isGenericEmail(e));
    // Only the company's own inbox: another domain's info@ on the page (a web
    // designer's, a template's) isn't theirs.
    const shared = onSite.find((e) => isGenericEmail(e) && e.endsWith(`@${domain}`));
    const base = { company: String(c.company).slice(0, 150), website: origin, city: String(c.city || area).slice(0, 80) || area, state, sector: channel.sector || 'estate', phone: /0000\s*000|1234\s*567/.test(c.phone || '') ? '' : String(c.phone || '').slice(0, 40), type, status: 'new' };
    const free = async (e) => !taken.has(e) && !(await Prospect.exists({ email: e })) && (taken.add(e), true);

    let matched = 0;
    for (const p of people.slice(0, 3)) {
      const own = personal.find((e) => belongsTo(e, p.name));
      // Gemini's email for a person counts only if the site shows it.
      if (own && onSite.includes(own) && await canReceive(own) && await free(own)) {
        out.push({ ...base, name: p.name.trim(), title: String(p.title || '').slice(0, 100), email: own, notes: `Own email published on ${origin}. Found by ${channel.by || 'Tunde'} (${channel.keywords}, ${place})` });
        matched++;
      }
    }
    // A named head with only the shared inbox: ready for small organisations
    // (sharedOk), else saved for the direct-emails lookup.
    if (!matched && people[0] && shared && await canReceive(shared) && await free(shared)) {
      out.push({ ...base, name: people[0].name.trim(), title: String(people[0].title || '').slice(0, 100), email: shared, notes: `${channel.sharedOk ? 'Published inbox the head reads' : 'Only a shared inbox so far; own address to be found'} (${shared}). Found by ${channel.by || 'Tunde'} (${channel.keywords}, ${place})` });
    }
  };
  // Four sites at a time.
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < rows.length) await one(rows[i++]).catch(() => {}); }));
  const saved = out.slice(0, want);
  if (saved.length) await Prospect.insertMany(saved, { ordered: false }).catch(() => {});
  await AppConfig.updateOne({ key: CHECKED_KEY }, { $set: { value: [...checked].slice(-5000) } }, { upsert: true });
  const ready = saved.filter((p) => !isGenericEmail(p.email) || channel.sharedOk);
  return { added: saved.length, ready: ready.length, companies: rows.length, data: saved };
}

module.exports = { findLeads, siteEmails, belongsTo, domainOf, publishedOn };
