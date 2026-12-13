// Directs a studio Reel so it plays like an edited video, not a looping
// GIF: the post (the real landing mockup, drawn by the ad studio) is filmed
// by a moving camera, cut into scenes timed to the voiceover.
//
// Scenes come from the voice plan (audio.studioPlan), one per line:
//   greet / hook  the words slam in full-screen, one at a time, on the
//                 post's own background, then whip into the post
//   points        close-up on the phone (handheld drift, slow push-in) while
//                 the app animates; a card pops up for each point as it's said
//   talk          slow push over the post with word-by-word subtitles
//   cta           the camera pulls back to the whole post; the button pulses
// Cuts are whip-zooms with a whoosh; cards click; the end card chimes.
//
// planReel() builds the timeline in Node; DIRECTOR is injected into the
// studio page and draws each frame with __director.frame(t).

const WORD_LEAD = 0.08; // words land just before they're spoken

// voice: [{ role, text, at, seconds }] in order. Returns { scenes, total, sfx }.
function planReel(spec, voice) {
  const lines = voice.filter((v) => v.text);
  if (!lines.length) return null;
  const last = lines[lines.length - 1];
  const total = Math.min(60, Math.max(9, last.at + last.seconds + 1.3));
  const scenes = lines.map((v, i) => {
    const start = i === 0 ? 0 : Math.max(0, v.at - 0.2);
    const end = i < lines.length - 1 ? Math.max(start + 0.5, lines[i + 1].at - 0.2) : total;
    return { role: v.role, text: v.text, start, end, words: wordTimes(v.text, v.at, v.seconds) };
  });
  // The hook shows the headline as drawn on the post (line 2 in the accent).
  for (const s of scenes) {
    if (s.role !== 'hook' && s.role !== 'greet') continue;
    const shown = s.role === 'hook' && spec.head?.length && spec.kind !== 'pricing'
      ? spec.head.filter(Boolean).flatMap((l, li) => l.split(/\s+/).filter(Boolean).map((w) => ({ w, hl: li === 1 })))
      : s.text.split(/\s+/).filter(Boolean).map((w) => ({ w, hl: false }));
    const span = s.words.length ? [s.words[0].at, s.words[s.words.length - 1].at] : [s.start + 0.3, s.end - 0.6];
    s.big = shown.map((x, i) => ({ ...x, at: span[0] + ((span[1] - span[0]) * i) / Math.max(1, shown.length - 1) }));
  }
  // Points: a card for each, timed to where it starts in the line.
  for (const s of scenes) {
    if (s.role !== 'points') continue;
    const pts = (spec.points || []).filter(Boolean).slice(0, 4);
    const segs = s.text.split(/(?<=\.)\s+/);
    let wi = 0;
    s.cards = segs.slice(0, pts.length).map((seg, k) => {
      const at = s.words[Math.min(wi, s.words.length - 1)]?.at ?? s.start + k;
      wi += seg.split(/\s+/).filter(Boolean).length;
      return { n: k + 1, of: pts.length, text: pts[k], at: Math.max(s.start + 0.15, at - 0.1) };
    });
  }
  const sfx = [];
  scenes.forEach((s, i) => {
    if (i > 0) sfx.push({ at: Math.max(0, s.start - 0.1), name: 'whoosh', gain: 0.9 });
    (s.cards || []).forEach((c) => sfx.push({ at: c.at, name: 'click', gain: 0.8 }));
    if (s.role === 'cta') sfx.push({ at: s.start + 0.95, name: 'success', gain: 0.55 });
  });
  if (scenes[0]?.big?.length) sfx.push({ at: Math.max(0, scenes[0].big[0].at - WORD_LEAD), name: 'message', gain: 0.6 });
  return { scenes, total, sfx, cta: spec.cta || 'Start your free trial' };
}

// Word start times across a spoken line, by length.
function wordTimes(text, at, seconds) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const weight = words.map((w) => w.length + 2);
  const sum = weight.reduce((a, b) => a + b, 0) || 1;
  let t = at;
  return words.map((w, i) => { const out = { w, at: t - WORD_LEAD }; t += (seconds * weight[i]) / sum; return out; });
}

// Without TTS: roughly how long each line takes to say.
const estimateSeconds = (text) => Math.max(1.4, String(text).split(/\s+/).length * 0.36 + 0.4);

const DIRECTOR = `(() => {
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const out3 = (x) => 1 - Math.pow(1 - x, 3);
  const back = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
  let P, ad, W, H, phone, copy, footer, root, hook, wrap, sticker, subs, scrim, cta, col;

  function el(tag, css, parent) { const e = document.createElement(tag); e.style.cssText = css; if (parent) parent.appendChild(e); return e; }

  window.__director = {
    setup(plan) {
      P = plan;
      ad = document.getElementById('ad');
      W = ad.offsetWidth; H = ad.offsetHeight;
      ad.style.transformOrigin = '0 0';
      ad.style.willChange = 'transform, filter';
      // The phone: PhoneSlot's inner div runs the 1 s fadeInUp.
      const slot = [...ad.querySelectorAll('div')].find((d) => d.style.animationName === 'fadeInUp' && d.style.animationDuration === '1s');
      if (slot && slot.parentElement) {
        const r = slot.parentElement.getBoundingClientRect();
        if (r.width > 40 && r.height > 40) phone = { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      }
      const h1 = ad.querySelector('h1');
      copy = h1 && h1.parentElement !== ad ? h1.parentElement : null; // headline + chips block
      const cs = getComputedStyle(ad);
      col = {
        text: h1 ? getComputedStyle(h1).color : '#0f172a',
        hl: (h1 && h1.querySelector('span') && getComputedStyle(h1.querySelector('span')).color) || plan.accent || '#10b981',
        accent: plan.accent || '#10b981',
        bg: cs.backgroundImage && cs.backgroundImage !== 'none' ? cs.backgroundImage : cs.backgroundColor,
        font: cs.fontFamily,
      };
      cta = [...ad.querySelectorAll('span')].find((s) => s.textContent.trim().startsWith(plan.cta) && s.children.length <= 2);
      if (cta) { cta.style.display = 'inline-flex'; cta.style.transformOrigin = 'center'; footer = cta.parentElement !== ad ? cta.parentElement : null; }

      root = el('div', 'position:absolute;transform-origin:0 0;left:0;top:0;width:' + W + 'px;height:' + H + 'px;pointer-events:none;z-index:9999;overflow:hidden;font-family:' + col.font, document.body);
      // Opaque: the post's background over white, as the page shows it.
      hook = el('div', 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 52px;background:#fff', root);
      el('div', 'position:absolute;inset:0;background:' + col.bg, hook);
      // Soft moving light (radial gradients: far cheaper to draw than blur).
      el('div', 'position:absolute;width:900px;height:900px;left:-380px;top:-360px;opacity:.5;background:radial-gradient(circle, ' + col.accent + ' 0%, transparent 62%)', hook).className = 'glow1';
      el('div', 'position:absolute;width:800px;height:800px;right:-380px;bottom:-360px;opacity:.3;background:radial-gradient(circle, ' + col.hl + ' 0%, transparent 62%)', hook).className = 'glow2';
      wrap = el('div', 'position:relative;text-align:center;font-weight:900;letter-spacing:-0.035em;line-height:1.02;color:' + col.text, hook);
      scrim = el('div', 'position:absolute;left:0;right:0;top:0;height:' + Math.round(H * 0.3) + 'px;background:linear-gradient(180deg, rgba(2,6,23,.55), rgba(2,6,23,0));opacity:0', root);
      sticker = el('div', 'position:absolute;left:50%;top:' + Math.round(H * 0.075) + 'px;display:none;align-items:center;gap:14px;padding:16px 26px 16px 16px;border-radius:24px;background:#fff;color:#0f172a;font-weight:800;font-size:32px;letter-spacing:-0.02em;box-shadow:0 18px 50px rgba(2,6,23,.35);white-space:nowrap', root);
      subs = el('div', 'position:absolute;left:40px;right:40px;top:' + Math.round(H * 0.7) + 'px;text-align:center;font-weight:900;font-size:44px;line-height:1.15;letter-spacing:-0.02em;color:#fff;text-shadow:0 3px 0 rgba(0,0,0,.55),0 0 18px rgba(0,0,0,.45)', root);
    },

    frame(t) {
      const i = Math.max(0, P.scenes.findIndex((s) => t >= s.start && t < s.end));
      const sc = P.scenes[t >= P.total ? P.scenes.length - 1 : i];
      const local = t - sc.start;
      const dur = sc.end - sc.start;

      // ── Camera ──
      let c = camFor(sc, local, dur, i);
      if (i > 0 && sc.role !== 'cta' && !sc.big && local < 0.38) { // whip in from the cut (the end card pulls back instead)
        const w = 1 - out3(local / 0.38);
        c = { ...c, s: c.s * (1 + 0.22 * w), blur: 16 * w };
      }
      const s = Math.max(1, c.s);
      const tx = clamp(c.sx - s * c.px, W - s * W, 0), ty = clamp(c.sy - s * c.py, H - s * H, 0);
      // The camera is the screenshot's clip (Chrome draws just that part, at
      // full resolution: zooming the page itself re-rasters all of it and is
      // 4× slower). The overlays sit on the clip, scaled back to frame size.
      const cam = { x: -tx / s, y: -ty / s, width: W / s, height: H / s, scale: s };
      root.style.transform = 'translate(' + cam.x + 'px,' + cam.y + 'px) scale(' + (1 / s) + ')';
      ad.style.filter = c.blur > 0.3 ? 'blur(' + c.blur.toFixed(1) + 'px)' : 'none';

      // ── Big words (hook / greeting) ──
      const big = sc.big && (sc.role === 'hook' || sc.role === 'greet');
      hook.style.display = big ? 'flex' : 'none';
      if (big) {
        if (wrap.__for !== sc) {
          wrap.__for = sc;
          const n = sc.big.reduce((a, x) => a + x.w.length + 1, 0);
          const size = n > 48 ? 64 : n > 32 ? 76 : n > 18 ? 90 : 104;
          wrap.style.fontSize = size + 'px';
          wrap.innerHTML = '';
          let line2 = false;
          sc.big.forEach((x) => {
            if (x.hl && !line2) { line2 = true; wrap.appendChild(document.createElement('br')); }
            const sp = el('span', 'display:inline-block;margin:0 .13em;will-change:transform' + (x.hl ? ';color:' + col.hl : ''), wrap);
            sp.textContent = x.w;
          });
        }
        [...wrap.querySelectorAll('span')].forEach((sp, k) => {
          const p = clamp((t - sc.big[k].at) / 0.22);
          sp.style.opacity = String(clamp(p * 2.2));
          sp.style.transform = 'translateY(' + ((1 - out3(p)) * 34).toFixed(1) + 'px) scale(' + (0.45 + 0.55 * back(p)).toFixed(3) + ')';
          sp.style.filter = p < 1 ? 'blur(' + ((1 - p) * 6).toFixed(1) + 'px)' : 'none';
        });
        // Into the post: the whole layer blurs away. Into more big words
        // (greeting → hook): only the words fly out; the background stays.
        const exit = clamp((local - (dur - 0.34)) / 0.34);
        const nextBig = P.scenes[i + 1] && P.scenes[i + 1].big;
        hook.style.opacity = nextBig ? '1' : String(1 - ease(exit));
        hook.style.filter = !nextBig && exit > 0 ? 'blur(' + (exit * 12).toFixed(1) + 'px)' : 'none';
        wrap.style.opacity = nextBig ? String(1 - ease(exit)) : '1';
        wrap.style.transform = 'scale(' + (1 + 0.06 * (local / dur) + 0.35 * ease(exit)) + ')';
        hook.querySelector('.glow1').style.transform = 'translate(' + (Math.sin(t * 0.8) * 60) + 'px,' + (Math.cos(t * 0.6) * 50) + 'px)';
        hook.querySelector('.glow2').style.transform = 'translate(' + (Math.cos(t * 0.7) * 50) + 'px,' + (Math.sin(t * 0.9) * 40) + 'px)';
      }

      // ── Point cards ──
      const card = sc.cards && [...sc.cards].reverse().find((k) => t >= k.at);
      sticker.style.display = card ? 'flex' : 'none';
      if (card) {
        if (sticker.__n !== card.n) {
          sticker.__n = card.n;
          sticker.innerHTML = '<span style="flex:none;width:48px;height:48px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:900;color:#fff;background:' + col.accent + '">' + card.n + '</span>';
          const tx_ = document.createElement('span'); tx_.textContent = card.text; sticker.appendChild(tx_);
        }
        const p = clamp((t - card.at) / 0.28);
        const exit = clamp((local - (dur - 0.25)) / 0.25);
        sticker.style.opacity = String(clamp(p * 2) * (1 - exit));
        sticker.style.transform = 'translateX(-50%) translateY(' + ((1 - out3(p)) * -26).toFixed(1) + 'px) rotate(' + (card.n % 2 ? -2 : 2) + 'deg) scale(' + (0.7 + 0.3 * back(p)).toFixed(3) + ')';
      }

      // ── Subtitles (talk, cta) ──
      const talk = (sc.role === 'talk' || sc.role === 'cta') && sc.words.length;
      subs.style.display = talk ? 'block' : 'none';
      if (talk) {
        const cur = Math.max(0, sc.words.findLastIndex ? sc.words.findLastIndex((w) => t >= w.at) : 0);
        const from = Math.floor(cur / 4) * 4;
        const key = sc.start + ':' + from;
        if (subs.__key !== key) {
          subs.__key = key;
          subs.innerHTML = '';
          sc.words.slice(from, from + 4).forEach((w) => { el('span', 'display:inline-block;margin:0 .12em;padding:0 .14em;border-radius:10px', subs).textContent = w.w; });
        }
        [...subs.children].forEach((sp, k) => {
          const wi = from + k;
          const said = t >= sc.words[wi].at;
          const now = wi === cur && t >= sc.words[wi].at;
          sp.style.opacity = said ? '1' : '0';
          sp.style.background = now ? col.accent : 'transparent';
          sp.style.textShadow = now ? 'none' : '';
          sp.style.transform = now ? 'scale(1.08)' : 'scale(1)';
        });
        // End card: between headline and phone on phone posts; low on the rest.
        subs.style.top = Math.round(H * (sc.role === 'cta' && phone ? 0.36 : 0.74)) + 'px';
      }

      // ── CTA pulse ──
      if (cta) cta.style.transform = sc.role === 'cta' && local > 0.9 ? 'scale(' + (1 + 0.06 * Math.max(0, Math.sin((local - 0.9) * 5))).toFixed(3) + ')' : '';
      // The headline and chips leave the close-up (they'd peek in at the top)
      // and come back as the end card pulls out.
      const shown = String(sc.role === 'points' ? 0 : sc.role === 'cta' ? clamp(local / 0.6) : 1);
      if (copy) copy.style.opacity = shown;
      if (footer) footer.style.opacity = shown;
      scrim.style.opacity = String(card ? clamp((t - sc.cards[0].at) / 0.3) * (1 - clamp((local - (dur - 0.25)) / 0.25)) : 0);
      return cam;
    },
  };

  function full(s = 1) { return { px: W / 2, py: H / 2, sx: W / 2, sy: H / 2, s }; }
  function camFor(sc, local, dur, i) {
    const k = clamp(local / Math.max(0.1, dur));
    if (sc.role === 'hook' || sc.role === 'greet') return full(1); // covered by the big words; the cut whips in
    if (sc.role === 'points') {
      if (!phone) return full(1.12 + 0.08 * ease(k));
      const fit = Math.min(2.3, Math.min((0.8 * H) / phone.h, (0.88 * W) / phone.w));
      return { px: phone.x + 3 * Math.sin(local * 1.7), py: phone.y + 3 * Math.sin(local * 1.3 + 1), sx: W / 2, sy: H * 0.585, s: fit * (1 + 0.07 * ease(k)) };
    }
    if (sc.role === 'talk') return { px: W / 2 + 4 * Math.sin(local), py: H * 0.42, sx: W / 2, sy: H * 0.42, s: 1.06 + 0.1 * ease(k) };
    // cta: pull back from wherever the last scene ended to the whole post
    const prev = P.scenes[i - 1];
    const from = prev && prev.role !== 'hook' && prev.role !== 'greet' ? camFor(prev, prev.end - prev.start, prev.end - prev.start, i - 1) : full(1.15);
    const p = ease(clamp(local / 0.95));
    const to = full(1 + 0.025 * k);
    return { px: from.px + (to.px - from.px) * p, py: from.py + (to.py - from.py) * p, sx: from.sx + (to.sx - from.sx) * p, sy: from.sy + (to.sy - from.sy) * p, s: from.s + (to.s - from.s) * p };
  }
})();`;

module.exports = { planReel, estimateSeconds, DIRECTOR };
