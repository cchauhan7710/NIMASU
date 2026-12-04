const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { uploadToCloudinary } = require('./server');
const { connectDatabase } = require('./database');

const dataDirectory = path.join(__dirname, 'data');
const fingerprint = value => createHash('sha256').update(value).digest('hex');

async function readLegacy(name, fallback) {
  try {
    return JSON.parse(await fs.readFile(path.join(dataDirectory, name + '.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function migrate() {
  const [products, orders, inquiries, settings, outbox] = await Promise.all([
    readLegacy('products', []), readLegacy('orders', []), readLegacy('inquiries', []),
    readLegacy('settings', {}), readLegacy('emails-outbox', [])
  ]);
  const { db, client } = await connectDatabase();
  try {
    const catalog = db.collection('products');
    for (const [index, original] of products.entries()) {
      if (await catalog.findOne({ id: original.id }, { projection: { _id: 1 } })) continue;
      const product = { ...original, catalogPosition: -index };
      if (product.image?.startsWith('assets/uploads/')) {
        const imageName = path.basename(product.image);
        const extension = path.extname(imageName).slice(1).toLowerCase();
        if (!['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extension)) throw new Error('Unsupported legacy image type.');
        const bytes = await fs.readFile(path.join(__dirname, 'uploads', imageName));
        product.image = await uploadToCloudinary(
          `data:image/${extension === 'jpg' ? 'jpeg' : extension};base64,${bytes.toString('base64')}`,
          'legacy-' + fingerprint(product.id).slice(0, 32)
        );
        if (!product.image) throw new Error('Cloudinary did not accept a legacy product image.');
      }
      await catalog.updateOne({ id: product.id }, { $setOnInsert: product }, { upsert: true });
    }
    for (const [name, records] of [['orders', orders], ['inquiries', inquiries]]) {
      for (const record of records) {
        await db.collection(name).updateOne({ id: record.id }, { $setOnInsert: record }, { upsert: true });
      }
    }
    await db.collection('settings').updateOne({ _id: 'store' }, { $setOnInsert: settings }, { upsert: true });
    for (const entry of outbox) {
      const _id = 'legacy-' + fingerprint(JSON.stringify(entry));
      await db.collection('emailOutbox').updateOne({ _id }, { $setOnInsert: entry }, { upsert: true });
    }
    console.log(`Migration checked ${products.length} products, ${orders.length} orders, ${inquiries.length} inquiries and ${outbox.length} email records.`);
  } finally {
    await client.close();
  }
}

migrate().catch(error => {
  console.error('Migration stopped:', error.code || error.message);
  process.exitCode = 1;
});
