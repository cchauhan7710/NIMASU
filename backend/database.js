const { MongoClient } = require('mongodb');

async function connectDatabase(name = process.env.MONGO_DB_NAME?.trim()) {
  if (!process.env.MONGO_URI?.trim()) throw new Error('Set MONGO_URI to start NIMASU.');
  const client = new MongoClient(process.env.MONGO_URI.trim(), { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db(name || (client.options.dbName === 'test' ? 'nimasu' : undefined));
    await Promise.all([
      ...['products', 'orders', 'inquiries'].map(collection => db.collection(collection).createIndex({ id: 1 }, { unique: true })),
      db.collection('users').createIndex({ phone: 1 }, { unique: true }),
      ...['sessions', 'authAttempts'].map(collection => db.collection(collection).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }))
    ]);
    return { client, db };
  } catch (error) {
    await client.close();
    throw error;
  }
}

module.exports = { connectDatabase };
