// Journey Reels: screen recordings of the real AreaConnector apps doing a
// real job, start to finish, on the demo site (scripts/setupDemoSite.js),
// with a voiceover, original music and the apps' own sounds.
//
//   visitor  AreaMates invites a guest → pass with code + QR → Share on
//            WhatsApp → the Guard app verifies the code and checks them in →
//            AreaMates shows they've arrived
//   dues     AreaMates Payments → the invoice → the pay sheet (stops before
//            Paystack) → a paid bill's receipt
//   sos      AreaMates SOS → the Guard app's alarm → acknowledge → resolve
//
// The recorder signs in through the API with the demo accounts (AppConfig
// 'social.demoAccounts') and injects the session, so no password is ever
// typed on camera. Anything a journey creates (the visitor pass, its gate
// log, the alert) is deleted afterwards so the demo site stays tidy.
//
// Env vars (defaults are the live apps):
//   JOURNEY_API_URL        https://areaconnectapi-production.up.railway.app/api
//   JOURNEY_RESIDENTS_URL  https://areamates.area-connector.com
//   JOURNEY_GUARD_URL      https://areaguards.area-connector.com

const { mkdtemp, rm } = require('fs/promises');
const { tmpdir } = require('os');
const { join } = require('path');
const R = require('./journey/recorder');
const { renderReel } = require('./journey/compose');
const audio = require('./audio');
const { CONFIG_KEY } = require('../../utils/demoSite');

const API = (process.env.JOURNEY_API_URL || `${(process.env.PUBLIC_API_URL || 'https://areaconnectapi-production.up.railway.app').replace(/\/+$/, '')}/api`).replace(/\/+$/, '');
const RESIDENTS = (process.env.JOURNEY_RESIDENTS_URL || 'https://areamates.area-connector.com').replace(/\/+$/, '');
const GUARD = (process.env.JOURNEY_GUARD_URL || 'https://areaguards.area-connector.com').replace(/\/+$/, '');
const MATES = { name: 'AreaMates', color: '#6366f1', who: 'Tolu, resident' };
const GUARDS = { name: 'AreaGuards', color: '#0ea5e9', who: 'Musa, guard' };
const END = { big: 'Every gate, guest and payment.<br><em>One app.</em>', sub: 'Visitors · Security · Payments · Community' };
const END_LINE = 'Start your free trial today, at area-connector.com.';

// ── Demo site ───────────────────────────────────────────────────────
async function demoConfig() {
  const AppConfig = require('../../models/AppConfig');
  return (await AppConfig.findOne({ key: CONFIG_KEY }).lean())?.value || null;
}

// { ready, reason, estateId } — journeys need the demo site.
let lastStatus = { ready: false, reason: 'not checked yet', at: 0 };
async function demoStatus() {
  try {
    const cfg = await demoConfig();
    const a = cfg?.accounts || {};
    if (!cfg || !a.resident?.password || !a.guard?.password) {
      lastStatus = { ready: false, reason: 'The demo site isn\'t set up (run scripts/setupDemoSite.js --apply on the server)' };
    } else {
      const Estate = require('../../models/Estate');
      const est = await Estate.findById(cfg.estateId).select('isDemo isActive').lean();
      lastStatus = est?.isDemo && est.isActive
        ? { ready: true, reason: '', estateId: cfg.estateId }
        : { ready: false, reason: 'The demo estate is missing or not flagged as demo (re-run scripts/setupDemoSite.js --apply)' };
    }
  } catch (err) {
    lastStatus = { ready: false, reason: `Couldn't check the demo site: ${err.message}` };
  }
  lastStatus.at = Date.now();
  return lastStatus;
}
const cachedDemoStatus = () => lastStatus;

async function login(account) {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.data?.accessToken) throw new Error(`Demo sign-in for ${account.email} failed (${res.status} ${j.message || ''}) — re-run scripts/setupDemoSite.js --apply`);
  return j.data.accessToken;
}

const apiCall = (token, method, path, body) => fetch(`${API}${path}`, {
  method, signal: AbortSignal.timeout(30_000),
  headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}).then((r) => r.json().catch(() => ({})));

// Delete what a recording created on the demo estate since `since`.
async function tidy(estateId, since, { guardToken } = {}) {
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1 || !estateId) return;
    const id = new mongoose.Types.ObjectId(String(estateId));
    const Alert = require('../../models/Alert');
    // Resolve open alerts through the API first (so anyone watching sees it
    // close), then remove them.
    if (guardToken) {
      for (const a of await Alert.find({ estateId: id, createdAt: { $gte: since }, status: { $ne: 'resolved' } }).select('_id').lean()) {
        await apiCall(guardToken, 'PATCH', `/alerts/${a._id}/resolve`).catch(() => {});
      }
    }
    await Alert.deleteMany({ estateId: id, createdAt: { $gte: since } });
    const Visitor = require('../../models/Visitor');
    const visitors = await Visitor.find({ estateId: id, createdAt: { $gte: since } }).select('_id').lean();
    await require('../../models/SecurityLog').deleteMany({ estateId: id, $or: [{ createdAt: { $gte: since } }, { visitorId: { $in: visitors.map((v) => v._id) } }] });
    await Visitor.deleteMany({ _id: { $in: visitors.map((v) => v._id) } });
  } catch (err) {
    console.warn(`[journey] tidy-up failed: ${err.message}`);
  }
}

// ── Journeys ────────────────────────────────────────────────────────
// Each: intro card, steps (caption + voice line) and the end card. `run`
// drives the apps; ctx.v(i) is step i's voice, ctx.say(i) starts step i.
const GUESTS = ['Chioma Eze', 'Emeka Nwosu', 'Funke Bello', 'Ibrahim Sule', 'Kemi Adebayo', 'Obinna Okeke'];

const JOURNEYS = {
  visitor: {
    label: 'Visitor pass → gate check-in',
    headline: 'From invite to gate in under a minute',
    intro: { kicker: 'How it works', big: 'Your guest at the gate<br>in <em>under a minute</em>', sub: 'Real app, real taps. Watch.', line: 'Expecting a guest? Here\'s how they get in with AreaConnector, in under a minute.' },
    steps: [
      { app: MATES, eyebrow: 'Invite', text: 'Open AreaMates and<br>tap <em>Invite</em>', line: 'Open AreaMates and tap Invite. Type your guest\'s name, and pick a reason.' },
      { app: MATES, eyebrow: 'Your pass', text: 'A QR and a 6-digit code,<br><em>instantly</em>', line: 'Tap create, and the pass is ready, with a QR code and a six digit code.' },
      { app: MATES, eyebrow: 'Share', text: 'Send it on <em>WhatsApp</em><br>in one tap', line: 'Share it on WhatsApp in one tap, with directions to the gate.' },
      { app: GUARDS, eyebrow: 'At the gate', text: 'The guard checks<br><em>the code</em>', line: 'At the gate, the guard types the code, and sees exactly who they\'re visiting.' },
      { app: GUARDS, eyebrow: 'Check in', text: 'One tap and<br>they\'re <em>in</em>', line: 'One tap checks them in, and the time is logged.' },
      { app: MATES, eyebrow: 'Arrived', text: 'You know the moment<br>they <em>arrive</em>', line: 'And you know the moment they arrive. No calls to the gate.' },
    ],
    async run(ctx) {
      const { rec, browser, tokens } = ctx;
      const guest = GUESTS[Math.floor(Date.now() / 864e5) % GUESTS.length];
      // The guard app first, so it's signed in and live when we get there.
      const guard = await R.phonePage(browser, { token: tokens.guard });
      await R.open(guard, `${GUARD}/verify`, { wait: /verify/i });
      const mates = await R.phonePage(browser, { token: tokens.resident });
      await R.open(mates, `${RESIDENTS}/dashboard`, { wait: /good (morning|afternoon|evening)|emergency sos/i });
      rec.use(mates, MATES);
      await rec.intro(ctx.introCard, 2.6, ctx.introVoice);

      ctx.say(0);
      await rec.hold(0.8);
      await rec.tap(await R.find(mates, 'a, button', /^invite$/i, { minY: 400 }) || await R.find(mates, 'a, button', /invite/i), { wait: /who's coming/i, after: 800 });
      const name = await R.find(mates, 'input', /full name/i);
      await rec.tap(name, { after: 300, sound: null, ripple: 0.4 });
      await rec.type(guest, 2);
      await mates.keyboard.press('Tab').catch(() => {});
      await mates.evaluate(() => document.activeElement?.blur());
      await rec.tap(await R.find(mates, 'button', /^friend$/i), { after: 500 });
      await rec.hold(0.5);

      ctx.say(1);
      await rec.tap(await R.find(mates, 'button', /create (instant )?pass/i, { maxY: 2000 }), { wait: /show this at the gate/i, after: 1200, sound: 'click' });
      rec.sfx('success');
      await rec.hold(1.2);
      const code = await mates.evaluate(() => document.querySelector('.visitor-code')?.innerText?.replace(/\s/g, '') || '');
      if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error(`couldn't read the pass code (got "${code}")`);

      ctx.say(2);
      const share = await R.find(mates, 'button, a', /share pass on whatsapp/i, { maxY: 3000 });
      await rec.tap(share, { after: 1000 });
      const opened = await mates.evaluate(() => window.__opened || []);
      if (!opened.some((u) => /wa\.me|whatsapp/i.test(u))) console.warn('[journey] WhatsApp share was not triggered');
      rec.sfx('message');
      await rec.hold(1.0);

      ctx.say(3);
      await rec.switchTo(guard, GUARDS);
      await rec.hold(0.6);
      await rec.tap(await R.find(guard, 'input', /ABC123/i), { after: 300, sound: null, ripple: 0.4 });
      await rec.type(code, 4);
      await rec.tap(await R.find(guard, 'button', /verify code/i), { wait: /access allowed|check in visitor/i, after: 900 });
      rec.sfx('success');
      await rec.hold(1.0);

      ctx.say(4);
      await rec.tap(await R.find(guard, 'button', /check in visitor|check in/i, { maxY: 3000 }), { wait: /on site|check out visitor/i, after: 1100 });
      if (!await R.waitText(guard, /on site|check out visitor/i, 3000)) throw new Error('the guard app did not check the visitor in');
      rec.sfx('success');
      await rec.hold(1.0);

      ctx.say(5);
      // The pass page updates live over the socket; if that hasn't landed,
      // reload it (it shows the same "Arrived" card).
      if (!await R.waitText(mates, /checked in at/i, 8000)) {
        await mates.reload({ waitUntil: 'networkidle2' }).catch(() => {});
        if (!await R.waitText(mates, /checked in at/i, 10_000)) console.warn('[journey] the pass never showed "Arrived"');
      }
      await mates.evaluate(`${R.SCROLLER}.scrollTop = 0`).catch(() => {});
      await R.settle(mates, 300);
      await rec.switchTo(mates, MATES);
      rec.sfx('message');
      await rec.hold(1.6);
      await guard.close().catch(() => {});
      await mates.close().catch(() => {});
    },
  },

  dues: {
    label: 'Paying service charge',
    headline: 'Service charge, paid from your phone',
    intro: { kicker: 'How it works', big: 'Service charge,<br><em>paid from your phone</em>', sub: 'Real app, real taps. Watch.', line: 'Paying service charge? No bank queues, no envelopes. Watch this.' },
    steps: [
      { app: MATES, eyebrow: 'Payments', text: 'See exactly<br>what you <em>owe</em>', line: 'In AreaMates, tap Payments to see exactly what you owe, and when it\'s due.' },
      { app: MATES, eyebrow: 'Invoice', text: 'Every bill comes with<br>a proper <em>invoice</em>', line: 'Every bill comes with a proper invoice.' },
      { app: MATES, eyebrow: 'Pay', text: 'Card, transfer or USSD,<br>with <em>Paystack</em>', line: 'Tap pay, check the details, and pay by card, bank transfer or USSD, with Paystack.' },
      { app: MATES, eyebrow: 'Receipt', text: 'Your receipt,<br><em>saved in the app</em>', line: 'Once you\'ve paid, your receipt is saved right there in the app.' },
    ],
    async run(ctx) {
      const { rec, browser, tokens } = ctx;
      const mates = await R.phonePage(browser, { token: tokens.resident });
      await R.open(mates, `${RESIDENTS}/dashboard`, { wait: /good (morning|afternoon|evening)|emergency sos/i });
      rec.use(mates, MATES);
      await rec.intro(ctx.introCard, 2.6, ctx.introVoice);

      ctx.say(0);
      await rec.hold(0.6);
      await rec.tap(await R.find(mates, 'nav a, nav button, a, button', /^payments$/i, { minY: 760 }) || await R.find(mates, 'a, button', /^payments$/i), { wait: /amount due|my bills/i, after: 1200 });
      await rec.hold(1.0);
      await rec.scroll(260, 0.9);
      await rec.hold(0.6);

      ctx.say(1);
      await rec.tap(await R.find(mates, 'button', /^invoice$/i), { wait: /invoice —|INVOICE/, after: 1400 });
      await rec.hold(1.4);
      const close = await mates.evaluateHandle(() => [...document.querySelectorAll('button')].find((b) => /download pdf/i.test(b.previousElementSibling?.innerText || '') || /download pdf/i.test(b.parentElement?.innerText || '') && !b.innerText.trim()));
      if (close.asElement()) await rec.tap(close.asElement(), { after: 600, sound: null });
      else { await mates.keyboard.press('Escape'); await R.settle(mates, 500); await rec.fadeTo(rec.last); }

      ctx.say(2);
      await rec.tap(await R.find(mates, 'button', /^pay ₦/i, { minY: 120 }), { wait: /confirm payment/i, after: 1000 });
      await rec.hold(1.8);
      // Stop here: the next tap would open Paystack.
      await R.sleep(500);
      const cancel = await R.find(mates, 'button', /^cancel$/i, { maxY: 2000 }) || await R.find(mates, 'button', /^close$/i, { maxY: 2000 });
      if (cancel) await rec.tap(cancel, { after: 600, sound: null });

      ctx.say(3);
      const hist = await R.find(mates, 'button', /^history$/i, { minY: 420 }) || await R.find(mates, 'button', /^history$/i);
      await rec.tap(hist, { after: 800, wait: /security levy/i });
      if (!await R.waitText(mates, /security levy/i, 1500)) { // the tap landed during the sheet's exit
        await hist.evaluate((el) => el.click());
        await R.settle(mates, 600);
        await rec.fadeTo(rec.last, 0.25);
      }
      await rec.hold(0.5);
      await rec.tap(await R.find(mates, 'button, [role=button], li, div[class*=cursor-pointer]', /security levy/i, { minY: 200 }), { wait: /payment details/i, after: 800 });
      await rec.hold(0.6);
      await rec.tap(await R.find(mates, 'button', /view receipt/i, { maxY: 2000 }), { wait: /receipt —|RECEIPT/, after: 1400 });
      rec.sfx('payment');
      await rec.hold(1.6);
      await mates.close().catch(() => {});
    },
  },

  sos: {
    label: 'SOS → the guard responds',
    headline: 'Someone presses SOS. Here\'s what happens.',
    intro: { kicker: 'How it works', big: 'Help is<br><em>one press away</em>', sub: 'Real app, real taps. Watch.', line: 'If something goes wrong, help is one press away. Here\'s exactly what happens.' },
    steps: [
      { app: MATES, eyebrow: 'SOS', text: 'The resident<br>presses <em>SOS</em>', line: 'The resident presses SOS in AreaMates, and confirms.' },
      { app: GUARDS, eyebrow: 'Alarm', text: 'The guard\'s phone<br><em>sounds the alarm</em>', line: 'Instantly, the guard\'s phone sounds the alarm, showing who needs help, and where.' },
      { app: GUARDS, eyebrow: 'Respond', text: '"I\'m on it."<br><em>Help is coming</em>', line: 'The guard taps I\'m on it, and the resident knows help is coming.' },
      { app: GUARDS, eyebrow: 'Resolved', text: 'Handled, and<br><em>followed live</em>', line: 'When it\'s handled, it\'s resolved, and managers can follow every step live.' },
    ],
    async run(ctx) {
      const { rec, browser, tokens } = ctx;
      const guard = await R.phonePage(browser, { token: tokens.guard });
      await R.open(guard, `${GUARD}/verify`, { wait: /verify/i });
      const mates = await R.phonePage(browser, { token: tokens.resident });
      await R.open(mates, `${RESIDENTS}/dashboard`, { wait: /emergency sos/i });
      rec.use(mates, MATES);
      await rec.intro(ctx.introCard, 2.6, ctx.introVoice);

      ctx.say(0);
      await rec.hold(0.6);
      await rec.tap(await R.find(mates, 'button, a, [role=button]', /emergency sos|^sos$/i), { wait: /send emergency alert/i, after: 700 });
      await rec.hold(0.7);
      await rec.tap(await R.find(mates, 'button', /yes, send alert/i, { maxY: 2000 }), { after: 1000 });
      rec.sfx('alert');
      await rec.hold(0.9);

      ctx.say(1);
      // The alarm arrives over the socket; if it was missed, the guard app
      // shows the open alert after a reload (or on its Alerts page).
      if (!await R.waitText(guard, /emergency alert|acknowledge/i, 15_000)) {
        await guard.reload({ waitUntil: 'networkidle2' }).catch(() => {});
        if (!await R.waitText(guard, /emergency alert|acknowledge/i, 10_000)) {
          await R.open(guard, `${GUARD}/alerts`, { wait: /acknowledge|respond|resolve/i }).catch(() => {});
          if (!await R.waitText(guard, /emergency alert|acknowledge|i'm on it|on my way/i, 10_000)) throw new Error('the guard app never showed the SOS');
        }
      }
      await R.settle(guard, 400);
      await rec.switchTo(guard, GUARDS);
      rec.sfx('siren', 0.8);
      await rec.hold(2.2);

      ctx.say(2);
      await rec.tap(await R.find(guard, 'button', /acknowledge|i'm on it|on my way/i, { maxY: 2000 }), { after: 1000 });
      rec.sfx('success');
      await rec.hold(0.8);

      ctx.say(3);
      await R.open(guard, `${GUARD}/alerts`, { wait: /resolve|respond/i });
      await rec.fadeTo(rec.last);
      await rec.hold(0.6);
      const resolve = await R.find(guard, 'button', /^resolve/i, { maxY: 2000 }) || await R.find(guard, 'button', /resolve/i, { maxY: 2000 });
      if (resolve) { await rec.tap(resolve, { after: 1000 }); rec.sfx('success'); }
      await rec.hold(1.4);
      await guard.close().catch(() => {});
      await mates.close().catch(() => {});
    },
  },
};
// A day in the life: the three journeys back to back as one ~2-minute
// Reel (morning service charge, an afternoon guest, an SOS at night), each
// opened by a time-of-day chapter card. This is the daily journey Reel.
const DAY_NAME = 'Tolu'; // the demo resident (scripts/setupDemoSite.js)
JOURNEYS.day = {
  label: 'A day with AreaConnector (2 min)',
  headline: `A day at the estate with ${DAY_NAME}`,
  chapters: [
    ['dues', { kicker: `Part 1 of 3 · Meet ${DAY_NAME}`, big: 'Service charge<br><em>is due</em>', sub: `${DAY_NAME} lives on an estate that uses AreaConnector. Real app, real taps.`, line: `Meet ${DAY_NAME}. ${DAY_NAME}'s estate runs on AreaConnector, and this is the real app. First, the service charge is due.` }],
    ['visitor', { kicker: 'Part 2 of 3 · A guest', big: 'A friend is coming.<br><em>No calls to the gate</em>', sub: `${DAY_NAME} sends a pass. Musa, the guard, checks it.`, line: `Next, a friend is coming over. ${DAY_NAME} sends a pass, and Musa at the gate checks it.` }],
    ['sos', { kicker: 'Part 3 of 3 · An emergency', big: 'Something\'s wrong?<br><em>Help is one press away</em>', sub: 'Watch what Musa sees at the gate', line: `And if something ever goes wrong, here's what happens when ${DAY_NAME} presses SOS.` }],
  ],
};
JOURNEYS.day.intro = JOURNEYS.day.chapters[0][1];
JOURNEYS.day.steps = JOURNEYS.day.chapters.flatMap(([k]) => JOURNEYS[k].steps);
JOURNEYS.day.run = async (ctx) => {
  let offset = 0;
  for (const [i, [k, card]] of JOURNEYS.day.chapters.entries()) {
    const base = offset;
    // Steps are numbered within each part (1, 2, 3…), not across the Reel.
    await JOURNEYS[k].run({ ...ctx, introCard: card, introVoice: ctx.chapterVoices[i], say: (n) => ctx.say(base + n, n + 1) });
    offset += JOURNEYS[k].steps.length;
  }
};
const KEYS = Object.keys(JOURNEYS);

// One recording at a time on the demo site, across every server and laptop:
// a run's clean-up deletes the passes and alerts made since it started, so
// two at once wreck each other. The lock expires on its own after 15 min.
const LOCK_KEY = 'social.journeyLock';
async function takeLock(owner, waitMs = 20 * 6e4) {
  const AppConfig = require('../../models/AppConfig');
  const until = Date.now() + waitMs;
  for (;;) {
    const now = Date.now();
    await AppConfig.updateOne({ key: LOCK_KEY }, { $setOnInsert: { value: { owner: null, until: 0 } } }, { upsert: true }).catch(() => {});
    const got = await AppConfig.findOneAndUpdate(
      { key: LOCK_KEY, $or: [{ 'value.until': { $lt: now } }, { 'value.owner': owner }] },
      { $set: { value: { owner, until: now + 15 * 6e4 } } }, { new: true },
    );
    if (got) return;
    if (Date.now() > until) throw new Error('Another journey Reel is recording on the demo site; try again shortly');
    await R.sleep(15_000);
  }
}
async function dropLock(owner) {
  const AppConfig = require('../../models/AppConfig');
  await AppConfig.updateOne({ key: LOCK_KEY, 'value.owner': owner }, { $set: { value: { owner: null, until: 0 } } }).catch(() => {});
}

// Record + compose one journey. Must run in the studio queue (one Chrome
// job at a time): use renderJourney below. Returns { video, poster, seconds, sound, steps }.
async function recordJourney(browser, key, { workDir, seed } = {}) {
  const J = JOURNEYS[key];
  if (!J) throw new Error(`Unknown journey ${key}`);
  const status = await demoStatus();
  if (!status.ready) throw Object.assign(new Error(status.reason), { code: 'DEMO_NOT_READY' });
  const owner = `${require('os').hostname()}:${process.pid}:${Date.now()}`;
  await takeLock(owner);
  try {
    return await recordLocked(browser, J, key, { workDir, seed });
  } finally {
    await dropLock(owner);
  }
}

async function recordLocked(browser, J, key, { workDir, seed }) {
  const cfg = await demoConfig();
  const tokens = { resident: await login(cfg.accounts.resident), guard: await login(cfg.accounts.guard) };
  const since = new Date(Date.now() - 1000);
  await tidy(cfg.estateId, new Date(Date.now() - 6 * 36e5), { guardToken: tokens.guard }); // leftovers from a crashed run

  // Voice lines (cached on disk, so a journey's script is synthesised once).
  const chapters = J.chapters ? J.chapters.map(([, card]) => card.line) : [];
  const [introVoice, endVoice, ...rest] = await audio.speakAll([J.intro.line, END_LINE, ...chapters.slice(1), ...J.steps.map((s) => s.line)]);
  const chapterVoices = [introVoice, ...rest.splice(0, Math.max(0, chapters.length - 1))];
  const stepVoices = rest;
  const rec = await new R.Recording(join(workDir, 'shots')).init();
  const ctx = {
    rec, browser, tokens, introCard: J.intro, introVoice, chapterVoices,
    say: (i, shown = i + 1) => { const s = J.steps[i]; rec.say(shown, s.eyebrow, s.text, stepVoices[i]); },
  };
  const t0 = Date.now();
  try {
    await J.run(ctx);
    rec.endCard(END, 3.2, endVoice);
  } finally {
    for (const p of await browser.pages()) if (p.url() !== 'about:blank') await p.close().catch(() => {});
    await tidy(cfg.estateId, since, { guardToken: tokens.guard });
  }
  console.log(`[journey] ${key}: ${rec.frames.length} frames (${(rec.frames.length / R.FPS).toFixed(1)} s) recorded in ${Math.round((Date.now() - t0) / 1000)} s; voice ${[introVoice, ...stepVoices, endVoice].filter(Boolean).length}/${J.steps.length + 2}`);
  const out = await renderReel(browser, rec, workDir, { seed });
  return { ...out, steps: J.steps.length };
}

// The Reel for journey `key`, through the studio queue. { video, poster, seconds, sound }.
function renderJourney(key, { keepDir } = {}) {
  const { withBrowser } = require('./studio');
  return withBrowser(async (browser) => {
    const workDir = keepDir || await mkdtemp(join(tmpdir(), `journey-${key}-`));
    try {
      return await recordJourney(browser, key, { workDir });
    } finally {
      if (!keepDir) await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

module.exports = { JOURNEYS, KEYS, demoStatus, cachedDemoStatus, recordJourney, renderJourney, API, RESIDENTS, GUARD };
