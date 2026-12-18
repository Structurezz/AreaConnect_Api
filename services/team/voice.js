// The AI team's own voices on a call: every line is spoken by that agent's
// voice, generated here with Gemini text-to-speech, instead of the browser's
// built-in voices (which differ by browser and can get stuck, Brave and Chrome
// on a Mac especially). Lines are generated the moment the team writes them,
// so by the time a line's turn comes in the browser its audio is ready.

const crypto = require('crypto');
const { record } = require('./usage');

const MODELS = [...new Set([process.env.TEAM_TTS_MODEL, process.env.SOCIAL_TTS_MODEL, 'gemini-2.5-flash-preview-tts'].filter(Boolean))];

// Each agent's voice (Gemini prebuilt voices). Only the words are sent: any
// style instruction in the text gets read aloud.
const VOICES = {
  bayo: 'Charon',
  chidi: 'Orus',
  ada: 'Leda',
  tunde: 'Puck',
  kemi: 'Zephyr',
  ngozi: 'Sulafat',
  funmi: 'Despina',
};

// Recently made audio, so a line is generated once (prewarm, then the browser
// fetches it). Small: lines are short-lived.
const cache = new Map(); // key → Promise<{ buf, mime }>
const MAX = 300;
const keyOf = (agent, text) => crypto.createHash('sha1').update(`${agent}|${text}`).digest('hex');

// raw 16-bit PCM → WAV (the TTS models return audio/L16).
function wav(pcm, rate = 24000) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function generate(agent, text) {
  const voiceName = VOICES[agent] || VOICES.bayo;
  let lastErr;
  for (const model of MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({
          contents: [{ parts: [{ text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } },
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || `TTS ${res.status}`);
      record(model, j, 'voice');
      const d = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData;
      if (!d?.data) throw new Error('No audio came back');
      const raw = Buffer.from(d.data, 'base64');
      const mime = String(d.mimeType || '').toLowerCase();
      if (mime.includes('wav')) return { buf: raw, mime: 'audio/wav' };
      const rate = Number((/rate=(\d+)/.exec(mime) || [])[1]) || 24000;
      return { buf: wav(raw, rate), mime: 'audio/wav' };
    } catch (err) {
      lastErr = err;
      console.warn(`[team voice] ${model} failed: ${err.message}`);
    }
  }
  throw lastErr;
}

// The audio for one line (from the cache if it's already made or being made).
function lineAudio(agent, text) {
  const t = String(text).slice(0, 1500);
  const k = keyOf(agent, t);
  if (!cache.has(k)) {
    const p = generate(agent, t);
    p.catch(() => cache.delete(k)); // a failure can be retried
    cache.set(k, p);
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
  }
  return cache.get(k);
}

// Start making the audio for lines the team just wrote, three at a time, in
// the order they'll be spoken.
function prewarm(lines = []) {
  if (!process.env.GEMINI_API_KEY) return;
  const todo = (lines || []).filter((l) => l?.agent && l.agent !== 'you' && l.text);
  let i = 0;
  const worker = async () => { while (i < todo.length) { const l = todo[i++]; await lineAudio(l.agent, l.text).catch(() => {}); } };
  for (let n = 0; n < 3; n++) worker();
}

module.exports = { VOICES, lineAudio, prewarm };
