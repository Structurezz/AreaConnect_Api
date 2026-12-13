// The AreaConnector demo site (scripts/setupDemoSite.js): a real estate on
// the platform, flagged Estate.isDemo, whose accounts live on our own
// domain (@demo.area-connector.com) and are driven by the social journey
// recorder (services/social/journeys.js).
//
// Nothing about it may reach a real person or skew the numbers:
//   - emails to @demo.area-connector.com addresses are dropped
//     (services/emailService.js), so no bounces hurt our sender domain;
//   - visitor passes on a demo estate never email / SMS the visitor
//     (controllers/visitorController.js);
//   - the super-admin live feed ignores demo estates (socketService
//     emitPlatform), and platform stats / estate lists leave them out unless
//     asked (?includeDemo=1).

const DEMO_DOMAIN = 'demo.area-connector.com';
const CONFIG_KEY = 'social.demoAccounts';

const isDemoEmail = (addr) => new RegExp(`@${DEMO_DOMAIN.replace(/\./g, '\\.')}>?$`, 'i').test(String(addr || '').trim());

// Demo estate ids, cached for a few minutes (sync checks use the cache).
let cache = { ids: new Set(), at: 0 };
let loading = null;
async function demoEstateIds() {
  if (Date.now() - cache.at < 5 * 60_000) return cache.ids;
  if (!loading) {
    loading = require('../models/Estate').find({ isDemo: true }).select('_id').lean()
      .then((rows) => { cache = { ids: new Set(rows.map((r) => String(r._id))), at: Date.now() }; return cache.ids; })
      .catch(() => cache.ids)
      .finally(() => { loading = null; });
  }
  return loading;
}
// Sync: true when the estate is known to be a demo one (refreshes the cache
// in the background).
function isDemoEstateSync(id) {
  if (Date.now() - cache.at >= 5 * 60_000) demoEstateIds().catch(() => {});
  return Boolean(id) && cache.ids.has(String(id?._id || id));
}
async function isDemoEstate(id) {
  if (!id) return false;
  return (await demoEstateIds()).has(String(id?._id || id));
}
// Mongo filter for estate-keyed queries: leave demo estates out.
async function notDemo(field = 'estateId') {
  const ids = [...(await demoEstateIds())];
  return ids.length ? { [field]: { $nin: ids.map((i) => new (require('mongoose').Types.ObjectId)(i)) } } : {};
}
const includeDemo = (req) => ['1', 'true'].includes(String(req?.query?.includeDemo || ''));

module.exports = { DEMO_DOMAIN, CONFIG_KEY, isDemoEmail, demoEstateIds, isDemoEstate, isDemoEstateSync, notDemo, includeDemo };
