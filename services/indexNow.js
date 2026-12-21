// Tells Bing (and through it DuckDuckGo, Yahoo and ChatGPT search) about new
// or changed pages on area-connector.com straight away, instead of waiting
// for a crawl. The key file is landing/public/<KEY>.txt.

const SITE = 'https://area-connector.com';
const KEY = process.env.INDEXNOW_KEY || '0d2ad812efc30682a2c9ba0614b8eea1';

async function submit(paths = []) {
  const urlList = [...new Set(paths.map((p) => (String(p).startsWith('http') ? p : `${SITE}${p}`)))].slice(0, 10000);
  if (!urlList.length) return 0;
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ host: 'area-connector.com', key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList }),
  });
  if (res.status >= 300) throw new Error(`IndexNow ${res.status}`);
  return urlList.length;
}

// After a publish: wait for the Netlify rebuild to put the page live first.
function submitLater(paths, ms = 10 * 60e3) {
  setTimeout(() => submit(paths).catch((e) => console.warn('[indexnow]', e.message)), ms).unref?.();
}

module.exports = { submit, submitLater };
