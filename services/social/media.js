// Reel videos and their poster frames live in GridFS (bucket "socialMedia");
// still pictures are small enough to stay on the SocialPost row.
const mongoose = require('mongoose');

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'socialMedia' });
const oid = (id) => new mongoose.Types.ObjectId(String(id));

function saveFile(buffer, filename, contentType) {
  return new Promise((resolve, reject) => {
    const up = bucket().openUploadStream(filename, { contentType, metadata: { contentType } });
    up.once('error', reject).once('finish', () => resolve(up.id));
    up.end(buffer);
  });
}

async function readFile(id) {
  const chunks = [];
  for await (const c of bucket().openDownloadStream(oid(id))) chunks.push(c);
  return Buffer.concat(chunks);
}

const streamFile = (id, range) => bucket().openDownloadStream(oid(id), range);

async function deleteFile(id) {
  if (id) await bucket().delete(oid(id)).catch(() => {});
}

async function exists(id) {
  if (!id) return false;
  return Boolean(await mongoose.connection.db.collection('socialMedia.files').findOne({ _id: oid(id) }, { projection: { _id: 1 } }));
}

// { length, contentType } for serving with Content-Length.
async function stat(id) {
  const f = await mongoose.connection.db.collection('socialMedia.files').findOne({ _id: oid(id) });
  return f ? { length: f.length, contentType: f.contentType || f.metadata?.contentType } : null;
}

module.exports = { saveFile, readFile, streamFile, deleteFile, exists, stat };
