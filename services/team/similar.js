// "Is this the same thing again?" for the AI team: titles, topics and
// captions compared by their meaningful words, so "How Lagos estates can
// automate service charge collection" and "Automate service charge
// collection via Paystack" count as the same article.

const STOP = new Set(`a an the and or for to of in on with how your our you we us can why what when is are be by from at using via into
guide step steps tips tip way ways best new make makes making get gets lagos nigeria nigerian estate estates residential site sites
areaconnector post reel picture video instagram facebook publish share create`.split(/\s+/));

const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(ing|ion|ions|es|s)$/, '')));

// Share of the shorter one's words that the other has too (0–1).
function similarity(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

// The closest earlier text at or over `threshold`, or null.
function closest(text, others, threshold = 0.6) {
  let best = null;
  for (const o of others) {
    const s = similarity(text, o);
    if (s >= threshold && (!best || s > best.score)) best = { text: o, score: s };
  }
  return best;
}

module.exports = { similarity, closest, words };
