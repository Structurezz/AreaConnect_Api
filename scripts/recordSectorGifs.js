// Records landing SectorPhone (ads.html?phone=sector-<type>) as Tunde's pitch GIFs (assets/email/sector-<type>.gif).
// Run the landing dev server (npx vite --port 5199), then: node scripts/recordSectorGifs.js http://localhost:5199 assets/email [types...]
// usage: node record-sector-gifs.js <studioBase> <outDir> [types...]
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const [base, outDir, ...only] = process.argv.slice(2);
const TYPES = only.length ? only : ['school', 'university', 'hotel', 'hospital', 'industrial', 'estate'];
const LOOP = 13800, FPS = 10, STEP = 1000 / FPS;

const FAKE_CLOCK = `(() => {
  let now = 0, id = 1; const start = Date.now(); const timers = new Map(); const RealDate = Date;
  window.__clock = { tick(ms) {
    const until = now + ms;
    for (let g = 0; g < 20000; g++) { let nk = null, nt = null;
      for (const [k, t] of timers) if (t.at <= until && (!nt || t.at < nt.at)) { nk = k; nt = t; }
      if (!nt) break; now = nt.at; if (nt.every) nt.at += nt.every; else timers.delete(nk);
      try { nt.fn(...nt.args); } catch (e) { console.error(e); } }
    now = until;
    for (const a of document.getAnimations()) { if (a.__born == null) { a.__born = now - ms; a.pause(); } a.currentTime = now - a.__born; const end = a.effect && a.effect.getComputedTiming().endTime; if (end != null && isFinite(end) && a.currentTime >= end && !a.__done) { a.__done = true; a.finish(); } }
  } };
  window.setTimeout = (fn, ms = 0, ...args) => { const k = id++; timers.set(k, { fn: typeof fn === 'function' ? fn : () => {}, at: now + Math.max(0, +ms || 0), args }); return k; };
  window.setInterval = (fn, ms = 0, ...args) => { const k = id++; ms = Math.max(1, +ms || 1); timers.set(k, { fn, at: now + ms, every: ms, args }); return k; };
  window.clearTimeout = window.clearInterval = (k) => timers.delete(k);
  window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [start + now])); } static now() { return start + now; } };
  performance.now = () => now;
})();`;

(async () => {
  const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, protocolTimeout: 600000, args: ['--hide-scrollbars', '--font-render-hinting=none'] });
  for (const type of TYPES) {
    const page = await b.newPage();
    await page.setViewport({ width: 380, height: 660, deviceScaleFactor: 1.5 });
    await page.evaluateOnNewDocument(FAKE_CLOCK);
    await page.goto(`${base}/ads.html?phone=sector-${type}`, { waitUntil: 'networkidle2', timeout: 60000 });
    await page.evaluate(async () => { await document.fonts.ready; });
    const step = (ms) => page.evaluate((m) => { window.__clock.tick(m); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, ms);
    await step(50);
    // Crop to the phone's dark frame.
    const clip = await page.evaluate(() => {
      const el = [...document.querySelectorAll('#phone div')].find((d) => d.className.includes('rounded-[2.6rem]'));
      const r = el.getBoundingClientRect();
      return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) };
    });
    const dir = fs.mkdtempSync(path.join(outDir, `f-${type}-`));
    const n = Math.round(LOOP / STEP);
    for (let i = 0; i < n; i++) {
      for (let t = 0; ; t++) {
        try { await page.screenshot({ path: path.join(dir, `f${String(i).padStart(4, '0')}.png`), clip }); break; } catch (e) { if (t >= 3) throw e; }
      }
      await step(STEP);
    }
    await page.close();
    const out = path.join(outDir, `sector-${type}.gif`);
    const vf = `fps=${FPS},scale=300:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%04d.png'), '-vf', vf, '-loop', '0', out]);
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(type, clip, `${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
