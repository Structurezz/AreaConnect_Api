// Shrinks blog header photos made before compression (Gemini's 600–800 KB
// originals) to 1200 px JPEGs (~120 KB) so link previews show on WhatsApp.
// The originals are kept: pages built before this still point at them.
//   node scripts/compressBlogPhotos.js
require('dotenv').config();
const mongoose = require('mongoose');
const { GridFSBucket } = require('mongodb');
const Article = require('../models/Article');
const { webJpeg, storeImage } = require('../services/blogImages');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  const bucket = new GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
  const files = mongoose.connection.db.collection('uploads.files');
  let done = 0;
  for (const a of await Article.find({ 'cover.provider': 'gemini' })) {
    const id = String(a.cover.url || '').split('/').pop();
    if (!/^[a-f0-9]{24}$/.test(id)) continue;
    const f = await files.findOne({ _id: new mongoose.Types.ObjectId(id) });
    if (!f || f.length <= 300 * 1024) continue;
    const chunks = [];
    for await (const c of bucket.openDownloadStream(f._id)) chunks.push(c);
    const { buf, contentType } = await webJpeg(Buffer.concat(chunks), f.contentType);
    const nid = await storeImage(buf, contentType, f.filename, { ...(f.metadata || {}), compressedFrom: id });
    await Article.updateOne({ _id: a._id }, { $set: { 'cover.url': `/files/${nid}`, 'cover.photoId': `gemini-${nid}` } });
    done++;
    console.log(`✓ ${a.title} (${Math.round(f.length / 1024)} → ${Math.round(buf.length / 1024)} KB)`);
  }
  console.log(`Compressed ${done} photos`);
  if (done && process.env.NETLIFY_BUILD_HOOK) await fetch(process.env.NETLIFY_BUILD_HOOK, { method: 'POST' }).catch(() => {});
  process.exit();
})();
