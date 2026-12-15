// Records the real AreaConnector apps like a phone for journey Reels
// (ported from Greener Books' phoneAds/recorder.mjs). Each frame is a
// screenshot of the real app at 390×844 plus what the composer draws over
// it (caption, finger + tap ripple, cross-fade, title and end cards).
//
// Timing is modelled, not real time: a scroll is one shot per frame, a
// held screen is one shot repeated, a tap shows the finger on the shot
// before it, then really taps and cross-fades into what the app shows
// after. So the video is smooth however slow the server is.
//
// Audio cues are recorded with the frames (voice lines at step starts,
// clicks at taps, success / alert sounds) so the soundtrack lines up.

const { mkdir } = require('fs/promises');
const { join } = require('path');

const FPS = 30;
const PHONE = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 AreaConnectorReelBot';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

// A phone-sized page of one app, signed in with `token` (the apps keep the
// session as localStorage.accessToken and rebuild it with /auth/me).
// window.open and the Web Share API are stubbed, so "Share on WhatsApp"
// never leaves the page; downloads are refused.
async function phonePage(browser, { token, extra = {} } = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(30_000);
  await page.setUserAgent(UA);
  await page.setViewport(PHONE);
  await page.evaluateOnNewDocument((t, extra) => {
    try {
      if (t) localStorage.setItem('accessToken', t);
      localStorage.setItem('call_alerts_prompt_dismissed', String(Date.now()));
      for (const [k, v] of Object.entries(extra)) localStorage.setItem(k, v);
    } catch { /* ignore */ }
    window.__opened = [];
    window.open = (url) => { window.__opened.push(String(url)); return null; };
    try { Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }); } catch { /* ignore */ }
    try { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); } catch { /* ignore */ }
    document.addEventListener('DOMContentLoaded', () => {
      const st = document.createElement('style');
      st.textContent = '*{caret-color:transparent!important}::-webkit-scrollbar{display:none}';
      document.head.appendChild(st);
    });
  }, token || '', extra);
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await cdp.detach().catch(() => {});
  return page;
}

async function settle(page, ms = 700) {
  await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }).catch(() => {});
  await sleep(ms);
}

async function open(page, url, { wait } = {}) {
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 60_000 }).catch(() => {});
  if (wait) await waitText(page, wait, 20_000);
  await settle(page, 900);
}

// The first visible element matching `selector` whose text (or aria-label /
// placeholder) matches `re`. Waits up to `wait` ms for it to appear.
async function find(page, selector, re = /./, { maxY = 844, minY = 0, wait = 6000 } = {}) {
  const until = Date.now() + wait;
  for (;;) {
    for (const h of await page.$$(selector).catch(() => [])) {
      const ok = await h.evaluate((el, src, flags, minY, maxY) => {
        const r = el.getBoundingClientRect();
        const st = getComputedStyle(el);
        const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || '').trim();
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && r.bottom > minY && r.top < maxY && new RegExp(src, flags).test(text);
      }, re.source, re.flags, minY, maxY).catch(() => false);
      if (ok) return h;
    }
    if (Date.now() > until) return null;
    await sleep(300);
  }
}

async function waitText(page, re, timeout = 15_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const hit = await page.evaluate((src, flags) => new RegExp(src, flags).test(document.body?.innerText || ''), re.source, re.flags).catch(() => false);
    if (hit) return true;
    await sleep(250);
  }
  return false;
}

// The colour behind the status bar: the app's top bar, so the phone frame
// looks continuous.
const topColor = (page) => page.evaluate(() => {
  let el = document.elementFromPoint(195, 3);
  while (el) {
    const c = getComputedStyle(el).backgroundColor;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c);
    if (m && (m[4] === undefined || Number(m[4]) > 0.5)) return `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
    el = el.parentElement;
  }
  return '#ffffff';
}).catch(() => '#ffffff');

// The element that scrolls the app (the apps scroll <main>, not the page).
const SCROLLER = "(() => [document.scrollingElement, ...document.querySelectorAll('main, [class*=overflow-y-auto]')].find((e) => e && e.scrollHeight > e.clientHeight + 10) || document.scrollingElement)()";

class Recording {
  constructor(dir) {
    this.dir = dir;
    this.frames = [];
    this.shot = 0;
    this.page = null;
    this.app = null;
    this.caption = { eyebrow: '', step: 0, text: '' };
    this.cues = [];            // { frame, kind: 'voice'|'sfx', ... }
    this.stepStart = 0;
    this.stepMin = 0;          // seconds the current step must last (its voice line)
    this.statusBg = '#ffffff';
  }

  async init() { await mkdir(this.dir, { recursive: true }); return this; }

  // Which app is on screen: { page, name, color }.
  use(page, app) { this.page = page; this.app = app; }

  async snap() {
    const file = join(this.dir, `s${String(this.shot++).padStart(5, '0')}.jpg`);
    await this.page.screenshot({ path: file, type: 'jpeg', quality: 86, optimizeForSpeed: true });
    this.statusBg = await topColor(this.page);
    return file;
  }

  push(screen, extra = {}) {
    this.frames.push({ screen, caption: this.caption, app: this.app ? { name: this.app.name, color: this.app.color, who: this.app.who } : null, statusBg: this.statusBg, ...extra });
  }

  get last() { return this.frames[this.frames.length - 1]?.screen; }
  sfx(name, gain) { this.cues.push({ frame: this.frames.length, kind: 'sfx', name, gain }); }

  // Hold the last screen until the current step has lasted as long as its
  // voice line needs.
  padStep() {
    const need = Math.round(this.stepMin * FPS) - (this.frames.length - this.stepStart);
    const s = this.last;
    if (s) for (let i = 0; i < need; i++) this.push(s);
  }

  // A new step: caption + its voice line (voice = { file, seconds } or null).
  say(step, eyebrow, text, voice) {
    this.padStep();
    this.caption = { eyebrow, step, text };
    this.stepStart = this.frames.length;
    this.stepMin = voice ? voice.seconds + 0.7 : 0;
    if (voice) this.cues.push({ frame: this.frames.length + 6, kind: 'voice', file: voice.file, seconds: voice.seconds });
  }

  // Keep the current screen for `sec` seconds.
  async hold(sec) {
    const s = await this.snap();
    for (let i = 0; i < Math.round(sec * FPS); i++) this.push(s);
  }

  // Smooth scroll to y over `sec` seconds: the window, or the app's own
  // scroll container (the apps scroll <main>, not the page).
  async scroll(toY, sec, { el } = {}) {
    const pick = el ? `(document.querySelector(${JSON.stringify(el)}) || ${SCROLLER})` : SCROLLER;
    const from = await this.page.evaluate(`${pick}.scrollTop`);
    const n = Math.max(1, Math.round(sec * FPS));
    for (let i = 1; i <= n; i++) {
      const y = Math.round(from + (toY - from) * ease(i / n));
      await this.page.evaluate(`new Promise((r) => { ${pick}.scrollTop = ${y}; requestAnimationFrame(() => requestAnimationFrame(r)); })`);
      this.push(await this.snap());
    }
  }

  // Finger + ripple on the element, then really tap it and cross-fade into
  // whatever the app shows afterwards.
  async tap(target, { after = 900, ripple = 0.55, sound = 'click', wait } = {}) {
    const handle = typeof target === 'string' ? await this.page.$(target) : target;
    if (!handle) throw new Error(`nothing to tap: ${target}`);
    // Off screen or under a bottom bar / floating button: scroll it smoothly
    // towards the middle first (on camera), then tap.
    let box = await handle.boundingBox();
    if (box && (box.y < 70 || box.y + box.height > 730)) {
      const delta = Math.round(box.y + box.height / 2 - 400);
      const cur = await this.page.evaluate(`${SCROLLER}.scrollTop`);
      await this.scroll(Math.max(0, cur + delta), Math.min(1.0, 0.35 + Math.abs(delta) / 1200));
      box = await handle.boundingBox();
      if (box && (box.y < 0 || box.y + box.height > 844)) {
        await handle.evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await sleep(150);
      }
    }
    await sleep(80);
    box = await handle.boundingBox();
    if (!box) throw new Error('tap target is not visible');
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const before = await this.snap();
    const n = Math.round(ripple * FPS);
    if (sound) this.cues.push({ frame: this.frames.length + Math.round(n * 0.4), kind: 'sfx', name: sound });
    for (let i = 1; i <= n; i++) this.push(before, { tap: { x, y, p: i / n } });
    // A mouse click: the apps' bottom sheets read touches as drags and can
    // swallow a synthetic touch tap. The finger on screen is ours anyway.
    await handle.click().catch(() => handle.evaluate((el) => el.click()));
    if (wait) await waitText(this.page, wait, 15_000);
    await settle(this.page, after);
    await this.fadeTo(before);
  }

  // Cross-fade from an old shot into the current screen.
  async fadeTo(from, sec = 0.35) {
    const to = await this.snap();
    const n = Math.round(sec * FPS);
    for (let i = 1; i <= n; i++) this.push(to, { from, mix: ease(i / n) });
  }

  // Switch to another app's page with a cross-fade.
  async switchTo(page, app, { sec = 0.45 } = {}) {
    const from = this.last;
    this.use(page, app);
    await page.bringToFront().catch(() => {});
    await settle(page, 400);
    if (from) await this.fadeTo(from, sec); else await this.hold(0.2);
  }

  // Type into the focused field, a few frames per letter.
  async type(text, perChar = 3) {
    for (const ch of text) {
      await this.page.keyboard.type(ch);
      await sleep(25);
      const s = await this.snap();
      for (let i = 0; i < perChar; i++) this.push(s);
    }
    await settle(this.page, 500);
  }

  // Opening title over the first screen. Fades out in its last 0.4 s.
  async intro(card, sec, voice) {
    const s = await this.snap();
    const total = Math.max(sec, voice ? voice.seconds + 0.9 : 0);
    if (voice) this.cues.push({ frame: this.frames.length + 8, kind: 'voice', file: voice.file, seconds: voice.seconds });
    const n = Math.round(total * FPS), out = Math.round(0.4 * FPS);
    for (let i = 0; i < n; i++) this.push(s, { intro: { ...card, p: i < n - out ? 1 : (n - i) / out } });
    this.stepStart = this.frames.length;
    this.stepMin = 0;
  }

  // Closing card (no new shot).
  endCard(card, sec, voice) {
    this.padStep();
    const total = Math.max(sec, voice ? voice.seconds + 1.4 : 0);
    if (voice) this.cues.push({ frame: this.frames.length + 10, kind: 'voice', file: voice.file, seconds: voice.seconds });
    const last = this.last;
    const n = Math.round(total * FPS);
    for (let i = 0; i < n; i++) this.push(last, { end: { ...card, p: Math.min(1, i / (0.5 * FPS)) } });
  }
}

module.exports = { FPS, PHONE, SCROLLER, phonePage, open, settle, find, waitText, sleep, Recording };
