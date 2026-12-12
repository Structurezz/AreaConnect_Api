// Daily social posts — plan, preview, check connections, or run a slot.
//
//   node scripts/socialDaily.js plan [days]
//       The coming slots (time, format, topic, image or Reel). Posts nothing.
//
//   node scripts/socialDaily.js preview [format] [topic] [--video] [--out dir]
//       Draw posts without saving or posting. No format = every upcoming
//       slot in the next day. Uses STUDIO_URL (default the live landing
//       ads.html; point it at a local `npx vite` for unreleased designs).
//
//   node scripts/socialDaily.js check
//       Confirm the Instagram / Facebook tokens and the renderer (Chrome, ffmpeg).
//
//   node scripts/socialDaily.js run <slotNumber 1-4>
//       Post that slot now (skips if it already ran today).

require('dotenv').config();
const mongoose = require('mongoose');
const { join } = require('path');
const { mkdir, writeFile } = require('fs/promises');
const P = require('../services/social/publisher');
const { renderStill, renderVideo, rendererStatus, studioUrl } = require('../services/social/studio');

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const [cmd, a1, a2] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--out'));

async function main() {
  if (cmd === 'plan') {
    for (const s of P.upcomingSlots({ days: Number(a1) || 3 })) console.log(`${s.scheduledFor.toISOString()}  ${s.slotTime}  ${s.format.padEnd(8)} ${s.postAs.padEnd(6)} ${s.topic}`);
    return;
  }
  if (cmd === 'check') {
    const fb = require('../services/social/facebook');
    const ig = require('../services/social/instagram');
    console.log('Renderer:', rendererStatus());
    console.log('Instagram:', ig.isInstagramEnabled() ? JSON.stringify(await ig.checkInstagramConnection().catch((e) => e.message), null, 2) : 'not set up');
    console.log('Facebook:', fb.isFacebookConfigured() ? JSON.stringify(await fb.checkFacebookConnection().catch((e) => e.message), null, 2) : 'not set up');
    return;
  }
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    if (cmd === 'preview') {
      const out = opt('out', join(process.cwd(), 'tmp', 'social-preview'));
      await mkdir(out, { recursive: true });
      const jobs = a1 ? [{ format: a1, topic: a2, postAs: flag('video') ? 'video' : 'image' }]
        : P.upcomingSlots({ days: 1 }).map((s) => ({ format: s.format, topic: s.topic, now: s.scheduledFor, slotTime: s.slotTime, postAs: s.postAs }));
      for (const j of jobs) {
        const r = await P.composePost(j);
        const name = join(out, `${r.format}-${r.topic}-${Date.now()}`);
        await writeFile(`${name}.png`, await renderStill(r.spec));
        await writeFile(`${name}.txt`, `${r.caption}\n\n--- studio: ${studioUrl(r.spec)}\n`);
        if (j.postAs === 'video') await writeFile(`${name}.mp4`, (await renderVideo({ ...r.spec, size: 'story' }, { seconds: 12 })).video);
        console.log(`🖼  ${name}.png${j.postAs === 'video' ? ' + .mp4' : ''}\n${r.caption}\n`);
      }
    } else if (cmd === 'run' && a1) {
      const idx = Number(a1) - 1;
      const slots = P.dailySlots();
      if (!(idx >= 0 && idx < slots.length)) throw new Error(`slot must be 1-${slots.length}`);
      console.log(await P.runDailySlot(idx, slots[idx]));
    } else {
      console.log('Usage: node scripts/socialDaily.js plan | preview [format] [topic] [--video] [--out dir] | check | run <slot>');
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().then(() => process.exit(process.exitCode || 0), (err) => { console.error(`❌ ${err.message}`); process.exit(1); });
