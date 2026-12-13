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
const { mkdtemp, rm, readFile, writeFile } = require('fs/promises');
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
    }).then((b) => {
      // If Chrome dies (out of memory, crash), forget it so the next render
      // starts a fresh one.
      b.on('disconnected', () => { if (browserP && browserP.__b === b) browserP = null; });
      browserP.__b = b;
      return b;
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

// Instagram Reels spec: H.264 High, yuv420p, 30 fps, closed GOP every 2 s,
// ≤ 25 Mbps; AAC 48 kHz stereo; moov atom first.
const REEL_ENCODE = [
  '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-preset', 'medium', '-crf', '20',
  '-maxrate', '8M', '-bufsize', '16M', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-g', String(FPS * 2), '-keyint_min', String(FPS * 2), '-sc_threshold', '0',
  '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart',
];

const ffmpegRun = (bin, args) => new Promise((resolve, reject) => execFile(bin, args, { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error(`ffmpeg: ${String(stderr || err.message).trim().slice(-300)}`)) : resolve(stdout))));

// Renders run one at a time. Chrome's idle timer is stopped while a job
// runs (a Reel can take minutes) and restarted when it ends.
let queue = Promise.resolve();
const serial = (fn) => {
  const job = async () => {
    clearTimeout(idleTimer);
    try {
      return await fn();
    } catch (err) {
      // Chrome went away mid-render: start a fresh one and try once more.
      if (!/Target closed|Connection closed|Session closed|disconnected|Protocol error/i.test(err.message)) throw err;
      console.warn(`[studio] Chrome went away (${err.message.slice(0, 80)}) — retrying with a fresh browser`);
      const b = browserP && (await browserP.catch(() => null));
      browserP = null;
      if (b) await b.close().catch(() => {});
      return await fn();
    } finally {
      scheduleClose();
    }
  };
  const run = queue.then(job, job);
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

// A Reel: the post filmed like an edited video (director.js: hook words,
// camera moves, point cards, subtitles, end card), encoded to H.264 with a
// soundtrack: a voiceover read from the post (audio.studioPlan), an original
// backing track, whooshes on the cuts and clicks on the cards. The Reel runs at least
// `seconds`, longer if the voiceover needs it (max 60). If the soundtrack
// can't be made it falls back to silence rather than failing. Returns
// { video, poster, seconds, sound } (poster = a JPEG frame from the middle).
function renderVideo(spec, { seconds = 10, sound = true } = {}) {
  return serial(async () => {
    const ffmpeg = ffmpegPath();
    if (!ffmpeg) throw new Error('ffmpeg is not installed on this server (the Dockerfile installs it)');
    const audio = require('./audio');
    const dir = await mkdtemp(join(tmpdir(), 'social-reel-'));
    // Voice lines first: they decide how long the Reel runs and where its
    // scenes cut (director.js). Without TTS the timings are estimated.
    const { planReel, estimateSeconds, DIRECTOR } = require('./director');
    const lines = audio.studioPlan(spec);
    const spoken = sound ? await audio.speakAll(lines.map((l) => l.text)).catch(() => []) : [];
    const voice = [];
    let t = 0.4; // the first word lands almost at once
    lines.forEach((l, i) => {
      const v = spoken[i];
      const secs = v?.seconds || estimateSeconds(l.text);
      voice.push({ ...l, at: t, seconds: secs, file: v?.file });
      t += secs + 0.45;
    });
    const plan = planReel(spec, voice);
    const total = Math.min(60, Math.max(3, plan ? plan.total : seconds));
    const { page, w, h } = await openPost(spec);
    try {
      if (plan) {
        await page.addScriptTag({ content: DIRECTOR });
        await page.evaluate((p) => window.__director.setup(p), { ...plan, accent: spec.accent });
      }
      const frames = Math.round(total * FPS);
      // The director's camera is the screenshot clip. Close-ups switch to a
      // denser pixel ratio so they stay sharp (only then: drawing every frame
      // that dense is ~3× slower); frames are scaled to 1080×1920 on encode.
      let dpr = SCALE;
      for (let i = 0; i < frames; i++) {
        const cam = await page.evaluate((ms, at, directed) => {
          window.__clock.tick(ms);
          const c = directed ? window.__director.frame(at) : null;
          return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(c))));
        }, 1000 / FPS, i / FPS, Boolean(plan));
        const want = cam && cam.scale > 1.3 ? Math.min(2.6, SCALE * cam.scale) : SCALE;
        if (Math.abs(want - dpr) > 0.35 || (want === SCALE && dpr !== SCALE)) {
          dpr = want;
          await page.setViewport({ width: w, height: h, deviceScaleFactor: dpr });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        }
        const clip = cam && cam.scale > 1.001 ? { x: cam.x, y: cam.y, width: cam.width, height: cam.height, scale: 1 } : undefined;
        await page.screenshot({ path: join(dir, `f${String(i).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 90, optimizeForSpeed: true, captureBeyondViewport: false, ...(clip ? { clip } : {}) });
      }
      await page.close().catch(() => {});
      let mix = null;
      if (sound) {
        mix = await audio.mixSoundtrack({
          ffmpeg, seconds: frames / FPS, voice: voice.filter((v) => v.file), sfx: plan ? plan.sfx : [{ at: 0.35, name: 'message', gain: 0.7 }],
          seed: require('crypto').randomInt(1, 2 ** 31), dir, out: join(dir, 'mix.wav'),
        }).catch((err) => { console.warn(`[studio] soundtrack failed (${err.message}); silent Reel`); return null; });
      }
      const out = join(dir, 'reel.mp4');
      await ffmpegRun(ffmpeg, [
        '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%05d.jpg'),
        // Without a soundtrack, silence: Instagram rejects some video-only Reels.
        ...(mix ? ['-i', mix.file] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000']),
        '-map', '0:v:0', '-map', '1:a:0', '-shortest',
        // Frames differ in size (close-ups are clipped): all to 1080×1920.
        '-vf', `scale=${w * SCALE}:${h * SCALE}:flags=lanczos,setsar=1`,
        ...REEL_ENCODE, out,
      ]);
      // Cover: the hook with every word in, else a frame a third of the way in.
      const hook = plan?.scenes.find((x) => x.big);
      const coverAt = hook ? hook.end - 0.4 : total / 3;
      const poster = await readFile(join(dir, `f${String(Math.min(frames - 1, Math.max(0, Math.round(coverAt * FPS)))).padStart(5, '0')}.jpg`));
      return { video: await readFile(out), poster, seconds: frames / FPS, sound: mix ? { voiced: mix.voiced } : null };
    } finally {
      await page.close().catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      scheduleClose();
    }
  });
}

// Run `fn(browser)` in the render queue (one job at a time, with the
// Chrome-crash retry). Used by the journey recorder.
const withBrowser = (fn) => serial(async () => fn(await browser()));

// An uploaded video, re-encoded to the Reel spec: fits within 1080×1920
// (keeps its shape), max 3 minutes, silent audio added if it has none.
// Returns { video, poster, seconds }.
function transcodeForReels(input) {
  return serial(async () => {
    const ffmpeg = ffmpegPath();
    if (!ffmpeg) throw new Error('ffmpeg is not installed on this server');
    const dir = await mkdtemp(join(tmpdir(), 'social-upload-'));
    try {
      const src = join(dir, 'in');
      await writeFile(src, input);
      const ffprobe = which('ffprobe') || ffmpeg.replace(/ffmpeg$/, 'ffprobe');
      const probe = JSON.parse(await new Promise((resolve, reject) => execFile(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', src], (e, out) => (e ? reject(new Error('That file isn\'t a video we can read')) : resolve(out)))));
      if (!probe.streams?.some((st) => st.codec_type === 'video')) throw new Error('That file has no video in it');
      const hasAudio = probe.streams.some((st) => st.codec_type === 'audio');
      const seconds = Math.min(180, Number(probe.format?.duration) || 0);
      const out = join(dir, 'reel.mp4');
      await ffmpegRun(ffmpeg, [
        '-y', '-loglevel', 'error', '-i', src,
        ...(hasAudio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', '-shortest']),
        '-t', '180', '-map', '0:v:0', '-map', hasAudio ? '0:a:0' : '1:a:0',
        '-vf', "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1",
        ...REEL_ENCODE, out,
      ]);
      const posterFile = join(dir, 'poster.jpg');
      await ffmpegRun(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(Math.min(1, seconds / 2)), '-i', out, '-frames:v', '1', '-q:v', '3', posterFile]);
      return { video: await readFile(out), poster: await readFile(posterFile), seconds };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// An uploaded picture → JPEG Instagram accepts: aspect between 4:5 and
// 1.91:1 (padded with white if it's outside), at most 1440 px wide.
function prepareImage(input) {
  return serial(async () => {
    const ffmpeg = ffmpegPath();
    if (!ffmpeg) throw new Error('ffmpeg is not installed on this server');
    const dir = await mkdtemp(join(tmpdir(), 'social-img-'));
    try {
      const src = join(dir, 'in');
      await writeFile(src, input);
      const ffprobe = which('ffprobe') || ffmpeg.replace(/ffmpeg$/, 'ffprobe');
      const probe = JSON.parse(await new Promise((resolve, reject) => execFile(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', src], (e, out) => (e ? reject(new Error('That file isn\'t a picture we can read (use JPEG or PNG)')) : resolve(out)))));
      const { width: w, height: h } = probe.streams?.[0] || {};
      if (!w || !h) throw new Error('That file isn\'t a picture we can read (use JPEG or PNG)');
      let pw = w, ph = h;
      if (w / h < 0.8) pw = Math.ceil(h * 0.8);
      if (w / h > 1.91) ph = Math.ceil(w / 1.91);
      const out = join(dir, 'out.jpg');
      await ffmpegRun(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-vf', `pad=${pw}:${ph}:(ow-iw)/2:(oh-ih)/2:white,scale='min(1440,iw)':-2`, '-frames:v', '1', '-q:v', '2', out]);
      return readFile(out);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

module.exports = { prepareImage, transcodeForReels, renderStill, renderVideo, withBrowser, rendererStatus, studioUrl, encodeSpec, ffmpegPath, ffmpegRun, REEL_ENCODE, FPS, STUDIO_URL, SIZES };
