// One snapshot of how the company is doing, for the AI team's work, the
// morning report and the standup. Every number comes from the database.

const Visit = require('../../models/Visit');
const Estate = require('../../models/Estate');
const Subscription = require('../../models/Subscription');
const DemoBooking = require('../../models/DemoBooking');
const Prospect = require('../../models/Prospect');
const Article = require('../../models/Article');
const SocialPost = require('../../models/SocialPost');
const Visitor = require('../../models/Visitor');
require('../../models/User'); // populate('managerId')

const DAY = 864e5;
const pct = (now, before) => (before ? Math.round(((now - before) / before) * 100) : now ? 100 : 0);

async function top(match, field, n = 6) {
  return (await Visit.aggregate([
    { $match: match },
    { $group: { _id: `$${field}`, n: { $sum: 1 } } },
    { $sort: { n: -1 } }, { $limit: n },
  ])).map((x) => ({ key: x._id || '(direct)', n: x.n }));
}

async function snapshot(now = new Date()) {
  const d1 = new Date(now - DAY), d7 = new Date(now - 7 * DAY), d14 = new Date(now - 14 * DAY);
  const pv = { kind: 'pageview' };
  const notDemo = { isDemo: { $ne: true } };
  const [
    views24, views7, viewsPrev7, uniq7, uniqPrev7, pages, channels, referrers, countries,
    estates7, estates24, estatesTotal, trials, active, trialsEnding,
    demosUpcoming, demos7, prospectsByStatus, contacted24, newProspects24,
    articles24, articles7, posted24, posted7, failedSocial, reels7,
  ] = await Promise.all([
    Visit.countDocuments({ ...pv, timestamp: { $gte: d1 } }),
    Visit.countDocuments({ ...pv, timestamp: { $gte: d7 } }),
    Visit.countDocuments({ ...pv, timestamp: { $gte: d14, $lt: d7 } }),
    Visit.distinct('visitorId', { ...pv, timestamp: { $gte: d7 } }).then((x) => x.length),
    Visit.distinct('visitorId', { ...pv, timestamp: { $gte: d14, $lt: d7 } }).then((x) => x.length),
    top({ ...pv, timestamp: { $gte: d7 } }, 'pathname'),
    top({ ...pv, timestamp: { $gte: d7 } }, 'channel'),
    top({ ...pv, timestamp: { $gte: d7 }, refHost: { $nin: ['', null] } }, 'refHost'),
    top({ ...pv, timestamp: { $gte: d7 } }, 'country', 4),
    Estate.countDocuments({ ...notDemo, createdAt: { $gte: d7 } }),
    Estate.countDocuments({ ...notDemo, createdAt: { $gte: d1 } }),
    Estate.countDocuments(notDemo),
    Subscription.countDocuments({ status: 'trial' }),
    Subscription.countDocuments({ status: 'active' }),
    Subscription.countDocuments({ status: 'trial', trialEndsAt: { $gte: now, $lte: new Date(+now + 3 * DAY) } }),
    DemoBooking.countDocuments({ status: 'booked', start: { $gte: now } }),
    DemoBooking.countDocuments({ status: 'booked', createdAt: { $gte: d7 } }),
    Prospect.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Prospect.countDocuments({ emailSentAt: { $gte: d1 } }),
    Prospect.countDocuments({ createdAt: { $gte: d1 } }),
    Article.countDocuments({ status: 'published', publishedAt: { $gte: d1, $lte: now } }),
    Article.countDocuments({ status: 'published', publishedAt: { $gte: d7, $lte: now } }),
    SocialPost.countDocuments({ status: 'posted', postedAt: { $gte: d1 } }),
    SocialPost.countDocuments({ status: 'posted', postedAt: { $gte: d7 } }),
    SocialPost.countDocuments({ status: { $in: ['draft', 'failed'] }, $or: [{ renderStatus: 'failed' }, { status: 'failed' }], updatedAt: { $gte: d1 } }),
    SocialPost.countDocuments({ status: 'posted', postAs: 'video', postedAt: { $gte: d7 } }),
  ]);
  const prospects = Object.fromEntries(prospectsByStatus.map((x) => [x._id, x.n]));
  // The plan's goal: 25 paying Lagos estates by 13 March 2027.
  const lagos = await Estate.find({ ...notDemo, $or: [{ state: /lagos/i }, { city: /lagos|lekki|ajah|ikoyi|victoria island|ikeja|magodo|gbagada|surulere|yaba/i }, { address: /lagos/i }] }).select('_id site.type').lean();
  const lagosEstates = lagos.filter((e) => !e.site?.type || e.site.type === 'estate').map((e) => e._id);
  const revenue = await revenueSnapshot(now);
  // Paying means paying cash: a free launch-promo comp is not a customer yet.
  const lagosSet = new Set(lagosEstates.map(String));
  const payingLagos = revenue.paying.filter((x) => lagosSet.has(x.estate)).length;
  const goal = { payingLagos, compedLagos: revenue.comped.filter((x) => lagosSet.has(x.estate)).length, target: 25, deadline: '2027-03-13', daysLeft: Math.max(0, Math.ceil((new Date('2027-03-13T00:00:00+01:00') - now) / DAY)), lagosEstates: lagosEstates.length };
  return {
    at: now,
    site: { views24, views7, viewsPrev7, viewsChange: pct(views7, viewsPrev7), visitors7: uniq7, visitorsPrev7: uniqPrev7, visitorsChange: pct(uniq7, uniqPrev7), pages, channels, referrers, countries },
    signups: { estates24, estates7, estatesTotal, trials, active, trialsEnding },
    demos: { upcoming: demosUpcoming, booked7: demos7 },
    sales: { prospects, total: Object.values(prospects).reduce((a, b) => a + b, 0), contacted24, newProspects24 },
    content: { articles24, articles7 },
    social: { posted24, posted7, reels7, failed24: failedSocial },
    goal,
    revenue: { ...revenue, paying: revenue.paying.length, comped: revenue.comped.length, compsEnding: revenue.comped.filter((x) => x.endsAt && new Date(x.endsAt) - now < 45 * DAY).map((x) => ({ name: x.name, endsAt: x.endsAt, worth: x.worth })) },
  };
}

// ── Revenue: the ₦2bn target for 2027 ───────────────────────────────
// Monthly recurring revenue from subscriptions paying cash (plan price by
// cycle and billing model), the comps that could convert, the dues money
// flowing through Paystack, and the gap to Michael's target.
const TARGET_2027 = 2_000_000_000;
async function revenueSnapshot(now = new Date()) {
  const Plan = require('../../models/Plan');
  const Payment = require('../../models/Payment');
  const [subs, plans, dues30] = await Promise.all([
    Subscription.find({ status: 'active' }).populate('estateId', 'name isDemo').lean(),
    Plan.find({}).lean(),
    Payment.aggregate([{ $match: { status: 'paid', paidAt: { $gte: new Date(now - 30 * DAY) } } }, { $group: { _id: '$method', n: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
  ]);
  const plan = new Map(plans.map((p) => [String(p._id), p]));
  const monthly = (s, planId) => {
    if (s.free) return 0;
    if (s.agreedAmount != null && !planId) return s.cycle === 'annual' ? Math.round(s.agreedAmount / 12) : s.agreedAmount;
    const p = plan.get(String(planId || s.planId));
    if (!p) return 0;
    if (s.billingModel === 'per_resident') return (p.price?.perResident || 0) * (s.residentCount || 0);
    return s.cycle === 'annual' ? Math.round((p.price?.annual || 0) / 12) : p.price?.monthly || 0;
  };
  const paying = [], comped = [];
  for (const s of subs.filter((x) => x.estateId && !x.estateId.isDemo)) {
    const comp = s.comp?.isActive && (!s.comp.expiresAt || new Date(s.comp.expiresAt) > now);
    const row = { estate: String(s.estateId._id), name: s.estateId.name };
    if (comp) comped.push({ ...row, endsAt: s.comp.expiresAt || null, worth: monthly(s, s.comp.planId || s.planId) });
    else paying.push({ ...row, mrr: monthly(s) });
  }
  const mrr = paying.reduce((n, x) => n + x.mrr, 0);
  const avgPrice = Math.round(plans.filter((p) => p.price?.monthly > 0).reduce((n, p, _, a) => n + p.price.monthly / a.length, 0)) || 50_000;
  const need = Math.round(TARGET_2027 / 12);
  return {
    target2027: TARGET_2027, mrr, arr: mrr * 12, needMonthly: need, gapMonthly: Math.max(0, need - mrr),
    estatesNeeded: Math.ceil(need / (avgPrice || 1)), avgPlanPrice: avgPrice,
    plans: plans.filter((p) => p.price?.monthly > 0).map((p) => `${p.name} ₦${p.price.monthly.toLocaleString()}/month`),
    compedWorth: comped.reduce((n, x) => n + x.worth, 0),
    dues30: { count: dues30.reduce((n, x) => n + x.n, 0), amount: dues30.reduce((n, x) => n + x.amount, 0), viaPaystack: dues30.find((x) => x._id === 'paystack')?.amount || 0 },
    paying, comped,
  };
}
const naira = (n) => `₦${Math.round(n || 0).toLocaleString('en-NG')}`;

// Sites that signed up but aren't using it: no visitor passes in 7 days.
async function quietSites(now = new Date()) {
  const estates = await Estate.find({ isDemo: { $ne: true }, isActive: true }).select('name createdAt managerId').populate('managerId', 'name email').lean();
  const busy = new Set((await Visitor.distinct('estateId', { createdAt: { $gte: new Date(now - 7 * DAY) } })).map(String));
  const subs = new Map((await Subscription.find({ estateId: { $in: estates.map((e) => e._id) } }).select('estateId status trialEndsAt updatedAt').lean()).map((s) => [String(s.estateId), s]));
  return estates.filter((e) => !busy.has(String(e._id))).map((e) => ({
    id: String(e._id), name: e.name, manager: e.managerId?.name || '', email: e.managerId?.email || '',
    status: subs.get(String(e._id))?.status || 'none', trialEndsAt: subs.get(String(e._id))?.trialEndsAt || null,
    ageDays: Math.round((now - new Date(e.createdAt)) / DAY),
    subUpdatedAt: subs.get(String(e._id))?.updatedAt || null,
  }));
}

// A few lines of the snapshot for prompts and reports.
function brief(m) {
  const c = (n) => (n > 0 ? `+${n}%` : `${n}%`);
  const r = m.revenue;
  return [
    ...(r ? [`REVENUE (target ${naira(r.target2027)} in 2027 = ${naira(r.needMonthly)} a month): MRR now ${naira(r.mrr)} from ${r.paying} paying site${r.paying === 1 ? '' : 's'}; gap ${naira(r.gapMonthly)}/month ≈ ${r.estatesNeeded.toLocaleString()} estates at the average plan (${naira(r.avgPlanPrice)}). ${r.comped} site${r.comped === 1 ? ' is' : 's are'} on a free comp worth ${naira(r.compedWorth)}/month if converted${r.compsEnding.length ? `; comps ending within 45 days: ${r.compsEnding.map((x) => `${x.name} (${new Date(x.endsAt).toDateString()}, ${naira(x.worth)}/mo)`).join(', ')}` : ''}. Dues collected through the app in 30 days: ${r.dues30.count} payments, ${naira(r.dues30.amount)} (${naira(r.dues30.viaPaystack)} via Paystack). Plans: ${r.plans.join(', ')}.`] : []),
    `GOAL: ${m.goal.payingLagos} of ${m.goal.target} paying Lagos estates (cash, not comps; ${m.goal.compedLagos || 0} more on free comps), ${m.goal.daysLeft} days left (deadline ${m.goal.deadline}). ${m.goal.lagosEstates} Lagos estates signed up in total.`,
    `Website (area-connector.com): ${m.site.views24} page views in the last 24 h; ${m.site.views7} in 7 days (${c(m.site.viewsChange)} vs the week before); ${m.site.visitors7} unique visitors in 7 days (${c(m.site.visitorsChange)}).`,
    `Where visitors come from (7 days): ${m.site.channels.map((x) => `${x.key} ${x.n}`).join(', ') || 'no data'}. Top referrers: ${m.site.referrers.map((x) => `${x.key} ${x.n}`).join(', ') || 'none'}.`,
    `Top pages (7 days): ${m.site.pages.map((x) => `${x.key} ${x.n}`).join(', ') || 'none'}.`,
    `Sign-ups: ${m.signups.estates24} new sites in 24 h, ${m.signups.estates7} in 7 days, ${m.signups.estatesTotal} in total. ${m.signups.trials} on trial, ${m.signups.active} paying, ${m.signups.trialsEnding} trials end within 3 days.`,
    `Demos: ${m.demos.upcoming} upcoming, ${m.demos.booked7} booked in the last 7 days.`,
    `Sales pipeline: ${m.sales.total} prospects (${Object.entries(m.sales.prospects).map(([k, v]) => `${k} ${v}`).join(', ')}); ${m.sales.newProspects24} found and ${m.sales.contacted24} emailed in 24 h.`,
    `Content: ${m.content.articles24} blog articles in 24 h, ${m.content.articles7} in 7 days.`,
    `Social (Instagram): ${m.social.posted24} posts in 24 h, ${m.social.posted7} in 7 days (${m.social.reels7} Reels); ${m.social.failed24} failed in 24 h.`,
  ].join('\n');
}

module.exports = { snapshot, quietSites, brief, revenueSnapshot, naira, TARGET_2027 };
