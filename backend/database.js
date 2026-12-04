const { MongoClient } = require('mongodb');

async function connectDatabase(name = process.env.MONGO_DB_NAME?.trim()) {
  if (!process.env.MONGO_URI?.trim()) throw new Error('Set MONGO_URI to start NIMASU.');
  const client = new MongoClient(process.env.MONGO_URI.trim(), { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db(name || (client.options.dbName === 'test' ? 'nimasu' : undefined));
    const users = db.collection('users');
    await Promise.all([
      ...['products', 'orders', 'inquiries'].map(collection => db.collection(collection).createIndex({ id: 1 }, { unique: true })),
      users.createIndex({ email: 1 }, { unique: true, sparse: true }),
      users.createIndex({ phone: 1 }, { unique: true, sparse: true, name: 'legacy_phone_unique' }),
      ...['sessions', 'authAttempts', 'adminSessions', 'adminUsedCodes']
        .map(collection => db.collection(collection).createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }))
    ]);
    try {
      await users.dropIndex('phone_1');
    } catch (error) {
      if (error.code !== 27) throw error;
    }
    return { client, db };
  } catch (error) {
    await client.close();
    throw error;
  }
}

module.exports = { connectDatabase };
