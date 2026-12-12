// Draws the social post images: 1080x1350 (4:5, best for Facebook and
// Instagram feeds) as SVG, rendered to PNG with resvg and the bundled Inter
// fonts (Railway has no Chromium and no system fonts to rely on).
//
// Every look is a dark background with white headings and one accent colour,
// so any look works with any layout. Text is wrapped by estimating Inter's
// glyph widths; the estimate errs wide so lines never run off the edge.

const { readFileSync } = require('fs');
const { join } = require('path');
const { Resvg } = require('@resvg/resvg-js');
const ICONS = require('./icons');

const ASSETS = join(__dirname, '..', '..', 'assets');
const FONT_FILES = ['Regular', 'SemiBold', 'Bold', 'ExtraBold', 'Black'].map((w) => join(ASSETS, 'fonts', `Inter-${w}.ttf`));
const W = 1080;
const H = 1350;
const PAD = 72;
const INNER = W - PAD * 2;

let logoUri;
const logo = () => (logoUri ||= `data:image/png;base64,${readFileSync(join(ASSETS, 'social', 'logo.png')).toString('base64')}`);

// ── Looks ───────────────────────────────────────────────────────────
// bg: [top-left, bottom-right] of the diagonal gradient. hi: the accent.
// AreaMates is indigo (its app icon), Guard amber, the brand emerald.
const LOOK = {
  brand:     { label: 'AreaConnector', bg: ['#0b1626', '#0e3b39'], glow: '#10b981', hi: '#34d399', ink: '#04241a' },
  mates:     { label: 'AreaMates',     bg: ['#11122b', '#2b2a6b'], glow: '#6366f1', hi: '#a5b4fc', ink: '#1e1b4b' },
  guard:     { label: 'Guard',         bg: ['#0f141c', '#3a2a0c'], glow: '#f59e0b', hi: '#fbbf24', ink: '#2a1a02' },
  midnight:  { label: 'Midnight',      bg: ['#070b14', '#16233d'], glow: '#38bdf8', hi: '#7dd3fc', ink: '#082f49' },
  coral:     { label: 'Coral',         bg: ['#1a0f14', '#4a1d2a'], glow: '#fb7185', hi: '#fda4af', ink: '#4c0519' },
  christmas: { label: 'Christmas',     bg: ['#3b0710', '#0f3d26'], glow: '#ef4444', hi: '#fcd34d', ink: '#3b0710', festive: true },
  newyear:   { label: 'New Year',      bg: ['#0c0a24', '#2a2350'], glow: '#e9c46a', hi: '#f2d68a', ink: '#16123a', greeting: 'Happy New Year' },
  naija:     { label: 'Independence',  bg: ['#04260f', '#0a4d24'], glow: '#22c55e', hi: '#ffffff', ink: '#04260f', greeting: 'Happy Independence Day' },
};
const LOOK_FOR_APP = { AreaMates: 'mates', Guard: 'guard', Admin: 'brand' };
const TONE = { good: '#34d399', warn: '#fbbf24', bad: '#f87171' };
const MUTED = '#a8b6c8';

// ── Text ────────────────────────────────────────────────────────────
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Rough advance widths for Inter, in ems. Bolder weights run wider.
function charW(c) {
  if (/[ijl.,:;'!|’‘]/.test(c)) return 0.27;
  if (c === ' ') return 0.27;
  if (/[frt()\-"“”]/.test(c)) return 0.37;
  if (/[mwMW]/.test(c)) return 0.88;
  if (/[A-Z]/.test(c)) return 0.7;
  if (/[0-9₦]/.test(c)) return 0.62;
  return 0.56;
}
function textW(text, size, weight = 400) {
  let w = 0;
  for (const c of String(text)) w += charW(c);
  return w * size * (1 + (weight - 400) / 2200);
}

// Greedy word wrap; a single word too long for the line is left to overflow
// rather than broken mid-word (fit() then picks a smaller size).
function wrap(text, size, maxW, weight) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (line && textW(next, size, weight) > maxW) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}
// Same line count as wrap(), but with the lines as even as possible, so a
// headline doesn't end on a single orphaned word.
function balance(text, size, maxW, weight) {
  const n = wrap(text, size, maxW, weight).length;
  if (n < 2) return wrap(text, size, maxW, weight);
  let lo = maxW * 0.5, hi = maxW;
  while (hi - lo > 4) {
    const mid = (lo + hi) / 2;
    if (wrap(text, size, mid, weight).length > n) lo = mid; else hi = mid;
  }
  return wrap(text, size, hi, weight);
}
const fitsWidth = (lines, size, maxW, weight) => lines.every((l) => textW(l, size, weight) <= maxW);

// Largest size (stepping down by 2) at which `text` fits in maxLines.
function fit(text, { max, min, maxW, maxLines, weight }) {
  for (let size = max; size >= min; size -= 2) {
    const lines = wrap(text, size, maxW, weight);
    if (lines.length <= maxLines && fitsWidth(lines, size, maxW, weight)) return { size, lines };
  }
  const lines = wrap(text, min, maxW, weight);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = `${lines[maxLines - 1].replace(/[\s,.;:]+$/, '')}…`;
  }
  return { size: min, lines };
}

// Lines of text as <text> rows; returns { svg, bottom }.
function lines(rows, { x, y, size, weight = 400, fill = '#fff', lh = 1.18, anchor = 'start', spacing = 0 }) {
  const step = Math.round(size * lh);
  const svg = rows.map((t, i) => `<text x="${x}" y="${y + size + i * step}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${spacing ? ` letter-spacing="${spacing}"` : ''}>${esc(t)}</text>`).join('');
  return { svg, bottom: y + size + (rows.length - 1) * step + Math.round(size * 0.28) };
}

function icon(name, { x, y, size, stroke = '#fff', width = 2 }) {
  const s = size / 24;
  return `<g transform="translate(${x} ${y}) scale(${s})" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.check}</g>`;
}

// ── Shared chrome ───────────────────────────────────────────────────
function background(look) {
  return `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${look.bg[0]}"/><stop offset="1" stop-color="${look.bg[1]}"/></linearGradient>
    <radialGradient id="glow" cx="0.92" cy="0.08" r="0.75"><stop offset="0" stop-color="${look.glow}" stop-opacity="0.38"/><stop offset="1" stop-color="${look.glow}" stop-opacity="0"/></radialGradient>
    <radialGradient id="glow2" cx="0.05" cy="1" r="0.6"><stop offset="0" stop-color="${look.glow}" stop-opacity="0.16"/><stop offset="1" stop-color="${look.glow}" stop-opacity="0"/></radialGradient>
    <pattern id="dots" width="36" height="36" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.6" fill="#ffffff" fill-opacity="0.07"/></pattern>
    <clipPath id="logoClip"><rect x="${PAD}" y="60" width="76" height="76" rx="18"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#glow)"/>
  <rect width="${W}" height="${H}" fill="url(#glow2)"/>
  <rect width="${W}" height="${H}" fill="url(#dots)"/>
  ${hexagon(W - 150, H - 330, 300, look.hi, 0.06)}`;
}

// The brand's hexagon, as a big faint watermark.
function hexagon(cx, cy, r, stroke, opacity) {
  const pts = (rr) => Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    return `${(cx + rr * Math.cos(a)).toFixed(1)},${(cy + rr * Math.sin(a)).toFixed(1)}`;
  }).join(' ');
  return `<polygon points="${pts(r)}" fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="18"/>
  <polygon points="${pts(r * 0.72)}" fill="${stroke}" fill-opacity="${opacity * 0.6}"/>`;
}

function header(look, { tag } = {}) {
  const right = tag ? pill(tag, { xRight: W - PAD, y: 78, look, solid: false }) : '';
  return `<image href="${logo()}" x="${PAD}" y="60" width="76" height="76" clip-path="url(#logoClip)"/>
  <text x="${PAD + 96}" y="111" font-size="40" font-weight="800" fill="#fff" letter-spacing="-0.5">Area<tspan fill="${look.hi}">Connector</tspan></text>
  ${right}`;
}

// A rounded label. xRight anchors it to its right edge.
function pill(text, { x, xRight, y, look, solid = true, size = 24 }) {
  const w = Math.round(textW(text, size, 700) + size * 1.6);
  const left = xRight != null ? xRight - w : x;
  const h = Math.round(size * 1.9);
  return `<rect x="${left}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${look.hi}" fill-opacity="${solid ? 1 : 0.14}" stroke="${look.hi}" stroke-opacity="${solid ? 0 : 0.45}" stroke-width="2"/>
  <text x="${left + w / 2}" y="${y + h / 2 + size * 0.36}" font-size="${size}" font-weight="700" fill="${solid ? look.ink : look.hi}" text-anchor="middle">${esc(text)}</text>`;
}

function eyebrow(text, y, look) {
  const label = String(text).toUpperCase();
  const size = 22;
  const w = Math.round(textW(label, size, 700) * 0.97 + label.length * 2 + 66);
  return {
    svg: `<rect x="${PAD}" y="${y}" width="${w}" height="46" rx="23" fill="${look.hi}" fill-opacity="0.13" stroke="${look.hi}" stroke-opacity="0.35" stroke-width="1.5"/>
    <circle cx="${PAD + 24}" cy="${y + 23}" r="6" fill="${look.hi}"/>
    <text x="${PAD + 42}" y="${y + 31}" font-size="${size}" font-weight="700" fill="${look.hi}" letter-spacing="2">${esc(label)}</text>`,
    bottom: y + 46,
  };
}

// Headline in white with the highlight line(s) in the accent colour.
function headline(main, hl, top, look, { max = 84, min = 52, maxLines = 4 } = {}) {
  const full = [main, hl].filter(Boolean).join(' ');
  // One size for both parts, chosen so the whole headline fits.
  const { size } = fit(full, { max, min, maxW: INNER, maxLines, weight: 800 });
  const a = balance(main, size, INNER, 800);
  const b = hl ? balance(hl, size, INNER, 800) : [];
  const r1 = lines(a, { x: PAD, y: top, size, weight: 800, lh: 1.1, spacing: -1.5 });
  const r2 = b.length ? lines(b, { x: PAD, y: top + a.length * Math.round(size * 1.1), size, weight: 800, lh: 1.1, fill: look.hi, spacing: -1.5 }) : { svg: '', bottom: r1.bottom };
  return { svg: r1.svg + r2.svg, bottom: b.length ? r2.bottom : r1.bottom };
}

function footer(look, { cta = 'Start your 14-day free trial' } = {}) {
  const y = H - 128;
  return `<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="#ffffff" stroke-opacity="0.12" stroke-width="2"/>
  <text x="${PAD}" y="${y + 70}" font-size="30" font-weight="700" fill="#fff">area-connector.com</text>
  <text x="${PAD}" y="${y + 104}" font-size="21" font-weight="400" fill="${MUTED}">Managers · AreaMates · Guard</text>
  ${pill(cta, { xRight: W - PAD, y: y + 34, look, size: 24 })}`;
}

// A frosted card.
const card = (x, y, w, h, r = 28, opacity = 0.07) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="#ffffff" fill-opacity="${opacity}" stroke="#ffffff" stroke-opacity="0.13" stroke-width="2"/>`;

// A deterministic QR-looking grid (decorative, not scannable).
function fakeQr(x, y, size, seed) {
  const n = 21;
  const c = size / n;
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const rnd = () => ((h = Math.imul(h ^ (h >>> 15), 2246822519) ^ Math.imul(h ^ (h >>> 13), 3266489917)) >>> 0) / 4294967296;
  const finder = (i, j) => (i < 7 && j < 7) || (i < 7 && j >= n - 7) || (i >= n - 7 && j < 7);
  let cells = '';
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (!finder(i, j) && rnd() > 0.52) cells += `<rect x="${(x + j * c).toFixed(1)}" y="${(y + i * c).toFixed(1)}" width="${c.toFixed(1)}" height="${c.toFixed(1)}"/>`;
  const eye = (ex, ey) => `<rect x="${ex + c / 2}" y="${ey + c / 2}" width="${c * 6}" height="${c * 6}" rx="${c}" fill="none" stroke="#0b1626" stroke-width="${c}"/><rect x="${ex + c * 2}" y="${ey + c * 2}" width="${c * 3}" height="${c * 3}" rx="${c * 0.6}"/>`;
  return `<rect x="${x - 14}" y="${y - 14}" width="${size + 28}" height="${size + 28}" rx="16" fill="#fff"/>
  <g fill="#0b1626">${cells}${eye(x, y)}${eye(x + c * (n - 7), y)}${eye(x, y + c * (n - 7))}</g>`;
}

// The little app screen beside a feature's benefits.
function mockScreen(mock, { x, y, w, h }, look) {
  const out = [card(x, y, w, h, 34, 0.09)];
  out.push(`<path d="M${x} ${y + 92}V${y + 34}a34 34 0 0 1 34 -34H${x + w - 34}a34 34 0 0 1 34 34V${y + 92}Z" fill="${look.hi}" fill-opacity="0.16"/>`);
  const t = fit(mock.title, { max: 30, min: 22, maxW: w - 60, maxLines: 1, weight: 700 });
  out.push(`<text x="${x + 30}" y="${y + 58}" font-size="${t.size}" font-weight="700" fill="#fff">${esc(t.lines[0])}</text>`);
  let cy = y + 128;
  if (mock.qr) {
    const q = Math.min(150, w - 160);
    out.push(fakeQr(x + (w - q) / 2, cy - 8, q, mock.title));
    cy += q + 34;
  }
  const rows = mock.rows.filter(([k, v]) => k || v);
  const rowH = mock.qr ? 48 : 66;
  for (const [k, v] of rows) {
    if (cy + rowH > y + h - 84) break;
    const vv = fit(v, { max: 25, min: 18, maxW: w * 0.56, maxLines: 1, weight: 700 }).lines[0];
    out.push(`<text x="${x + 30}" y="${cy + 26}" font-size="22" fill="${MUTED}">${esc(k)}</text>
      <text x="${x + w - 30}" y="${cy + 26}" font-size="${Math.min(25, w > 400 ? 25 : 22)}" font-weight="700" fill="#fff" text-anchor="end">${esc(vv)}</text>
      <line x1="${x + 30}" y1="${cy + rowH - 12}" x2="${x + w - 30}" y2="${cy + rowH - 12}" stroke="#fff" stroke-opacity="0.08" stroke-width="2"/>`);
    cy += rowH;
  }
  if (mock.status) {
    const [label, tone] = mock.status;
    const col = TONE[tone] || look.hi;
    const pw = Math.round(textW(label, 22, 700) + 64);
    const py = y + h - 76;
    out.push(`<rect x="${x + 30}" y="${py}" width="${pw}" height="46" rx="23" fill="${col}" fill-opacity="0.18"/>
      <circle cx="${x + 52}" cy="${py + 23}" r="7" fill="${col}"/>
      <text x="${x + 68}" y="${py + 31}" font-size="22" font-weight="700" fill="${col}">${esc(label)}</text>`);
  }
  return out.join('');
}

function checkItem(text, { x, y, w, look, size = 29 }) {
  const rows = wrap(text, size, w - 64, 600);
  const t = lines(rows, { x: x + 64, y: y - 4, size, weight: 600, lh: 1.22 });
  return {
    svg: `<circle cx="${x + 22}" cy="${y + size * 0.55}" r="22" fill="${look.hi}" fill-opacity="0.18"/>${icon('check', { x: x + 10, y: y + size * 0.55 - 12, size: 24, stroke: look.hi, width: 3 })}${t.svg}`,
    bottom: t.bottom,
  };
}

function wrapSvg(look, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter">${background(look)}${body}</svg>`;
}

// ── Layouts ─────────────────────────────────────────────────────────
function featureSvg(f, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || (f.app === 'Admin' ? 'For managers' : f.app) })];
  const e = eyebrow(f.eyebrow, 182, look);
  out.push(e.svg);
  const hd = headline(f.headline, f.hl, e.bottom + 26, look, { max: 82, maxLines: 4 });
  out.push(hd.svg);
  const sub = fit(f.sub, { max: 32, min: 26, maxW: INNER, maxLines: 3, weight: 400 });
  const s = lines(sub.lines, { x: PAD, y: hd.bottom + 16, size: sub.size, fill: MUTED, lh: 1.35 });
  out.push(s.svg);

  const top = Math.max(s.bottom + 44, 660);
  const bottom = H - 168;
  const mw = 448;
  out.push(mockScreen(f.mock, { x: PAD, y: top, w: mw, h: bottom - top }, look));
  // Benefits beside the screen, spread down its height.
  const bx = PAD + mw + 44;
  const bw = W - PAD - bx;
  const items = f.bullets.slice(0, 4);
  const gap = (bottom - top) / items.length;
  items.forEach((b, i) => out.push(checkItem(b, { x: bx, y: top + 14 + i * gap, w: bw, look, size: 28 }).svg));
  out.push(footer(look));
  return wrapSvg(look, out.join(''));
}

function stepsSvg(s, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || 'How it works' })];
  const e = eyebrow(s.eyebrow, 182, look);
  out.push(e.svg);
  const hd = headline(s.headline, s.hl, e.bottom + 26, look, { max: 76, maxLines: 3 });
  out.push(hd.svg);
  const top = hd.bottom + 46;
  const bottom = H - 168;
  const n = s.steps.length;
  const gap = 22;
  const ch = (bottom - top - gap * (n - 1)) / n;
  s.steps.forEach(([title, desc], i) => {
    const y = top + i * (ch + gap);
    out.push(card(PAD, y, INNER, ch, 26, 0.07));
    out.push(`<circle cx="${PAD + 62}" cy="${y + ch / 2}" r="36" fill="${look.hi}"/>
      <text x="${PAD + 62}" y="${y + ch / 2 + 14}" font-size="38" font-weight="900" fill="${look.ink}" text-anchor="middle">${i + 1}</text>`);
    if (i < n - 1) out.push(`<line x1="${PAD + 62}" y1="${y + ch / 2 + 36}" x2="${PAD + 62}" y2="${y + ch + gap + ch / 2 - 36}" stroke="${look.hi}" stroke-opacity="0.45" stroke-width="4" stroke-dasharray="2 10" stroke-linecap="round"/>`);
    const tx = PAD + 128;
    const tw = INNER - 160;
    const t = fit(title, { max: 34, min: 26, maxW: tw, maxLines: 1, weight: 800 });
    const d = fit(desc, { max: 25, min: 21, maxW: tw, maxLines: 2, weight: 400 });
    const blockH = t.size + 12 + d.lines.length * Math.round(d.size * 1.32);
    const ty = y + (ch - blockH) / 2 - 6;
    out.push(lines(t.lines, { x: tx, y: ty, size: t.size, weight: 800 }).svg);
    out.push(lines(d.lines, { x: tx, y: ty + t.size + 12, size: d.size, fill: MUTED, lh: 1.32 }).svg);
  });
  out.push(footer(look));
  return wrapSvg(look, out.join(''));
}

function sectorSvg(s, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || s.label })];
  const e = eyebrow(s.eyebrow, 182, look);
  out.push(e.svg);
  const hd = headline(s.headline, s.hl, e.bottom + 26, look, { max: 80, maxLines: 3 });
  out.push(hd.svg);
  const sub = fit(s.sub, { max: 29, min: 24, maxW: INNER, maxLines: 2, weight: 400 });
  const sb = lines(sub.lines, { x: PAD, y: hd.bottom + 12, size: sub.size, fill: MUTED, lh: 1.35 });
  out.push(sb.svg);
  const top = sb.bottom + 40;
  const bottom = H - 168;
  const gap = 22;
  const tw = (INNER - gap) / 2;
  const th = (bottom - top - gap * 2) / 3;
  s.tiles.slice(0, 6).forEach(([ic, title, line], i) => {
    const x = PAD + (i % 2) * (tw + gap);
    const y = top + Math.floor(i / 2) * (th + gap);
    out.push(card(x, y, tw, th, 26, 0.07));
    const iy = y + (th - 68) / 2;
    out.push(`<rect x="${x + 24}" y="${iy}" width="68" height="68" rx="18" fill="${look.hi}" fill-opacity="0.16"/>${icon(ic, { x: x + 40, y: iy + 16, size: 36, stroke: look.hi, width: 2 })}`);
    const tx = x + 112;
    const maxW = tw - 130;
    const t = fit(title, { max: 27, min: 21, maxW, maxLines: 1, weight: 800 });
    const d = fit(line, { max: 21, min: 18, maxW, maxLines: 2, weight: 400 });
    const blockH = t.size + 10 + d.lines.length * Math.round(d.size * 1.3);
    const ty = y + (th - blockH) / 2 - 4;
    out.push(lines(t.lines, { x: tx, y: ty, size: t.size, weight: 800 }).svg);
    out.push(lines(d.lines, { x: tx, y: ty + t.size + 10, size: d.size, fill: MUTED, lh: 1.3 }).svg);
  });
  out.push(footer(look, { cta: 'Book a free demo' }));
  return wrapSvg(look, out.join(''));
}

const naira = (n) => `₦${Number(n).toLocaleString('en-NG')}`;

function pricingSvg(p, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || 'Pricing' })];
  const e = eyebrow('Simple pricing in naira', 182, look);
  out.push(e.svg);
  const hd = headline('One app for your whole site.', 'From ' + naira(p.plans[0]?.monthly || 0) + ' a month.', e.bottom + 26, look, { max: 66, maxLines: 3 });
  out.push(hd.svg);
  const top = hd.bottom + 36;
  const rows = p.plans.slice(0, 3);
  const notesH = 2 * 46 + 24;
  const gap = 20;
  const ch = Math.min(168, (H - 168 - 24 - notesH - top - gap * (rows.length - 1)) / rows.length);
  rows.forEach((pl, i) => {
    const y = top + i * (ch + gap);
    out.push(card(PAD, y, INNER, ch, 28, 0.07));
    const mid = y + ch / 2;
    out.push(`<text x="${PAD + 36}" y="${mid - 4}" font-size="38" font-weight="800" fill="#fff">${esc(pl.name)}</text>
      <text x="${PAD + 36}" y="${mid + 38}" font-size="24" fill="${MUTED}">${esc(pl.members)}</text>
      <text x="${W - PAD - 36}" y="${mid + 10}" font-size="52" font-weight="900" fill="${look.hi}" text-anchor="end" letter-spacing="-1">${esc(naira(pl.monthly))}</text>
      <text x="${W - PAD - 36}" y="${mid + 46}" font-size="22" fill="${MUTED}" text-anchor="end">per month</text>`);
  });
  const ny = top + rows.length * (ch + gap) + 10;
  const notes = [p.enterprise && 'Enterprise & multi-site: custom pricing', p.annualSave && `Pay annually and save ${p.annualSave}%`].filter(Boolean);
  notes.forEach((n, i) => out.push(`${icon('check', { x: PAD, y: ny + i * 46, size: 28, stroke: look.hi, width: 3 })}<text x="${PAD + 44}" y="${ny + i * 46 + 23}" font-size="26" font-weight="600" fill="#fff">${esc(n)}</text>`));
  out.push(footer(look));
  return wrapSvg(look, out.join(''));
}

function tipSvg(t, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || 'Tip of the day' })];
  const e = eyebrow(`${t.category} tip`, 182, look);
  out.push(e.svg);
  const hd = headline(t.headline, '', e.bottom + 30, look, { max: 80, min: 50, maxLines: 4 });
  out.push(hd.svg);
  const top = hd.bottom + 48;
  const bottom = H - 168;
  const pts = t.points.slice(0, 3);
  const gap = 20;
  const ch = Math.min(230, (bottom - top - gap * (pts.length - 1)) / pts.length);
  pts.forEach((p, i) => {
    const y = top + i * (ch + gap);
    out.push(card(PAD, y, INNER, ch, 26, 0.07));
    out.push(`<text x="${PAD + 40}" y="${y + ch / 2 + 28}" font-size="80" font-weight="900" fill="${look.hi}" fill-opacity="0.9">${i + 1}</text>`);
    const f = fit(p, { max: 36, min: 26, maxW: INNER - 170, maxLines: 3, weight: 600 });
    const bh = f.lines.length * Math.round(f.size * 1.25);
    out.push(lines(f.lines, { x: PAD + 124, y: y + (ch - bh) / 2 - 6, size: f.size, weight: 600, lh: 1.25 }).svg);
  });
  out.push(footer(look));
  return wrapSvg(look, out.join(''));
}

function funSvg(fun, look, extra = {}) {
  const out = [header(look, { tag: extra.greeting || 'Your turn' })];
  const e = eyebrow(fun.label || 'Question of the day', 182, look);
  out.push(e.svg);
  const twoWay = fun.kind === 'thisorthat' && fun.options?.length === 2;
  const top = e.bottom + 60;
  const bottom = H - 168;
  // Big speech card holding the headline.
  const cardH = twoWay ? 300 : bottom - top - 130;
  out.push(card(PAD, top, INNER, cardH, 40, 0.08));
  out.push(`<text x="${PAD + 40}" y="${top + 120}" font-size="160" font-weight="900" fill="${look.hi}" fill-opacity="0.35">“</text>`);
  const hl = fit(fun.headline, { max: twoWay ? 64 : 70, min: 40, maxW: INNER - 120, maxLines: twoWay ? 3 : 6, weight: 800 });
  const blockH = hl.lines.length * Math.round(hl.size * 1.15);
  out.push(lines(hl.lines, { x: W / 2, y: top + (cardH - blockH) / 2 - 10, size: hl.size, weight: 800, lh: 1.15, anchor: 'middle', spacing: -1 }).svg);
  if (twoWay) {
    const oy = top + cardH + 50;
    const ow = (INNER - 120) / 2;
    const oh = bottom - oy - 120;
    fun.options.forEach((o, i) => {
      const x = PAD + i * (ow + 120);
      out.push(`<rect x="${x}" y="${oy}" width="${ow}" height="${oh}" rx="34" fill="${look.hi}" fill-opacity="${i ? 0.12 : 0.22}" stroke="${look.hi}" stroke-opacity="0.5" stroke-width="2"/>`);
      const f = fit(o, { max: 44, min: 28, maxW: ow - 60, maxLines: 3, weight: 800 });
      const bh = f.lines.length * Math.round(f.size * 1.15);
      out.push(lines(f.lines, { x: x + ow / 2, y: oy + (oh - bh) / 2 - 8, size: f.size, weight: 800, lh: 1.15, anchor: 'middle' }).svg);
    });
    const vy = oy + oh / 2;
    out.push(`<circle cx="${W / 2}" cy="${vy}" r="50" fill="${look.hi}"/><text x="${W / 2}" y="${vy + 14}" font-size="38" font-weight="900" fill="${look.ink}" text-anchor="middle">VS</text>`);
  }
  if (fun.sub) {
    const s = fit(fun.sub, { max: 32, min: 24, maxW: INNER - 80, maxLines: 1, weight: 600 });
    const sy = bottom - 82;
    const tw = textW(s.lines[0], s.size, 600) * 0.9;
    out.push(`${icon('message-circle', { x: W / 2 - (tw + 52) / 2, y: sy + 6, size: 36, stroke: look.hi })}<text x="${W / 2 + 26}" y="${sy + 34}" font-size="${s.size}" font-weight="600" fill="${look.hi}" text-anchor="middle">${esc(s.lines[0])}</text>`);
  }
  out.push(footer(look, { cta: 'Comment below' }));
  return wrapSvg(look, out.join(''));
}

function articleSvg(a, look, extra = {}) {
  const coverH = 700;
  const out = [];
  if (a.coverUri) {
    out.push(`<defs><clipPath id="cov"><rect width="${W}" height="${coverH}"/></clipPath>
      <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${look.bg[0]}" stop-opacity="0.55"/><stop offset="0.45" stop-color="${look.bg[0]}" stop-opacity="0.05"/><stop offset="1" stop-color="${look.bg[0]}" stop-opacity="1"/></linearGradient></defs>
      <image href="${a.coverUri}" x="0" y="0" width="${W}" height="${coverH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#cov)"/>
      <rect width="${W}" height="${coverH + 2}" fill="url(#fade)"/>`);
  }
  out.push(header(look, { tag: extra.greeting || 'New on the blog' }));
  const e = eyebrow(`${a.category || 'Guide'} · ${a.readMinutes || 6} min read`, coverH - 30, look);
  out.push(e.svg);
  const t = fit(a.title, { max: 70, min: 44, maxW: INNER, maxLines: 4, weight: 800 });
  t.lines = balance(a.title, t.size, INNER, 800);
  const tt = lines(t.lines, { x: PAD, y: e.bottom + 22, size: t.size, weight: 800, lh: 1.12, spacing: -1 });
  out.push(tt.svg);
  const ex = fit(a.excerpt || '', { max: 30, min: 24, maxW: INNER, maxLines: 3, weight: 400 });
  const room = H - 168 - (tt.bottom + 18);
  const keep = Math.max(0, Math.min(ex.lines.length, Math.floor(room / Math.round(ex.size * 1.38))));
  if (keep) out.push(lines(ex.lines.slice(0, keep), { x: PAD, y: tt.bottom + 14, size: ex.size, fill: MUTED, lh: 1.38 }).svg);
  out.push(footer(look, { cta: 'Read the full guide' }));
  return wrapSvg(look, out.join(''));
}

const LAYOUTS = { feature: featureSvg, steps: stepsSvg, sector: sectorSvg, pricing: pricingSvg, tip: tipSvg, fun: funSvg, article: articleSvg };

function buildSvg(format, data, look, extra) {
  const fn = LAYOUTS[format];
  if (!fn) throw new Error(`Unknown format ${format}`);
  return fn(data, look, extra);
}

function renderPng(svg) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: W },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Inter' },
  });
  return resvg.render().asPng();
}

module.exports = { LOOK, LOOK_FOR_APP, buildSvg, renderPng, W, H };
