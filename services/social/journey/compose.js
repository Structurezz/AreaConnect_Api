// Turns a Recording (recorder.js) into a 1080×1920 Reel: each frame drawn by
// composer.html in Chrome (phone frame, captions, finger, cards), then the
// soundtrack (audio.js) mixed from the recording's cues, encoded to the
// Instagram Reel spec.

const { link, mkdir, readFile, rm } = require('fs/promises');
const { join } = require('path');
const { pathToFileURL } = require('url');
const { FPS } = require('./recorder');

const COMPOSER = pathToFileURL(join(__dirname, 'composer.html')).href;
const url = (p) => (p ? pathToFileURL(p).href : null);

// Frames that look the same as the one before are hard links to it, so
// long holds cost nothing to draw.
const lookKey = (f, cp) => JSON.stringify([f.screen, f.from, f.mix, f.tap, f.caption, cp, f.app, f.statusBg, f.intro, f.end]);

async function composeFrames(browser, frames, dir) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const page = await browser.newPage();
  try {
    page.setDefaultTimeout(60_000);
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await page.goto(COMPOSER, { waitUntil: 'networkidle0', timeout: 60_000 }).catch(() => page.goto(COMPOSER, { waitUntil: 'load' }));
    let since = 0, lastCap = null, lastKey = null, lastFile = null, drawn = 0;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      const capKey = JSON.stringify(f.caption || {});
      if (capKey !== lastCap) { since = i; lastCap = capKey; }
      const cp = Math.min(1, (i - since) / 10);
      const file = join(dir, `f${String(i).padStart(5, '0')}.jpg`);
      const key = lookKey(f, cp);
      if (key === lastKey && lastFile) {
        await link(lastFile, file);
      } else {
        await page.evaluate((x) => window.renderFrame(x), { ...f, screen: url(f.screen), from: url(f.from), cp });
        await page.screenshot({ path: file, type: 'jpeg', quality: 88, optimizeForSpeed: true });
        drawn++;
      }
      lastKey = key; lastFile = file;
    }
    return { drawn };
  } finally {
    await page.close().catch(() => {});
  }
}

// rec: a finished Recording. Returns { video, poster, seconds, sound }.
async function renderReel(browser, rec, workDir, { seed } = {}) {
  const studio = require('../studio');
  const audio = require('../audio');
  const ffmpeg = studio.ffmpegPath();
  if (!ffmpeg) throw new Error('ffmpeg is not installed on this server');
  const dir = join(workDir, 'frames');
  const { drawn } = await composeFrames(browser, rec.frames, dir);
  const seconds = rec.frames.length / FPS;
  const voice = rec.cues.filter((c) => c.kind === 'voice').map((c) => ({ at: c.frame / FPS, file: c.file }));
  const sfx = rec.cues.filter((c) => c.kind === 'sfx').map((c) => ({ at: c.frame / FPS, name: c.name, gain: c.gain }));
  const mix = await audio.mixSoundtrack({ ffmpeg, seconds, voice, sfx, seed: seed || Date.now() % 2 ** 31, dir: workDir, out: join(workDir, 'mix.wav') })
    .catch((err) => { console.warn(`[journey] soundtrack failed (${err.message}); silent Reel`); return null; });
  const out = join(workDir, 'reel.mp4');
  await studio.ffmpegRun(ffmpeg, [
    '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%05d.jpg'),
    ...(mix ? ['-i', mix.file] : ['-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000']),
    '-map', '0:v:0', '-map', '1:a:0', '-shortest', ...studio.REEL_ENCODE, out,
  ]);
  // Poster: well into step 2, else a third of the way in.
  const s2 = rec.frames.findIndex((f) => f.caption?.step === 2 && !f.tap && !f.from);
  const at = s2 >= 0 ? Math.min(rec.frames.length - 1, s2 + 20) : Math.floor(rec.frames.length / 3);
  const poster = await readFile(join(dir, `f${String(at).padStart(5, '0')}.jpg`));
  return { video: await readFile(out), poster, seconds, drawn, sound: mix ? { voiced: mix.voiced, voiceLines: voice.length } : null, file: out };
}

module.exports = { composeFrames, renderReel };
