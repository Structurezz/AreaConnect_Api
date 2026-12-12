// Renders social posts in Chrome from the landing ad studio
// (area-connector.com/ads.html?social=<spec>), so every post uses the real
// app mockups from the landing page — nothing is redrawn here.
//
//   still: the post after its entrance animations, 1080×1350 PNG (feed) or
//          1080×1080 (square)
//   video: a Reel, 1080×1920 (story) or 1080×1350 (feed) MP4 at 30 fps. The
//          mockups animate on timers and CSS; a fake clock injected before the
//          page loads steps both frame by frame, so videos are smooth however
//          slow the machine is.
//
// Env vars:
//   STUDIO_URL    The ad studio. Default https://area-connector.com/ads.html
//   CHROME_PATH   Chrome / Chromium binary. Default: found on PATH (the
//                 Dockerfile installs chromium) or the macOS app.
//   FFMPEG_PATH   Default: ffmpeg on PATH

const { existsSync } = require('fs');
const { mkdtemp, rm, readFile } = require('fs/promises');
const { tmpdir } = require('os');
const { join } = require('path');
const { execFile, execFileSync } = require('child_process');

const STUDIO_URL = (process.env.STUDIO_URL || 'https://area-connector.com/ads.html').replace(/\?.*$/, '');
const SIZES = { feed: [720, 900], story: [720, 1280], square: [720, 720] };
const SCALE = 1.5; // 720 CSS px → 1080 px
const FPS = 30;

const encodeSpec = (spec) => Buffer.from(JSON.stringify(spec), 'utf8').toString('base64url');
const studioUrl = (spec) => `${STUDIO_URL}?social=${encodeSpec(spec)}`;

function which(bin) {
  try { return execFileSync('sh', ['-c', `command -v ${bin}`], { encoding: 'utf8' }).trim() || null; } catch { return null; }
}

let chromePath;
function findChrome() {
  if (chromePath !== undefined) return chromePath;
  const candidates = [
    process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH,
    which('chromium'), which('chromium-browser'), which('google-chrome'), which('google-chrome-stable'),
    '/usr/bin/chromium-browser', '/usr/bin/chromium', '/usr/lib/chromium/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  chromePath = candidates.find((p) => existsSync(p)) || null;
  return chromePath;
}
const ffmpegPath = () => process.env.FFMPEG_PATH || which('ffmpeg');

function rendererStatus() {
  return { chrome: Boolean(findChrome()), chromePath: findChrome(), ffmpeg: Boolean(ffmpegPath()), studioUrl: STUDIO_URL };
}

// Installed in the page before any of its scripts run.
const FAKE_CLOCK = `(() => {
  let now = 0, id = 1;
  const start = Date.now();
  const timers = new Map();
  const RealDate = Date;
  window.__clock = {
    tick(ms) {
      const until = now + ms;
      for (let guard = 0; guard < 20000; guard++) {
        let nk = null, nt = null;
        for (const [k, t] of timers) if (t.at <= until && (!nt || t.at < nt.at)) { nk = k; nt = t; }
        if (!nt) break;
        now = nt.at;
        if (nt.every) nt.at += nt.every; else timers.delete(nk);
        try { nt.fn(...nt.args); } catch (e) { console.error(e); }
      }
      now = until;
      for (const a of document.getAnimations()) {
        if (a.__born == null) { a.__born = now - ms; a.pause(); }
        a.currentTime = now - a.__born;
      }
    },
  };
  window.setTimeout = (fn, ms = 0, ...args) => { const k = id++; timers.set(k, { fn: typeof fn === 'function' ? fn : () => {}, at: now + Math.max(0, +ms || 0), args }); return k; };
  window.setInterval = (fn, ms = 0, ...args) => { const k = id++; ms = Math.max(1, +ms || 1); timers.set(k, { fn, at: now + ms, every: ms, args }); return k; };
  window.clearTimeout = window.clearInterval = (k) => timers.delete(k);
  window.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [start + now])); } static now() { return start + now; } };
  performance.now = () => now;
})();`;

// One Chrome for the whole process, started on first use; renders run one
// at a time (Chrome on a small server can't do two videos at once).
let browserP = null;
let idleTimer = null;
async function browser() {
  const exe = findChrome();
  if (!exe) throw new Error('No Chrome on this server — set CHROME_PATH (the Dockerfile installs chromium)');
  if (!browserP) {
    const puppeteer = require('puppeteer-core');
    browserP = puppeteer.launch({
      executablePath: exe,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--font-render-hinting=none', '--disable-gpu'],
    }).catch((err) => { browserP = null; throw err; });
  }
  return browserP;
}
// Close Chrome after 5 idle minutes to give the memory back.
function scheduleClose() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(async () => {
    const b = browserP && (await browserP.catch(() => null));
    browserP = null;
    if (b) await b.close().catch(() => {});
  }, 5 * 60_000);
  idleTimer.unref?.();
}

let queue = Promise.resolve();
const serial = (fn) => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

async function openPost(spec) {
  const size = SIZES[spec.size] ? spec.size : 'feed';
  const [w, h] = SIZES[size];
  const page = await (await browser()).newPage();
  page.setDefaultTimeout(60_000);
  await page.setViewport({ width: w, height: h, deviceScaleFactor: SCALE });
  await page.evaluateOnNewDocument(FAKE_CLOCK);
  const url = studioUrl({ ...spec, size });
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 60_000 });
  const ok = await page.evaluate(async () => {
    await document.fonts.ready;
    // Article covers: wait for the photo.
    await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
    return Boolean(document.getElementById('ad'));
  });
  if (!ok) throw new Error('The ad studio did not draw this post — is ads.html deployed with ?social support?');
  const step = (ms) => page.evaluate((m) => { window.__clock.tick(m); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, ms);
  return { page, step, w, h };
}

// A still, taken once the entrance animations have finished.
function renderStill(spec, { at = 2600 } = {}) {
  return serial(async () => {
    const { page, step } = await openPost(spec);
    try {
      for (let t = 0; t < at; t += 200) await step(200);
      return await page.screenshot({ type: 'png' });
    } finally {
      await page.close().catch(() => {});
      scheduleClose();
    }
  });
}

// A Reel: `seconds` of the post animating, encoded to H.264. Returns
// { video, poster } buffers (poster = a JPEG frame from the middle).
function renderVideo(spec, { seconds = 10 } = {}) {
  return serial(async () => {
    const ffmpeg = ffmpegPath();
    if (!ffmpeg) throw new Error('ffmpeg is not installed on this server (the Dockerfile installs it)');
    const dir = await mkdtemp(join(tmpdir(), 'social-reel-'));
    const { page, step } = await openPost(spec);
    try {
      const frames = Math.round(Math.min(60, Math.max(3, seconds)) * FPS);
      for (let i = 0; i < frames; i++) {
        await step(1000 / FPS);
        await page.screenshot({ path: join(dir, `f${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 90, optimizeForSpeed: true });
      }
      await page.close().catch(() => {});
      const out = join(dir, 'reel.mp4');
      await new Promise((resolve, reject) => execFile(ffmpeg, [
        '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%05d.jpg'),
        // Silent audio track: Instagram and Facebook Reels reject video-only files more often.
        '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100', '-shortest',
        '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS),
        '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out,
      ], { timeout: 5 * 60_000 }, (err) => (err ? reject(err) : resolve())));
      const poster = await readFile(join(dir, `f${String(Math.min(frames - 1, 3 * FPS)).padStart(5, '0')}.jpg`));
      return { video: await readFile(out), poster, seconds: frames / FPS };
    } finally {
      await page.close().catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      scheduleClose();
    }
  });
}

module.exports = { renderStill, renderVideo, rendererStatus, studioUrl, encodeSpec, STUDIO_URL, SIZES };
