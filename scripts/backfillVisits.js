// One-off: copy the original landing-site pageviews (SiteVisit, written by
// POST /api/analytics/visit since Oct 2026) into the new Visit collection so
// the Visitor insights page has history from before the new beacon.
//
//   node scripts/backfillVisits.js --dry-run   # report only, writes nothing
//   node scripts/backfillVisits.js             # insert the missing rows
//
// Idempotent: each SiteVisit becomes one Visit pageview with pageviewId
// "sv-<SiteVisit _id>" and is upserted with $setOnInsert, so re-running (or
// the old endpoint's own dual-write) never duplicates anything. Bots — by the
// stored isBot flag or the current UA/screen rules — are skipped.
//
// Legacy rows have no persistent visitor id (the salted IP hash stands in),
// no time on page, scroll depth or events; the readers treat them as
// "not recorded" for new-vs-returning.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');

const DRY = process.argv.includes('--dry-run') || process.argv.includes('-n');
const BATCH = 500;

// A dry run must not even create the collection or its indexes.
mongoose.set('autoCreate', !DRY);
mongoose.set('autoIndex', !DRY);

const SiteVisit = require('../models/SiteVisit');
const Visit = require('../models/Visit');
const { siteVisitToVisit, isBot } = require('../utils/visitorUtils');

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  console.log(`${DRY ? '[dry run] ' : ''}Backfilling Visit from SiteVisit…`);

  const stats = { scanned: 0, bots: 0, existing: 0, inserted: 0, wouldInsert: 0 };
  const sessions = new Set();
  const visitors = new Set();
  const months = new Map();
  const channels = new Map();
  const countries = new Map();
  let first = null, last = null;
  let batch = [];

  const flush = async () => {
    if (!batch.length) return;
    const ids = batch.map((r) => r.pageviewId);
    const have = new Set((await Visit.find({ pageviewId: { $in: ids } }).select('pageviewId').lean()).map((r) => r.pageviewId));
    const fresh = batch.filter((r) => !have.has(r.pageviewId));
    stats.existing += batch.length - fresh.length;
    if (DRY) {
      stats.wouldInsert += fresh.length;
    } else if (fresh.length) {
      const res = await Visit.bulkWrite(
        fresh.map((row) => ({ updateOne: { filter: { pageviewId: row.pageviewId }, update: { $setOnInsert: row }, upsert: true } })),
        { ordered: false },
      );
      stats.inserted += res.upsertedCount || 0;
      stats.existing += fresh.length - (res.upsertedCount || 0);
    }
    for (const r of fresh) {
      sessions.add(r.sessionId);
      visitors.add(r.visitorId);
      const m = r.timestamp.toISOString().slice(0, 7);
      months.set(m, (months.get(m) || 0) + 1);
      channels.set(r.channel, (channels.get(r.channel) || 0) + 1);
      countries.set(r.country || '??', (countries.get(r.country || '??') || 0) + 1);
    }
    batch = [];
  };

  const cursor = SiteVisit.find({}).sort({ visitedAt: 1 }).lean().cursor();
  for await (const sv of cursor) {
    stats.scanned++;
    if (sv.isBot === true || isBot(sv.userAgent || '', sv.screen)) { stats.bots++; continue; }
    const row = siteVisitToVisit(sv);
    if (!first || row.timestamp < first) first = row.timestamp;
    if (!last || row.timestamp > last) last = row.timestamp;
    batch.push(row);
    if (batch.length >= BATCH) await flush();
  }
  await flush();

  const top = (m, n = 8) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(', ');
  console.log(`Scanned ${stats.scanned} SiteVisit rows (${first ? first.toISOString().slice(0, 10) : '—'} → ${last ? last.toISOString().slice(0, 10) : '—'})`);
  console.log(`  bots skipped:        ${stats.bots}`);
  console.log(`  already in Visit:    ${stats.existing}`);
  console.log(DRY ? `  would insert:        ${stats.wouldInsert}` : `  inserted:            ${stats.inserted}`);
  console.log(`  → ${sessions.size} sessions, ${visitors.size} visitors (by IP hash)`);
  console.log(`  by month:  ${[...months.entries()].sort().map(([k, v]) => `${k} ${v}`).join(', ') || '—'}`);
  console.log(`  channels:  ${top(channels) || '—'}`);
  console.log(`  countries: ${top(countries) || '—'}`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('backfillVisits failed:', err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
