// Tunde's lead finder. Asking Gemini for "people with their own email"
// returned nothing (it gives up rather than guess), so it works in steps:
//   1. search: real Lagos companies in this channel and area, with their
//      website and the named people who run them (Gemini + Google Search);
//   2. their own website: the home, contact, about and team pages are read
//      and every address published there is collected;
//   3. Hunter.io (when HUNTER_API_KEY is set): the domain's known personal
//      addresses for senior people, verified;
//   4. each named leader is matched to a personal address. Never a guess:
//      only addresses actually published (site) or verified (Hunter).
// A company with a named leader but only a shared inbox is still saved, so
// the 'direct-emails' job can look for that person's own address later.

const Prospect = require('../../models/Prospect');
const AppConfig = require('../../models/AppConfig');
const { isGenericEmail, canReceive } = require('../../utils/emailQuality');

const CHECKED_KEY = 'leads.checkedDomains'; // sites already read, so each run finds new ones
const PAGES = ['', '/contact', '/contact-us', '/about', '/about-us', '/team', '/our-team', '/management', '/leadership', '/our-people'];
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g;
const SENIOR = /(chief|ceo|founder|owner|managing|director|head|chair|president|partner|general manager|gm|facility|estate manager|operations)/i;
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

// Hunter.io domain search: verified personal addresses with names and roles.
async function hunter(domain) {
  if (!process.env.HUNTER_API_KEY || !domain) return [];
  try {
    const r = await fetch(`https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&type=personal&limit=10&api_key=${process.env.HUNTER_API_KEY}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return [];
    const rows = (await r.json())?.data?.emails || [];
    return rows.filter((e) => e.value && (e.confidence || 0) >= 80 && e.verification?.status !== 'invalid')
      .map((e) => ({ email: e.value.toLowerCase(), name: [e.first_name, e.last_name].filter(Boolean).join(' '), title: e.position || '' }));
  } catch { return []; }
}

// Hunter.io email finder for one named person at a domain (verified only).
async function hunterPerson(domain, name) {
  const [first, ...rest] = String(name || '').trim().split(/\s+/);
  if (!process.env.HUNTER_API_KEY || !domain || !first || !rest.length) return '';
  try {
    const r = await fetch(`https://api.hunter.io/v2/email-finder?domain=${encodeURIComponent(domain)}&first_name=${encodeURIComponent(first)}&last_name=${encodeURIComponent(rest[rest.length - 1])}&api_key=${process.env.HUNTER_API_KEY}`, { signal: AbortSignal.timeout(15_000) });
    const d = r.ok ? (await r.json())?.data : null;
    return d?.email && (d.score || 0) >= 80 && d.verification?.status !== 'invalid' ? d.email.toLowerCase() : '';
  } catch { return ''; }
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

// One run: up to `want` new companies for this channel and area.
async function findLeads({ channel, area, want = 12, type }) {
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  const known = new Set((await Prospect.distinct('website')).map(domainOf).filter(Boolean));
  const checked = new Set((await AppConfig.findOne({ key: CHECKED_KEY }).lean())?.value || []);
  const companies = (await Prospect.distinct('company')).slice(-60);

  const model = new GoogleGenerativeAI(process.env.GEMINI_API_KEY).getGenerativeModel({ model: 'gemini-2.5-flash', tools: [{ googleSearch: {} }] });
  const res = await model.generateContent(`Use Google Search to find ${want + 6} real ${channel.keywords} in ${area}, Lagos, Nigeria. Look at company websites, LinkedIn, Google Maps listings, news and directories (Nigeria Property Centre, PropertyPro, REDAN, IFMA Nigeria, NIESV).
For each company: its own website, and the named people who run it (${channel.roles.join(', ')}) exactly as published on their site, LinkedIn or in the news. Leave people out rather than guess a name. A person's email only if you saw it published for them.
Skip these companies, we already have them: ${companies.join(', ')}.
Return ONLY a JSON array: [{"company": "", "website": "https://…", "city": "", "phone": "", "people": [{"name": "", "title": "", "email": ""}]}]`);
  const rows = (parseJson(res.response.text()) || []).filter((r) => r?.company && r.website).slice(0, want + 6);

  const out = [];
  const seenNow = new Set();
  for (const c of rows) {
    if (out.length >= want) break;
    const origin = await realSite(c.website);
    const domain = domainOf(origin);
    if (!domain || known.has(domain) || checked.has(domain) || seenNow.has(domain) || /linkedin|facebook|instagram|google|propertypro|nigeriapropertycentre|wikipedia/.test(domain)) continue;
    seenNow.add(domain);
    const [onSite, verified] = await Promise.all([siteEmails(origin), hunter(domain)]);
    const people = (Array.isArray(c.people) ? c.people : []).filter((p) => realPerson(p?.name));
    for (const v of verified) if (realPerson(v.name) && SENIOR.test(v.title) && !people.some((p) => belongsTo(v.email, p.name))) people.push(v);
    const personal = [...new Set([...verified.map((v) => v.email), ...onSite, ...people.map((p) => String(p.email || '').toLowerCase())])].filter((e) => e.includes('@') && !isGenericEmail(e));
    const shared = onSite.find((e) => isGenericEmail(e) && e.endsWith(domain)) || onSite.find(isGenericEmail);
    const base = { company: String(c.company).slice(0, 150), website: origin, city: String(c.city || area).slice(0, 80) || area, state: 'Lagos', phone: /0000\s*000|1234\s*567/.test(c.phone || '') ? '' : String(c.phone || '').slice(0, 40), type, status: 'new' };

    let matched = 0;
    for (const p of people.slice(0, 3)) {
      const own = personal.find((e) => belongsTo(e, p.name));
      // Gemini's email for a person counts only if the site or Hunter shows it.
      if (own && (onSite.includes(own) || verified.some((v) => v.email === own)) && await canReceive(own) && !(await Prospect.exists({ email: own }))) {
        out.push({ ...base, name: p.name.trim(), title: String(p.title || '').slice(0, 100), email: own, notes: `Own email ${verified.some((v) => v.email === own) ? 'verified by Hunter' : `published on ${origin}`}. Found by Tunde (${channel.keywords}, ${area})` });
        matched++;
      }
    }
    // A named leader with only the shared inbox: saved for the direct-emails lookup.
    if (!matched && people[0] && shared && !(await Prospect.exists({ email: shared }))) {
      out.push({ ...base, name: people[0].name.trim(), title: String(people[0].title || '').slice(0, 100), email: shared, notes: `Only a shared inbox so far (${shared}); own address to be found. Found by Tunde (${channel.keywords}, ${area})` });
    }
    checked.add(domain);
  }
  if (out.length) await Prospect.insertMany(out, { ordered: false }).catch(() => {});
  await AppConfig.updateOne({ key: CHECKED_KEY }, { $set: { value: [...checked].slice(-2000) } }, { upsert: true });
  const ready = out.filter((p) => !isGenericEmail(p.email));
  return { added: out.length, ready: ready.length, companies: rows.length, data: out };
}

module.exports = { findLeads, siteEmails, hunter, hunterPerson, belongsTo, domainOf };
