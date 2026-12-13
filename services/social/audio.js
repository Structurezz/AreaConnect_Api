// Sound for Reels: a voiceover (Gemini TTS), an original backing track
// synthesised here (no third-party music, so nothing can be claimed or
// muted), and the apps' own sound effects at taps and success moments.
// Everything is mixed with ffmpeg: the music ducks under the voice and the
// result is normalised to about -14 LUFS (where Instagram and Facebook
// play Reels), AAC 48 kHz stereo once muxed.
//
// Nothing here may fail a Reel: no Gemini key, a TTS error or a timeout just
// means music + effects only.
//
// Env vars:
//   SOCIAL_TTS_MODEL  Default gemini-2.5-flash-preview-tts
//   SOCIAL_TTS_VOICE  A Gemini prebuilt voice. Default Sulafat (warm)
//   SOCIAL_TTS_OFF    "true" to skip the voiceover

const crypto = require('crypto');
const { existsSync } = require('fs');
const { mkdir, readFile, writeFile } = require('fs/promises');
const { tmpdir } = require('os');
const { join } = require('path');
const { execFile } = require('child_process');

const SR = 48000;
const TTS_MODEL = process.env.SOCIAL_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
const TTS_VOICE = process.env.SOCIAL_TTS_VOICE || 'Sulafat';
const SOUNDS = join(__dirname, '..', '..', 'assets', 'sounds');
// name → [file, gain]
const SFX = {
  click: ['click.wav', 0.35],
  success: ['success.wav', 0.4],
  payment: ['payment.wav', 0.4],
  message: ['message.wav', 0.35],
  alert: ['alert.wav', 0.3],
  siren: ['siren.mp3', 0.45],
  whoosh: ['whoosh.wav', 0.3],
};

// ── WAV ─────────────────────────────────────────────────────────────
function wavBuffer(pcm16, rate, channels) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm16.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm16.length, 40);
  return Buffer.concat([h, pcm16]);
}

// ── Voiceover (Gemini TTS) ──────────────────────────────────────────
const CACHE = join(tmpdir(), 'ac-social-tts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Words the voice should say differently from how they're written.
function speakable(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/area-connector\.com/gi, 'area connector dot com')
    .replace(/AreaConnector/g, 'Area Connector')
    .replace(/AreaMates/g, 'Area Mates')
    .replace(/AreaGuards/g, 'Area Guards')
    .replace(/₦\s?([\d,]+)/g, '$1 naira')
    .replace(/\bSOS\b/g, 'S.O.S.')
    .replace(/\bQR\b/g, 'Q.R.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// PCM (16-bit mono) without the silence before and after the words.
function trimSilence(pcm) {
  const n = pcm.length >> 1;
  const thr = 400;
  let a = 0, b = n - 1;
  while (a < n && Math.abs(pcm.readInt16LE(a * 2)) < thr) a++;
  while (b > a && Math.abs(pcm.readInt16LE(b * 2)) < thr) b--;
  const pad = 24000 * 0.04;
  a = Math.max(0, a - pad); b = Math.min(n - 1, b + pad);
  return pcm.subarray(a * 2, (b + 1) * 2);
}

async function ttsRequest(text, voice) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${TTS_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Say warmly and cheerfully, like a friendly Lagos radio presenter, at an easy natural pace: ${text}` }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
  });
  if (!res.ok) {
    const err = new Error(`TTS ${res.status}: ${(await res.text()).slice(0, 160)}`);
    err.status = res.status;
    throw err;
  }
  const j = await res.json();
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
  if (!part) throw new Error('TTS returned no audio');
  const rate = Number((/rate=(\d+)/.exec(part.inlineData.mimeType || '') || [])[1]) || 24000;
  return { pcm: Buffer.from(part.inlineData.data, 'base64'), rate };
}

// One line → { file (WAV), seconds } or null. Cached on disk by text, so a
// journey's fixed script is only synthesised once per server.
async function speak(text, { voice = TTS_VOICE } = {}) {
  const line = speakable(text);
  if (!line || !process.env.GEMINI_API_KEY || process.env.SOCIAL_TTS_OFF === 'true') return null;
  await mkdir(CACHE, { recursive: true });
  const file = join(CACHE, `${crypto.createHash('sha1').update(`${TTS_MODEL}|${voice}|v2|${line}`).digest('hex')}.wav`);
  if (!existsSync(file)) {
    let got;
    for (let attempt = 1; attempt <= 3 && !got; attempt++) {
      try {
        got = await ttsRequest(line, voice);
      } catch (err) {
        if (attempt === 3 || (err.status && err.status < 429 && err.status !== 408)) { console.warn(`[social] voiceover skipped ("${line.slice(0, 40)}…"): ${err.message}`); return null; }
        await sleep(attempt * 4000);
      }
    }
    const pcm = trimSilence(got.pcm);
    if (pcm.length < got.rate * 0.3) return null; // under 0.15 s: not speech
    await writeFile(file, wavBuffer(pcm, got.rate, 1));
  }
  const buf = await readFile(file);
  return { file, seconds: (buf.length - 44) / buf.readUInt32LE(28), text: line }; // byte rate at offset 28
}

// Several lines, a few at a time (the TTS API is rate-limited). Lines that
// fail come back null.
async function speakAll(lines, opts) {
  const out = new Array(lines.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < lines.length) {
      const i = next++;
      out[i] = await speak(lines[i], opts).catch(() => null);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

// ── Music: an original, seeded backing track ────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const PROGRESSIONS = [[0, 4, 5, 3], [5, 3, 0, 4], [0, 5, 3, 4], [3, 4, 2, 5], [0, 3, 5, 4], [3, 0, 4, 5]];
const ARPS = [[0, 1, 2, 1, 3, 2, 1, 2], [0, 2, 1, 2, 3, 2, 1, 0], [0, 1, 2, 3, 2, 1, 2, 1], [2, 1, 0, 1, 2, 3, 2, 1]];
const BASS = [[0, 2.5, 3], [0, 1.5, 2, 3.5], [0, 2, 2.5], [0, 0.5, 2, 3]]; // beats in the bar

// Upbeat, pleasant loop: soft pad chords, a plucked arpeggio, bass, kick,
// clap and hats. `seed` picks key, tempo, progression and patterns.
function synthMusic(seconds, seed = Date.now()) {
  const rnd = mulberry32(seed);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const root = 57 + pick([0, 2, 3, 5, 7, -2]); // A3-ish, a few keys
  const bpm = 100 + Math.floor(rnd() * 16);
  const prog = pick(PROGRESSIONS);
  const arp = pick(ARPS);
  const bassPat = pick(BASS);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const n = Math.ceil(seconds * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const deg = (d, oct = 0) => root + MAJOR[((d % 7) + 7) % 7] + 12 * (Math.floor(d / 7) + oct);
  const chordOf = (b) => { const d = prog[b % prog.length]; return [deg(d), deg(d + 2), deg(d + 4), deg(d + 7)]; };

  const add = (start, dur, fn, panL = 0.5) => {
    const s0 = Math.max(0, Math.floor(start * SR)), s1 = Math.min(n, Math.floor((start + dur) * SR));
    const pr = Math.sqrt(1 - panL), pl = Math.sqrt(panL);
    for (let i = s0; i < s1; i++) { const v = fn((i - s0) / SR); L[i] += v * pl; R[i] += v * pr; }
  };

  const bars = Math.ceil(seconds / bar) + 1;
  let noiseState = seed | 1;
  const noise = () => { noiseState ^= noiseState << 13; noiseState ^= noiseState >>> 17; noiseState ^= noiseState << 5; return ((noiseState >>> 0) / 4294967296) * 2 - 1; };

  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    const chord = chordOf(b);
    const full = b >= 1; // bar 0: pad + pluck only
    // Pad: three chord tones, soft triangle-ish tone with slow swell.
    for (const [k, m] of chord.slice(0, 3).entries()) {
      const f = hz(m), det = 1 + (k - 1) * 0.0015;
      add(t0, bar + 0.25, (t) => {
        const env = Math.min(1, t / 0.35) * Math.min(1, (bar + 0.25 - t) / 0.3);
        const ph = 2 * Math.PI * f * det * t;
        return 0.045 * env * (Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.1 * Math.sin(3 * ph));
      }, 0.35 + k * 0.15);
    }
    // Pluck arpeggio on eighths, an octave up.
    for (let e = 0; e < 8; e++) {
      const m = chord[arp[e] % chord.length] + 12;
      const f = hz(m);
      add(t0 + e * beat / 2, 0.5, (t) => {
        const env = Math.exp(-t * 9) * Math.min(1, t / 0.004);
        const ph = 2 * Math.PI * f * t;
        return 0.06 * env * (Math.sin(ph) + 0.35 * Math.sin(2 * ph) * Math.exp(-t * 14));
      }, e % 2 ? 0.3 : 0.7);
    }
    if (!full) continue;
    // Bass.
    for (const at of bassPat) {
      const f = hz(chord[0] - 24);
      add(t0 + at * beat, beat * 0.9, (t) => {
        const env = Math.min(1, t / 0.008) * Math.exp(-t * 3.2);
        const ph = 2 * Math.PI * f * t;
        return 0.16 * env * Math.tanh(1.6 * (Math.sin(ph) + 0.3 * Math.sin(2 * ph)));
      });
    }
    // Kick on 1 and 3 (+ an extra on the "and" of 4 every other bar).
    for (const at of b % 2 ? [0, 2, 3.5] : [0, 2]) {
      add(t0 + at * beat, 0.32, (t) => {
        const f = 45 + 90 * Math.exp(-t * 28);
        return 0.32 * Math.exp(-t * 11) * Math.sin(2 * Math.PI * f * t + 0);
      });
    }
    // Clap on 2 and 4.
    for (const at of [1, 3]) {
      let lp = 0;
      add(t0 + at * beat, 0.2, (t) => {
        const x = noise(); lp += 0.25 * (x - lp);
        const env = Math.exp(-t * 22) * (t < 0.012 ? 0.7 : 1);
        return 0.07 * env * (x - lp);
      });
    }
    // Hats on eighths, offbeats a little louder.
    for (let e = 0; e < 8; e++) {
      let lp = 0;
      add(t0 + e * beat / 2, 0.06, (t) => {
        const x = noise(); lp += 0.5 * (x - lp);
        return (e % 2 ? 0.035 : 0.02) * Math.exp(-t * 70) * (x - lp);
      }, e % 2 ? 0.62 : 0.4);
    }
  }

  // Fades, soft clip, 16-bit.
  const fadeIn = 0.4 * SR, fadeOut = Math.min(2, seconds / 4) * SR;
  let peak = 1e-6;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const g = 0.8 / peak;
  const pcm = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fadeIn, (n - i) / fadeOut);
    pcm.writeInt16LE(Math.round(Math.tanh(L[i] * g) * env * 32000), i * 4);
    pcm.writeInt16LE(Math.round(Math.tanh(R[i] * g) * env * 32000), i * 4 + 2);
  }
  return { wav: wavBuffer(pcm, SR, 2), bpm, root, seed };
}

// ── Mixing ──────────────────────────────────────────────────────────
const run = (bin, args) => new Promise((resolve, reject) => execFile(bin, args, { timeout: 5 * 60_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(new Error(`ffmpeg: ${String(stderr || err.message).trim().slice(-300)}`)) : resolve({ stdout, stderr }))));

// Mix the soundtrack to `out` (WAV, 48 kHz stereo, about -14 LUFS).
//   voice: [{ at (s), file }]   sfx: [{ at (s), name }]
// Returns { file, voiced, loudness }.
async function mixSoundtrack({ ffmpeg, seconds, voice = [], sfx = [], seed, dir, out }) {
  const musicFile = join(dir, 'music.wav');
  await writeFile(musicFile, synthMusic(seconds + 0.5, seed).wav);
  const inputs = ['-i', musicFile];
  const parts = [];
  const mixIn = [];
  const voices = voice.filter((v) => v?.file);
  let idx = 1;
  const delayed = (i, at, gain = 1) => `[${i}:a]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${gain},adelay=${Math.max(0, Math.round(at * 1000))}:all=1`;
  for (const v of voices) { inputs.push('-i', v.file); parts.push(`${delayed(idx, v.at, 1.0)}[v${idx}]`); idx++; }
  const sfxIn = [];
  for (const s of sfx.slice(0, 80)) {
    const def = SFX[s.name];
    if (!def || !existsSync(join(SOUNDS, def[0]))) continue;
    inputs.push('-i', join(SOUNDS, def[0]));
    parts.push(`${delayed(idx, s.at, (s.gain ?? 1) * def[1])}[s${idx}]`);
    sfxIn.push(`[s${idx}]`);
    idx++;
  }
  parts.push(`[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${voices.length ? 0.5 : 0.7}[mus]`);
  if (voices.length) {
    const vl = voices.map((_, i) => `[v${i + 1}]`).join('');
    parts.push(`${vl}amix=inputs=${voices.length}:normalize=0:duration=longest,apad[vox]`);
    parts.push('[vox]asplit=2[vo][sc]');
    parts.push('[mus][sc]sidechaincompress=threshold=0.015:ratio=9:attack=25:release=450:knee=4[duck]');
    mixIn.push('[duck]', '[vo]');
  } else {
    mixIn.push('[mus]');
  }
  mixIn.push(...sfxIn);
  parts.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:normalize=0:duration=first,atrim=0:${seconds.toFixed(3)},afade=t=out:st=${Math.max(0, seconds - 1.2).toFixed(3)}:d=1.2[mix]`);
  const raw = join(dir, 'mix-raw.wav');
  await run(ffmpeg, ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', parts.join(';'), '-map', '[mix]', '-ar', String(SR), '-ac', '2', '-c:a', 'pcm_s16le', raw]);
  // Two-pass loudnorm to -14 LUFS, -1.5 dBTP.
  const target = 'I=-14:TP=-1.5:LRA=11';
  let loudness = null;
  try {
    const { stderr } = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', raw, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-']);
    const m = JSON.parse(stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1));
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', raw, '-af', `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`, '-ar', String(SR), '-ac', '2', '-c:a', 'pcm_s16le', out]);
    loudness = { input: Number(m.input_i) };
  } catch (err) {
    console.warn(`[social] loudnorm failed (${err.message}); using the raw mix`);
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', raw, '-c', 'copy', out]);
  }
  return { file: out, voiced: voices.length, loudness };
}

// ── Scripts for studio Reels ────────────────────────────────────────
const clean = (s) => String(s || '').replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
const sentence = (s) => { const t = clean(s); return t && !/[.!?]$/.test(t) ? `${t}.` : t; };

// 2–4 short lines from what the post shows: headline, a couple of points,
// and the call to action. Each line has a role, which picks its scene in
// the Reel (director.js): greet / hook (big words), points (phone close-up
// with a card per point), talk (subtitles) and cta (end card).
function studioPlan(spec = {}) {
  const lines = [];
  if (spec.greeting) lines.push({ role: 'greet', text: `${clean(spec.greeting)} from Area Connector!` });
  if (spec.kind === 'fun' && spec.fun?.question) {
    lines.push({ role: 'hook', text: sentence(spec.fun.question) });
    if (spec.fun.options?.length === 2) lines.push({ role: 'cta', text: `${clean(spec.fun.options[0])}, or ${clean(spec.fun.options[1])}? Tell us in the comments.` });
    else lines.push({ role: 'cta', text: 'Tell us in the comments.' });
    return lines.slice(0, 4);
  }
  if (spec.kind === 'article' && spec.article?.title) {
    lines.push({ role: 'talk', text: `New on the Area Connector blog: ${sentence(spec.article.title)}` });
    lines.push({ role: 'cta', text: 'Read the full guide at area-connector.com.' });
    return lines.slice(0, 4);
  }
  if (spec.kind === 'pricing' && spec.pricing?.plans?.length) {
    lines.push({ role: 'hook', text: 'One app for your whole site, with simple monthly pricing in naira.' });
    lines.push({ role: 'talk', text: `Plans start from ${spec.pricing.plans[0].monthly.toLocaleString('en-NG')} naira a month.` });
    lines.push({ role: 'cta', text: 'Try it free for fourteen days at area-connector.com.' });
    return lines.slice(0, 4);
  }
  const head = (spec.head || []).map(clean).filter(Boolean).join(' ');
  if (head) lines.push({ role: 'hook', text: sentence(head) });
  const pts = (spec.points || []).map(clean).filter(Boolean);
  if (pts.length >= 2) lines.push({ role: 'points', text: `${pts[0]}. ${pts[1]}${pts[2] ? `. And ${pts[2].charAt(0).toLowerCase()}${pts[2].slice(1)}` : ''}.`.replace(/\.\./g, '.') });
  else if (spec.sub) lines.push({ role: 'talk', text: sentence(spec.sub) });
  lines.push({ role: 'cta', text: /demo/i.test(spec.cta || '') ? 'Book a free demo at area-connector.com.' : 'Start your free trial at area-connector.com.' });
  return lines.slice(0, 4);
}
const studioScript = (spec) => studioPlan(spec).map((l) => l.text);

module.exports = { speak, speakAll, speakable, synthMusic, mixSoundtrack, studioScript, studioPlan, SFX, SR, TTS_MODEL, TTS_VOICE };
