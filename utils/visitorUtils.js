// Helpers for the landing-site visitor analytics (models/Visit.js,
// routes/track.js, controllers/visitorAnalyticsController.js): bot filtering,
// UA sniffing, traffic-channel classification, country lookup, IP hashing
// and the SiteVisit → Visit conversion used by the old beacon and the
// backfill script.
//
// Privacy: raw IPs are never stored. ipHash is a salted HMAC (same salt as
// the original SiteVisit beacon, so hashes match across both collections).
const crypto = require('crypto');
const axios = require('axios');

const SALT = process.env.ANALYTICS_IP_SALT || 'areaconnect-visitor-salt-v1';
const hashIp = (ip) => crypto.createHmac('sha256', SALT).update(String(ip || '')).digest('hex').slice(0, 24);

const clientIp = (req) => {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return req.ip || req.connection?.remoteAddress || '';
};

// Our own sites: a referrer from one of these is internal navigation.
const SELF_HOST_RE = /(^|\.)(area-connector\.com|areaconnect\.pro)$|\.up\.railway\.app$|^(localhost|127\.0\.0\.1)(:|$)/;

// Crawlers, link previewers, SEO tools and headless browsers — same list the
// original SiteVisit beacon used, plus the BritBooks additions.
const BOT_PATTERN = 'bot|crawl|spider|slurp|facebookexternalhit|meta-|headless|lighthouse|pagespeed|preview|prerender|python|curl|wget|axios|node-fetch|go-http|java/|okhttp|phantom|puppeteer|playwright|selenium|semrush|ahrefs|mj12|dataprovider|petal|yandex|baidu|applebot|uptime|monitor|scanner|scrapy|httpclient';
const BOT_RE = new RegExp(BOT_PATTERN, 'i');

// 2000x2000 / 0x0 screens come from headless scanners posing as Chrome.
function isBot(ua = '', screen) {
  if (!ua || BOT_RE.test(ua)) return true;
  if (screen && ((screen.w === 2000 && screen.h === 2000) || screen === '2000x2000' || screen === '0x0')) return true;
  return false;
}

// "Chrome 142", "Safari 18.3" … for the browser-version breakdown.
function browserVersion(l, browser) {
  const re = {
    Edge: /edg(?:e|a|ios)?\/(\d+)/, 'Samsung Internet': /samsungbrowser\/(\d+)/, Opera: /opr\/(\d+)/,
    Firefox: /(?:firefox|fxios)\/(\d+)/, Chrome: /(?:chrome|crios)\/(\d+)/, Safari: /version\/(\d+(?:\.\d+)?)/,
  }[browser];
  const m = re && l.match(re);
  return m ? m[1] : '';
}

function osVersion(l, os) {
  let m;
  if (os === 'iOS' && (m = l.match(/os (\d+)[_.](\d+)/))) return `${m[1]}.${m[2]}`;
  if (os === 'Android' && (m = l.match(/android (\d+(?:\.\d+)?)/))) return m[1];
  if (os === 'Windows' && /windows nt 10/.test(l)) return '10/11';
  if (os === 'macOS' && (m = l.match(/mac os x (\d+)[_.](\d+)/))) return `${m[1]}.${m[2]}`;
  return '';
}

// Phone/tablet model where the UA still carries one (Android, mostly).
function deviceModel(s) {
  if (/iphone/i.test(s)) return 'iPhone';
  if (/ipad/i.test(s)) return 'iPad';
  const m = s.match(/Android [\d.]+; (?:[a-z]{2}[-_][a-z]{2}; )?([^;)]+?)(?: Build\/|\))/i);
  const model = m?.[1]?.trim();
  return model && model !== 'K' && !/^wv$/i.test(model) ? model.slice(0, 60) : '';
}

function parseUserAgent(ua = '') {
  const s = String(ua);
  const l = s.toLowerCase();

  let type = 'desktop';
  if (/ipad|tablet|playbook|silk/.test(l) || (/android/.test(l) && !/mobile/.test(l))) type = 'tablet';
  else if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/.test(l)) type = 'mobile';

  let os = 'Other';
  if (/iphone|ipad|ipod/.test(l)) os = 'iOS';
  else if (l.includes('android')) os = 'Android';
  else if (l.includes('windows')) os = 'Windows';
  else if (l.includes('cros')) os = 'ChromeOS';
  else if (l.includes('mac os') || l.includes('macintosh')) os = 'macOS';
  else if (l.includes('linux')) os = 'Linux';

  let browser = 'Other';
  if (l.includes('edg/') || l.includes('edgios') || l.includes('edga/')) browser = 'Edge';
  else if (l.includes('samsungbrowser')) browser = 'Samsung Internet';
  else if (l.includes('opr/') || l.includes('opera')) browser = 'Opera';
  else if (l.includes('fban') || l.includes('fbav') || l.includes('instagram')) browser = 'In-app (Meta)';
  else if (l.includes('firefox/') || l.includes('fxios')) browser = 'Firefox';
  else if (l.includes('chrome/') || l.includes('crios')) browser = 'Chrome';
  else if (l.includes('safari/')) browser = 'Safari';

  return { type, os, browser, browserVersion: browserVersion(l, browser), osVersion: osVersion(l, os), model: deviceModel(s) };
}

function hostOf(url = '') {
  const m = String(url).trim().match(/^https?:\/\/([^/?#]+)/i);
  return (m ? m[1] : String(url).trim()).toLowerCase().replace(/^www\./, '').slice(0, 200);
}

const SEARCH_RE = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|ecosia\.org|yandex\.[a-z.]+|baidu\.com|startpage\.com|search\.brave\.com|qwant\.com|aol\.com|chatgpt\.com|perplexity\.ai)$/;
const SOCIAL_RE = /(^|\.)(facebook\.com|fb\.me|instagram\.com|t\.co|twitter\.com|x\.com|linkedin\.com|lnkd\.in|pinterest\.[a-z.]+|reddit\.com|tiktok\.com|youtube\.com|youtu\.be|threads\.net|whatsapp\.com|wa\.me|snapchat\.com|bsky\.app|nairaland\.com)$/;
const EMAIL_RE = /(^|\.)(mail\.google\.com|outlook\.(live|office)\.com|mail\.yahoo\.com|resend\.(com|dev))$/;

// Channel for a pageview, from its utm tags and referrer host.
function classifyChannel({ refHost = '', utm = {}, referrer = '' }) {
  const medium = (utm.medium || '').toLowerCase();
  const source = (utm.source || '').toLowerCase();
  const ref = String(referrer).toLowerCase();

  if (/^(cpc|ppc|paid|paidsearch|paid_search|cpm|display|paid_social)$/.test(medium) || /\(ads\)/.test(ref)) {
    return 'Paid';
  }
  if (medium === 'email' || /newsletter|email|resend|campaign_email/.test(source)) return 'Email';
  if (/social/.test(medium)) return 'Social';
  if (!refHost) {
    if (source) {
      if (SEARCH_RE.test(source) || /^(google|bing|duckduckgo|yahoo|ecosia|chatgpt|perplexity)$/.test(source)) return 'Organic search';
      if (SOCIAL_RE.test(source) || /^(facebook|instagram|ig|twitter|x|tiktok|pinterest|reddit|linkedin|youtube|whatsapp|wa)$/.test(source)) return 'Social';
      return 'Referral';
    }
    return 'Direct';
  }
  if (SELF_HOST_RE.test(refHost)) return 'Internal';
  if (SEARCH_RE.test(refHost)) return 'Organic search';
  if (SOCIAL_RE.test(refHost) || /^(m|l|lm)\.facebook\.com$/.test(refHost)) return 'Social';
  if (EMAIL_RE.test(refHost)) return 'Email';
  return 'Referral';
}

// IANA timezone → ISO country. Africa first (most of our audience), then the
// usual diaspora / VPN-exit zones; anything else falls back to the browser
// language's region.
const TZ_COUNTRY = {
  'Africa/Lagos': 'NG', 'Africa/Accra': 'GH', 'Africa/Nairobi': 'KE', 'Africa/Johannesburg': 'ZA', 'Africa/Cairo': 'EG',
  'Africa/Casablanca': 'MA', 'Africa/Kampala': 'UG', 'Africa/Dar_es_Salaam': 'TZ', 'Africa/Addis_Ababa': 'ET', 'Africa/Harare': 'ZW',
  'Africa/Lusaka': 'ZM', 'Africa/Kigali': 'RW', 'Africa/Douala': 'CM', 'Africa/Abidjan': 'CI', 'Africa/Dakar': 'SN', 'Africa/Tunis': 'TN',
  'Africa/Algiers': 'DZ', 'Africa/Porto-Novo': 'BJ', 'Africa/Lome': 'TG', 'Africa/Niamey': 'NE', 'Africa/Ndjamena': 'TD',
  'Africa/Freetown': 'SL', 'Africa/Monrovia': 'LR', 'Africa/Banjul': 'GM', 'Africa/Conakry': 'GN', 'Africa/Bamako': 'ML',
  'Africa/Ouagadougou': 'BF', 'Africa/Kinshasa': 'CD', 'Africa/Lubumbashi': 'CD', 'Africa/Luanda': 'AO', 'Africa/Maputo': 'MZ',
  'Africa/Windhoek': 'NA', 'Africa/Gaborone': 'BW', 'Africa/Khartoum': 'SD', 'Africa/Tripoli': 'LY', 'Africa/Libreville': 'GA',
  'Africa/Malabo': 'GQ', 'Africa/Brazzaville': 'CG', 'Africa/Blantyre': 'MW', 'Indian/Mauritius': 'MU',
  'Europe/London': 'GB', 'Europe/Belfast': 'GB', 'Europe/Jersey': 'JE', 'Europe/Guernsey': 'GG', 'Europe/Isle_of_Man': 'IM',
  'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE', 'Europe/Madrid': 'ES', 'Europe/Lisbon': 'PT', 'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL', 'Europe/Brussels': 'BE', 'Europe/Luxembourg': 'LU', 'Europe/Zurich': 'CH', 'Europe/Vienna': 'AT',
  'Europe/Copenhagen': 'DK', 'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO', 'Europe/Helsinki': 'FI', 'Europe/Warsaw': 'PL',
  'Europe/Prague': 'CZ', 'Europe/Budapest': 'HU', 'Europe/Bucharest': 'RO', 'Europe/Sofia': 'BG', 'Europe/Athens': 'GR',
  'Europe/Istanbul': 'TR', 'Asia/Istanbul': 'TR', 'Europe/Kiev': 'UA', 'Europe/Kyiv': 'UA', 'Europe/Moscow': 'RU', 'Europe/Malta': 'MT',
  'Asia/Nicosia': 'CY', 'Europe/Nicosia': 'CY',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Phoenix': 'US', 'America/Los_Angeles': 'US',
  'America/Anchorage': 'US', 'Pacific/Honolulu': 'US', 'America/Detroit': 'US', 'America/Boise': 'US', 'America/Indiana/Indianapolis': 'US',
  'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Edmonton': 'CA', 'America/Winnipeg': 'CA', 'America/Halifax': 'CA',
  'America/Mexico_City': 'MX', 'America/Sao_Paulo': 'BR', 'America/Argentina/Buenos_Aires': 'AR', 'America/Bogota': 'CO',
  'America/Jamaica': 'JM', 'America/Port_of_Spain': 'TT',
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU', 'Pacific/Auckland': 'NZ',
  'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Karachi': 'PK', 'Asia/Dhaka': 'BD', 'Asia/Dubai': 'AE', 'Asia/Riyadh': 'SA',
  'Asia/Qatar': 'QA', 'Asia/Kuwait': 'KW', 'Asia/Bahrain': 'BH', 'Asia/Muscat': 'OM', 'Asia/Jerusalem': 'IL', 'Asia/Tel_Aviv': 'IL',
  'Asia/Singapore': 'SG', 'Asia/Kuala_Lumpur': 'MY', 'Asia/Jakarta': 'ID', 'Asia/Manila': 'PH', 'Asia/Bangkok': 'TH',
  'Asia/Hong_Kong': 'HK', 'Asia/Shanghai': 'CN', 'Asia/Tokyo': 'JP', 'Asia/Seoul': 'KR',
};

function countryFrom({ cfCountry, tz, lang }) {
  if (cfCountry && /^[A-Z]{2}$/.test(cfCountry) && cfCountry !== 'XX') return cfCountry;
  if (tz && TZ_COUNTRY[tz]) return TZ_COUNTRY[tz];
  const m = String(lang || '').match(/^[a-z]{2,3}-([A-Z]{2})$/);
  return m ? m[1] : '';
}
const countryFromTz = (tz) => TZ_COUNTRY[tz] || '';

// IP → country/city via ip-api.com (free tier, 45 req/min from one IP) —
// the same best-effort lookup the SiteVisit beacon has always used.
async function resolveGeo(ip) {
  if (!ip || ip === '127.0.0.1' || ip === '::1') return null;
  try {
    const { data } = await axios.get(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,countryCode,regionName,city,isp,proxy,hosting`,
      { timeout: 2500 },
    );
    if (data?.status !== 'success') return null;
    return {
      country: data.country || '',
      countryCode: data.countryCode || '',
      region: data.regionName || '',
      city: data.city || '',
      isp: data.isp || '',
      proxy: !!data.proxy,
      hosting: !!data.hosting,
    };
  } catch {
    return null;
  }
}

// ── Landing site structure ──────────────────────────────────────────────
const SECTOR_PAGES = { '/estates': 'Estates', '/universities': 'Universities', '/schools': 'Schools', '/hotels': 'Hotels', '/industries': 'Industries', '/hospitals': 'Hospitals' };
const PRODUCT_PAGES = { '/admin': 'AreaConnector Admin', '/mates': 'AreaMates', '/guard': 'AreaGuards' };
// "Intent" pages for the funnel: pricing, a solution or a product page.
const INTENT_RE = /^\/(pricing|estates|universities|schools|hotels|industries|hospitals|admin|mates|guard|features)\/?$/;
const BLOG_ARTICLE_RE = /^\/blog\/[^/]+/;

function pageGroup(p = '') {
  if (p === '/' || p === '') return 'Home';
  if (p === '/pricing') return 'Pricing';
  if (SECTOR_PAGES[p]) return 'Solutions';
  if (PRODUCT_PAGES[p]) return 'Products';
  if (p === '/features') return 'Features';
  if (p === '/get-started') return 'Get started';
  if (p === '/contact') return 'Contact & demo';
  if (BLOG_ARTICLE_RE.test(p)) return 'Blog articles';
  if (p.startsWith('/blog')) return 'Blog index';
  if (/^\/(about|careers|press)$/.test(p)) return 'Company';
  if (/^\/(privacy|terms|cookies|security)$/.test(p)) return 'Legal & trust';
  return 'Other';
}

// ── SiteVisit (old beacon) → Visit pageview ─────────────────────────────
// Used by the old /api/analytics/visit endpoint (dual-write, so cached old
// landing builds still show up) and by scripts/backfillVisits.js. The
// pageviewId "sv-<SiteVisit _id>" makes both idempotent.
function siteVisitToVisit(sv) {
  const ua = sv.userAgent || '';
  const [w, h] = String(sv.screen || '').split('x').map(Number);
  const screen = w > 0 && h > 0 ? { w, h } : undefined;
  const referrer = sv.referrer || '';
  const refHost = /^https?:\/\//i.test(referrer) ? hostOf(referrer) : '';
  const utm = {
    source: (sv.utm?.source || '').toLowerCase(), medium: (sv.utm?.medium || '').toLowerCase(),
    campaign: sv.utm?.campaign || '', term: sv.utm?.term || '', content: sv.utm?.content || '',
  };
  const path = String(sv.path || '/').slice(0, 500);
  const tzCountry = countryFromTz(sv.timezone);
  // A VPN / datacenter IP geolocates to the server, not the person.
  const masked = sv.proxy || sv.hosting;
  const country = (masked ? tzCountry || sv.countryCode : sv.countryCode || tzCountry) || countryFrom({ lang: sv.language }) || '';
  const at = sv.visitedAt || new Date();
  return {
    timestamp: at,
    lastSeen: at,
    kind: 'pageview',
    source: 'legacy',
    // No persistent id in the old beacon: the hashed IP stands in for the visitor.
    visitorId: sv.ipHash ? `ip-${sv.ipHash}` : `sv-${sv._id}`,
    sessionId: sv.sessionId || `sv-${sv._id}`,
    pageviewId: `sv-${sv._id}`,
    path,
    pathname: path.split(/[?#]/)[0] || '/',
    title: '',
    referrer,
    refHost,
    channel: classifyChannel({ refHost, utm, referrer }),
    utm,
    device: parseUserAgent(ua),
    screen,
    lang: sv.language || '',
    tz: sv.timezone || '',
    country,
    geo: { city: sv.city || '', region: sv.region || '', isp: sv.isp || '', proxy: !!sv.proxy, hosting: !!sv.hosting },
    ipHash: sv.ipHash || '',
    userAgent: ua.slice(0, 400),
  };
}

module.exports = {
  hashIp, clientIp, isBot, BOT_PATTERN, parseUserAgent, hostOf, classifyChannel, countryFrom, countryFromTz, resolveGeo,
  SECTOR_PAGES, PRODUCT_PAGES, INTENT_RE, BLOG_ARTICLE_RE, pageGroup, siteVisitToVisit, SELF_HOST_RE,
};
