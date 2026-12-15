// What the AI costs: every Gemini call the team (and the blog and social
// writers) makes is counted here, tokens in and out by model, and summed per
// Lagos day in AppConfig 'team.usage.YYYY-MM-DD'. Writes are batched once a
// minute. Prices are Google's paid-tier list prices in US dollars per million
// tokens (thinking counts as output); naira at TEAM_USD_NGN.

const AppConfig = require('../../models/AppConfig');

const PRICES = {
  'gemini-2.5-pro': { in: 1.25, out: 10 },
  'gemini-2.5-flash': { in: 0.30, out: 2.50 },
  'gemini-2.5-flash-lite': { in: 0.10, out: 0.40 },
};
const priceOf = (model) => PRICES[Object.keys(PRICES).find((k) => String(model).startsWith(k)) || 'gemini-2.5-flash'];
const USD_NGN = () => Number(process.env.TEAM_USD_NGN || 1550);
const dayOf = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const field = (m) => String(m).replace(/[.$]/g, '_');

let buffer = {};
let timer = null;

// res: a generateContent result (or its .response).
function record(model, res, area = 'team') {
  const u = (res?.response || res)?.usageMetadata;
  if (!u) return;
  const key = `${dayOf()}|${field(model)}|${area}`;
  const b = (buffer[key] = buffer[key] || { calls: 0, in: 0, out: 0 });
  b.calls += 1;
  b.in += u.promptTokenCount || 0;
  b.out += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
  if (!timer) timer = setTimeout(flush, 60_000);
}

async function flush() {
  timer = null;
  const rows = buffer;
  buffer = {};
  for (const [key, b] of Object.entries(rows)) {
    const [day, model, area] = key.split('|');
    const p = `value.${model}.${area}`;
    await AppConfig.updateOne({ key: `team.usage.${day}` }, { $inc: { [`${p}.calls`]: b.calls, [`${p}.in`]: b.in, [`${p}.out`]: b.out } }, { upsert: true })
      .catch((err) => console.warn('[team] usage write failed:', err.message));
  }
}

const cost = (model, r) => { const p = priceOf(model.replace(/_/g, '.')); return (r.in * p.in + r.out * p.out) / 1e6; };

// { today, month, days: [{ day, usd, ngn }], byModel, byArea } for the admin.
async function summary(now = new Date()) {
  await flush();
  const month = dayOf(now).slice(0, 7);
  const since = dayOf(new Date(+now - 30 * 864e5));
  const docs = await AppConfig.find({ key: { $regex: /^team\.usage\./ } }).lean();
  const rate = USD_NGN();
  const days = [];
  const byModel = {}, byArea = {};
  let monthUsd = 0;
  for (const d of docs) {
    const day = d.key.slice('team.usage.'.length);
    let usd = 0, calls = 0;
    for (const [model, areas] of Object.entries(d.value || {})) {
      for (const [area, r] of Object.entries(areas || {})) {
        const c = cost(model, r);
        usd += c; calls += r.calls || 0;
        if (day.startsWith(month)) {
          byModel[model.replace(/_/g, '.')] = (byModel[model.replace(/_/g, '.')] || 0) + c;
          byArea[area] = (byArea[area] || 0) + c;
        }
      }
    }
    if (day.startsWith(month)) monthUsd += usd;
    if (day >= since) days.push({ day, usd, ngn: Math.round(usd * rate), calls });
  }
  days.sort((a, b) => a.day.localeCompare(b.day));
  const today = days.find((x) => x.day === dayOf(now)) || { usd: 0, ngn: 0, calls: 0 };
  const full = days.filter((x) => x.day !== dayOf(now)).slice(-7);
  const avg = full.length ? full.reduce((n, x) => n + x.usd, 0) / full.length : today.usd;
  const ngn = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * rate)]));
  return {
    rate, today, month: { usd: monthUsd, ngn: Math.round(monthUsd * rate) },
    projectedMonth: { usd: avg * 30, ngn: Math.round(avg * 30 * rate) },
    days, byModel: ngn(byModel), byArea: ngn(byArea), prices: PRICES, trackingSince: days[0]?.day || dayOf(now),
  };
}

module.exports = { record, flush, summary, PRICES };
