import crypto from 'node:crypto';
import path from 'node:path';
import { Binary, MongoClient } from 'mongodb';

let clientPromise = null;
let dbPromise = null;
let cachedUri = '';

export function getMongoUri() {
  return String(process.env.MONGODB_URI || '').trim();
}

export function isMongoEnabled() {
  return Boolean(getMongoUri());
}

function resolveDbName(uri) {
  const explicit = String(process.env.MONGODB_DB_NAME || '').trim();
  if (explicit) return explicit;

  try {
    const parsed = new URL(uri);
    const name = parsed.pathname.replace(/^\/+/, '').trim();
    if (name) return decodeURIComponent(name);
  } catch {
    // Fallback below
  }

  return 'gdg_creators_corner';
}

export async function getDb() {
  const uri = getMongoUri();
  if (!uri) {
    throw new Error('MONGODB_URI is not configured.');
  }

  if (!dbPromise || cachedUri !== uri) {
    cachedUri = uri;
    clientPromise = new MongoClient(uri).connect();
    dbPromise = clientPromise
      .then((client) => client.db(resolveDbName(uri)))
      .catch((err) => {
        clientPromise = null;
        dbPromise = null;
        throw err;
      });
  }

  return dbPromise;
}

export async function ensureMongoSeeded(localStories = [], localSuggestions = []) {
  const db = await getDb();
  const meta = db.collection('meta');
  const storiesCol = db.collection('stories');
  const suggestionsCol = db.collection('suggestions');

  await storiesCol.createIndex({ slug: 1 }, { unique: true });

  const marker = await meta.findOne({ _id: 'seed_v1' });
  if (marker) return;

  const existingStoryCount = await storiesCol.countDocuments();
  if (existingStoryCount === 0 && localStories.length > 0) {
    try {
      await storiesCol.insertMany(
        localStories.map((story) => ({ _id: story.id, ...story })),
        { ordered: false }
      );
      console.log(`Seeded ${localStories.length} initial stories into MongoDB.`);
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }

  const existingSuggestionCount = await suggestionsCol.countDocuments();
  if (existingSuggestionCount === 0 && localSuggestions.length > 0) {
    try {
      await suggestionsCol.insertMany(
        localSuggestions.map((item) => ({ _id: item.id, ...item })),
        { ordered: false }
      );
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }

  try {
    await meta.insertOne({
      _id: 'seed_v1',
      done: true,
      seededAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
}

export function stripMongoId(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return rest;
}

export async function saveUploadToMongo(buffer, mimetype, ext) {
  const db = await getDb();
  const filename = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  await db.collection('uploads').insertOne({
    _id: filename,
    contentType: mimetype,
    data: new Binary(buffer),
    createdAt: new Date().toISOString(),
  });
  return `/uploads/${filename}`;
}

export async function getUploadFromMongo(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName || safeName === '.' || safeName === '..') return null;

  const db = await getDb();
  const doc = await db.collection('uploads').findOne({ _id: safeName });
  if (!doc || !doc.data) return null;

  const buffer = Buffer.isBuffer(doc.data)
    ? doc.data
    : Buffer.from(doc.data.buffer || doc.data.value(true));

  return {
    contentType: doc.contentType || 'application/octet-stream',
    buffer,
  };
}

export async function deleteUploadFromMongo(imageUrl) {
  if (!imageUrl || !imageUrl.startsWith('/uploads/')) return;
  const filename = path.basename(imageUrl);
  if (!filename) return;

  try {
    const db = await getDb();
    await db.collection('uploads').deleteOne({ _id: filename });
  } catch (err) {
    console.error('Failed to delete unused MongoDB upload:', err?.message || err);
  }
}
