// What each kind of site pays (Michael, 15 Dec 2026). One table, used by
// sign-up, the manager's upgrade page, Paystack charges, renewals, the
// landing page's /plans/public and the AI team's sales facts.
//
//   estate      the plans as they are (Starter/Growth/Premium/Enterprise)
//   school      Starter FREE up to 300 students (schools only), Growth
//               ₦30k up to 1,000, Premium ₦60k above
//   university  ₦1,500 per student a year (min ₦3m/year), Enterprise features
//   hotel       ₦1,500 per room a month (min ₦50k), Premium features
//   hospital    FREE, any number of beds, Premium features (Michael, 15 Dec)
//   industrial  the highest: ₦500k (<200 staff), ₦1m (<1,000), ₦2m (1,000+)
//               a month per site, Enterprise features
//
// Annual = 12 months less 20%, except universities, whose price is yearly.
// Existing subscriptions keep what they pay (Subscription.agreedAmount is
// only set on new sign-ups and upgrades).
//
// These are the defaults. The super admin adjusts prices on the admin Plans
// page; the changes live in AppConfig 'pricing.sectors' and are merged over
// the defaults (cached for a minute).

const Plan = require('../models/Plan');
const AppConfig = require('../models/AppConfig');
const { normType } = require('./siteTypes');

const ANNUAL_FACTOR = 0.8;
const yearOf = (monthly) => Math.round(monthly * 12 * ANNUAL_FACTOR);

const DEFAULTS = {
  estate: { unit: 'home', units: 'homes', model: 'plans' },
  school: {
    unit: 'student', units: 'students', model: 'tiers',
    tiers: [
      { key: 'school-starter', plan: 'starter', name: 'Starter', monthly: 0, maxSize: 300, note: 'Free for schools, up to 300 students' },
      { key: 'school-growth', plan: 'growth', name: 'Growth', monthly: 30000, maxSize: 1000, note: 'Up to 1,000 students' },
      { key: 'school-premium', plan: 'premium', name: 'Premium', monthly: 60000, note: 'Any size' },
    ],
  },
  university: { unit: 'student', units: 'students', model: 'per_unit', key: 'university', plan: 'enterprise', name: 'Campus', perUnitYear: 1500, minYear: 3_000_000 },
  hotel: { unit: 'room', units: 'rooms', model: 'per_unit', key: 'hotel', plan: 'premium', name: 'Hotel', perUnitMonth: 1500, minMonth: 50_000 },
  hospital: {
    unit: 'bed', units: 'beds', model: 'tiers',
    tiers: [{ key: 'hospital', plan: 'premium', name: 'Hospital', monthly: 0, note: 'Free for hospitals, any number of beds, Premium features' }],
  },
  industrial: {
    unit: 'staff member', units: 'staff', model: 'size_tier', plan: 'enterprise',
    tiers: [
      { key: 'industrial-site', name: 'Industrial site', monthly: 500_000, maxSize: 199, note: 'Under 200 staff' },
      { key: 'industrial-large', name: 'Large industrial site', monthly: 1_000_000, maxSize: 999, note: '200–999 staff' },
      { key: 'industrial-major', name: 'Major industrial site', monthly: 2_000_000, note: '1,000+ staff' },
    ],
  },
};

const fmt = (n) => `₦${Math.round(n).toLocaleString('en-NG')}`;

// ── Admin adjustments ─────────────────────────────────────────────────────
const KEY = 'pricing.sectors';
const PER_UNIT_FIELDS = ['perUnitYear', 'minYear', 'perUnitMonth', 'minMonth'];
const TIER_FIELDS = ['name', 'note', 'monthly', 'maxSize'];
const num = (v) => (v === '' || v == null ? null : Math.max(0, Math.round(Number(v)) || 0));
const clone = (o) => JSON.parse(JSON.stringify(o));

// Defaults with the saved adjustments laid over them (only the price fields).
function merge(saved = {}) {
  const out = clone(DEFAULTS);
  for (const [type, s] of Object.entries(out)) {
    const v = saved?.[type];
    if (!v) continue;
    if (s.tiers && Array.isArray(v.tiers)) {
      for (const t of s.tiers) {
        const st = v.tiers.find((x) => x?.key === t.key);
        if (!st) continue;
        if (st.monthly != null) t.monthly = num(st.monthly);
        if ('maxSize' in st) { if (st.maxSize) t.maxSize = num(st.maxSize); else delete t.maxSize; }
        if (typeof st.name === 'string' && st.name.trim()) t.name = st.name.trim().slice(0, 60);
        if (typeof st.note === 'string') t.note = st.note.trim().slice(0, 140);
      }
    }
    for (const f of PER_UNIT_FIELDS) if (f in s && v[f] != null) s[f] = num(v[f]);
  }
  return out;
}

let current = clone(DEFAULTS);
let loadedAt = 0;
async function sectors() {
  if (Date.now() - loadedAt > 60_000) {
    const doc = await AppConfig.findOne({ key: KEY }).lean().catch(() => null);
    current = merge(doc?.value);
    loadedAt = Date.now();
  }
  return current;
}

// Save the admin's adjustments (only price fields are kept). Returns the table.
async function saveSectors(body = {}, by = null) {
  const value = {};
  for (const [type, s] of Object.entries(DEFAULTS)) {
    const v = body?.[type];
    if (!v || s.model === 'plans') continue;
    const row = {};
    if (s.tiers && Array.isArray(v.tiers)) row.tiers = v.tiers.filter((t) => s.tiers.some((d) => d.key === t?.key)).map((t) => Object.fromEntries(['key', ...TIER_FIELDS].filter((f) => f in t).map((f) => [f, f === 'key' || f === 'name' || f === 'note' ? String(t[f] ?? '') : num(t[f])])));
    for (const f of PER_UNIT_FIELDS) if (f in s && v[f] != null) row[f] = num(v[f]);
    value[type] = row;
  }
  await AppConfig.updateOne({ key: KEY }, { $set: { value, updatedBy: by } }, { upsert: true, strict: false });
  loadedAt = 0;
  return sectors();
}

// The live table for the admin: { sectors, defaults, annualFactor }.
async function pricingTable() {
  return { sectors: await sectors(), defaults: DEFAULTS, annualFactor: ANNUAL_FACTOR };
}

// Every offer this site can take, priced for its size:
// [{ key, planId, planSlug, name, monthly, annual, free, note, unit, perUnit, features }]
async function offersFor(siteType, size = 0) {
  const type = normType(siteType);
  const all = await sectors();
  const s = all[type] || all.estate;
  const n = Math.max(0, Math.round(Number(size) || 0));
  const plans = await Plan.find({ isActive: true }).sort({ sortOrder: 1 }).lean();
  // The live plans' slugs differ from their names (Starter is "professional"…).
  const ALIAS = { starter: ['starter', 'professional'], growth: ['growth', 'intermediate'], premium: ['premium', 'ultimate'], enterprise: ['enterprise', 'custom'] };
  const bySlug = { get: (k) => plans.find((p) => (ALIAS[k] || [k]).includes(p.slug)) || plans.find((p) => p.name.toLowerCase() === k) };
  const base = (p) => (p ? { planId: String(p._id), planSlug: p.slug, features: p.features, color: p.color } : null);
  const out = [];
  if (s.model === 'plans') {
    for (const p of plans) {
      out.push({ ...base(p), key: p.slug, name: p.name, monthly: p.price?.monthly || 0, annual: p.price?.annual || 0, free: false, custom: !p.price?.monthly, note: p.description || '' });
    }
  } else if (s.model === 'tiers') {
    for (const t of s.tiers) {
      const p = bySlug.get(t.plan);
      if (!p) continue;
      out.push({ ...base(p), key: t.key, name: t.name, monthly: t.monthly, annual: yearOf(t.monthly), free: t.monthly === 0, note: t.note, maxSize: t.maxSize || null, fits: !t.maxSize || !n || n <= t.maxSize });
    }
  } else if (s.model === 'per_unit') {
    const p = bySlug.get(s.plan);
    if (p) {
      const annual = s.perUnitYear ? Math.max(s.minYear, s.perUnitYear * n) : yearOf(Math.max(s.minMonth, s.perUnitMonth * n));
      const monthly = s.perUnitYear ? Math.round(annual / 12) : Math.max(s.minMonth, s.perUnitMonth * n);
      out.push({
        ...base(p), key: s.key, name: s.name, monthly, annual, free: false, fits: true,
        perUnit: s.perUnitYear ? { amount: s.perUnitYear, per: 'year' } : { amount: s.perUnitMonth, per: 'month' },
        minimum: s.perUnitYear ? { amount: s.minYear, per: 'year' } : { amount: s.minMonth, per: 'month' },
        note: s.perUnitYear ? `${fmt(s.perUnitYear)} per ${s.unit} a year (minimum ${fmt(s.minYear)} a year)` : `${fmt(s.perUnitMonth)} per ${s.unit} a month (minimum ${fmt(s.minMonth)})`,
      });
    }
  } else if (s.model === 'size_tier') {
    const p = bySlug.get(s.plan);
    const t = s.tiers.find((x) => !x.maxSize || n <= x.maxSize) || s.tiers[s.tiers.length - 1];
    if (p) out.push({ ...base(p), key: t.key, name: t.name, monthly: t.monthly, annual: yearOf(t.monthly), free: false, fits: true, note: t.note });
  }
  return { siteType: type, unit: s.unit, units: s.units, size: n, perSize: s.model !== 'plans', offers: out };
}

// The price of one offer for this site and cycle, or null if it can't take it.
async function quote(siteType, key, size, cycle = 'monthly') {
  const { offers } = await offersFor(siteType, size);
  const o = offers.find((x) => x.key === key || x.planId === key || x.planSlug === key && offers.filter((y) => y.planSlug === key).length === 1);
  if (!o || o.fits === false || o.custom) return null;
  return { offer: o, amount: cycle === 'annual' ? o.annual : o.monthly };
}

// One line per sector for prompts (the AI team's sales facts). Uses the last
// loaded table (sectors() refreshes it), so it stays sync.
function factsText() {
  const S = current;
  const tierLine = (tiers, unit) => tiers.map((t) => `${t.name} ${t.monthly ? `${fmt(t.monthly)} a month` : 'FREE'}${t.maxSize ? ` up to ${t.maxSize.toLocaleString('en-NG')} ${unit}` : ''}`).join('; ');
  const perUnit = (x) => (x.perUnitYear != null ? `${fmt(x.perUnitYear)} per ${x.unit} a year (minimum ${fmt(x.minYear)} a year)` : `${fmt(x.perUnitMonth)} per ${x.unit} a month (minimum ${fmt(x.minMonth)})`);
  const flatOrTiers = (x) => (x.tiers.length === 1 && !x.tiers[0].monthly ? `FREE, any size, with the Premium feature set` : tierLine(x.tiers, x.units));
  return [
    'Pricing by kind of site (14-day free trial on paid plans; annual = 20% off, except universities which are priced per year):',
    '- Estates: Starter ₦20,000, Growth ₦47,000, Premium ₦80,000 a month; Enterprise for big estates.',
    `- Schools (primary/secondary): ${tierLine(S.school.tiers, 'students')}. The free Starter is for schools only.`,
    `- Universities: ${perUnit(S.university)}, every feature.`,
    `- Hotels: ${perUnit(S.hotel)}.`,
    `- Hospitals: ${flatOrTiers(S.hospital)}.`,
    `- Industrial sites (our top tier): ${tierLine(S.industrial.tiers, 'staff')}, every feature.`,
  ].join('\n');
}

// Load the saved table at boot so factsText() is right from the start.
setTimeout(() => sectors().catch(() => {}), 5_000).unref?.();

module.exports = { SECTORS: DEFAULTS, DEFAULTS, sectors, saveSectors, pricingTable, offersFor, quote, factsText, ANNUAL_FACTOR };
