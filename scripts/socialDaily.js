// Daily social posts — preview, check the connections, or run a slot by hand.
//
// Usage:
//   node scripts/socialDaily.js plan [days]
//       The coming slots (time, format, topic). Posts nothing.
//
//   node scripts/socialDaily.js preview [format] [topic] [look] [outDir]
//       Render images + captions without posting. No args = every upcoming
//       slot today and tomorrow. format: feature | steps | sector | pricing |
//       tip | fun | article. look: auto | brand | mates | guard | christmas…
//
//   node scripts/socialDaily.js all [outDir]
//       Render every feature, journey and sector post (a contact sheet to review).
//
//   node scripts/socialDaily.js check
//       Confirm the Facebook / Instagram tokens and what they're allowed to do.
//
//   node scripts/socialDaily.js run <slotNumber 1-4>
//       Post that slot now (skips if it already ran today).

require('dotenv').config();
const mongoose = require('mongoose');
const { join } = require('path');
const { mkdir, writeFile } = require('fs/promises');
const P = require('../services/social/publisher');
const C = require('../services/social/content');

const [cmd, a1, a2, a3, a4] = process.argv.slice(2);

async function save(outDir, name, r) {
  await mkdir(outDir, { recursive: true });
  const file = join(outDir, `${name}.png`);
  await writeFile(file, r.png);
  await writeFile(file.replace(/\.png$/, '.txt'), r.caption);
  console.log(`\n🖼  ${file}\n${r.caption}`);
}

async function main() {
  if (cmd === 'plan') {
    for (const s of P.upcomingSlots({ days: Number(a1) || 3 })) {
      console.log(`${s.scheduledFor.toISOString()}  ${s.slotTime}  ${s.format.padEnd(8)} ${s.topic}`);
    }
    return;
  }
  if (cmd === 'check') {
    const fb = require('../services/social/facebook');
    const ig = require('../services/social/instagram');
    console.log('Facebook:', fb.isFacebookConfigured() ? JSON.stringify(await fb.checkFacebookConnection().catch((e) => e.message), null, 2) : 'not configured');
    console.log('Instagram:', ig.isInstagramEnabled() ? JSON.stringify(await ig.checkInstagramConnection().catch((e) => e.message), null, 2) : 'not enabled');
    return;
  }

  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    if (cmd === 'preview') {
      const outDir = a4 || join(process.cwd(), 'tmp', 'social-preview');
      const jobs = a1
        ? [{ format: a1, topic: a2, template: a3 || 'auto' }]
        : P.upcomingSlots({ days: 2 }).map((s) => ({ format: s.format, topic: s.topic, now: s.scheduledFor, slotTime: s.slotTime }));
      for (const j of jobs) {
        const r = await P.drawPost(j);
        await save(outDir, `${r.format || j.format}-${r.topic}-${Date.now()}`, r);
      }
    } else if (cmd === 'all') {
      const outDir = a1 || join(process.cwd(), 'tmp', 'social-preview', 'all');
      for (const [format, list] of [['feature', C.FEATURES], ['steps', C.STEPS], ['sector', C.SECTORS]]) {
        for (const item of list) await save(outDir, `${format}-${item.key}`, await P.drawPost({ format, topic: item.key }));
      }
      await save(outDir, 'pricing', await P.drawPost({ format: 'pricing' }));
    } else if (cmd === 'run' && a1) {
      const idx = Number(a1) - 1;
      const slots = P.dailySlots();
      if (!(idx >= 0 && idx < slots.length)) throw new Error(`slot must be 1-${slots.length}`);
      console.log(await P.runDailySlot(idx, slots[idx]));
    } else {
      console.log('Usage: node scripts/socialDaily.js plan | preview [format] [topic] [look] [outDir] | all [outDir] | check | run <slot>');
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`❌ ${err.message}`);
  process.exitCode = 1;
});
