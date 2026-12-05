const { randomUUID, createHash } = require('node:crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { sendNotificationEmail } = require('./mailer');
const { connectDatabase } = require('./database');
const { getCustomer, handleCustomerAuth } = require('./customer-auth');
const { consumeAdminCode, decodeSecret, digest, equal, newAdminToken } = require('./admin-otp');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(__dirname, '.env'));

const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const UPLOADS_URL_PREFIX = '/assets/uploads/';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

function adminConfiguration() {
  const username = process.env.NIMASU_ADMIN_ID?.trim() || 'NIMSU store';
  const password = process.env.NIMASU_ADMIN_PASSWORD;
  const secret = process.env.NIMASU_ADMIN_TOTP_SECRET?.trim().toUpperCase() || '';
  return { username, password, secret };
}

function adminSessionId(req) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
  return token ? digest(token) : null;
}

function adminCredentialTag({ username, password, secret }) {
  return digest(JSON.stringify([username, password, secret]));
}

async function authorizeAdmin(db, req, res) {
  const config = adminConfiguration();
  const { username, password, secret } = config;
  if (!password) {
    sendJson(res, 503, { error: 'Set NIMASU_ADMIN_PASSWORD on the server to enable owner access.' });
    return false;
  }
  if (username.includes(':')) {
    sendJson(res, 503, { error: 'NIMASU_ADMIN_ID cannot contain a colon.' });
    return false;
  }
  const id = adminSessionId(req);
  if (id && await db.collection('adminSessions').findOne({
    _id: id, credentials: adminCredentialTag(config), expiresAt: { $gt: new Date() }
  })) return true;
  const expected = 'Basic ' + Buffer.from(username + ':' + password, 'utf8').toString('base64');
  if (secret || !equal(req.headers.authorization || '', expected)) {
    sendJson(res, 401, { error: secret ? 'Sign in with your admin verification code.' : 'Incorrect admin ID or password.' });
    return false;
  }
  return true;
}

async function handleAdminLogin(db, req, res) {
  if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
    return sendJson(res, 403, { error: 'Cross-origin admin sign-in is forbidden.' });
  }
  const config = adminConfiguration();
  const { username, password, secret } = config;
  if (!password || username.includes(':') || (secret && !decodeSecret(secret))) {
    return sendJson(res, 503, { error: 'Store Admin sign-in needs server configuration.' });
  }
  const expected = 'Basic ' + Buffer.from(username + ':' + password, 'utf8').toString('base64');
  if (!secret) {
    if (!equal(req.headers.authorization || '', expected)) return sendJson(res, 401, { error: 'Incorrect admin ID or password.' });
    return sendJson(res, 200, { ok: true });
  }
  let body;
  try {
    body = JSON.parse(await readBody(req, 1024));
  } catch {
    return sendJson(res, 400, { error: 'Invalid sign-in request.' });
  }
  const windowMs = 15 * 60 * 1000;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const attempts = await db.collection('authAttempts').findOneAndUpdate(
    { _id: 'admin:' + digest(`${windowStart}:${req.socket.remoteAddress}`) },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart + windowMs) } },
    { upsert: true, returnDocument: 'after' }
  );
  if (attempts.count > 15) return sendJson(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
  if (!equal(req.headers.authorization || '', expected)) return sendJson(res, 401, { error: 'Incorrect admin ID or password.' });
  if (!body?.code) return sendJson(res, 428, { codeRequired: true, error: 'Enter your authenticator or backup code.' });
  if (typeof body.code !== 'string' || !await consumeAdminCode(db, secret, body.code)) {
    return sendJson(res, 401, { error: 'Incorrect or already used verification code.' });
  }
  const token = newAdminToken();
  await db.collection('adminSessions').insertOne({
    _id: digest(token), credentials: adminCredentialTag(config), expiresAt: new Date(Date.now() + 60 * 60 * 1000)
  });
  return sendJson(res, 200, { token });
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function readBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function uploadToCloudinary(dataUrl, publicId) {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret) return null;

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'nimasu';
  const params = { folder, ...(publicId ? { public_id: publicId } : {}), timestamp: String(timestamp) };
  const signature = createHash('sha1')
    .update(Object.entries(params).map(([key, value]) => `${key}=${value}`).join('&') + apiSecret)
    .digest('hex');

  const form = new FormData();
  form.append('file', dataUrl);
  form.append('api_key', apiKey);
  for (const [key, value] of Object.entries(params)) form.append(key, value);
  form.append('signature', signature);

  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data.secure_url || data.url || null;
}

function sanitizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

async function handleApi(db, client, req, res, pathname) {
  if (pathname === '/api/account' || pathname.startsWith('/api/account/')) {
    return handleCustomerAuth(db, req, res, pathname, readBody, sendJson);
  }
  const products = db.collection('products');
  const orders = db.collection('orders');
  const inquiries = db.collection('inquiries');
  const settings = db.collection('settings');
  const getSettings = async () => (await settings.findOne({ _id: 'store' }, { projection: { _id: 0 } })) || {};
  const logToOutbox = entry => db.collection('emailOutbox').insertOne({ ...entry, createdAt: new Date() });
  const productWrite = (req.method === 'POST' && pathname === '/api/products')
    || (['PATCH', 'DELETE'].includes(req.method) && pathname.startsWith('/api/products/'));
  const ownerRoute = pathname === '/api/admin' || productWrite
    || (req.method === 'PUT' && pathname === '/api/settings')
    || (req.method === 'GET' && ['/api/orders', '/api/inquiries'].includes(pathname));
  if (req.method === 'POST' && pathname === '/api/admin') return handleAdminLogin(db, req, res);
  if (ownerRoute && !await authorizeAdmin(db, req, res)) return;
  if (req.method === 'GET' && pathname === '/api/admin') return sendJson(res, 200, { ok: true });
  if (req.method === 'DELETE' && pathname === '/api/admin') {
    const id = adminSessionId(req);
    if (id) await db.collection('adminSessions').deleteOne({ _id: id });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      cloudinaryConfigured: Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET),
      adminConfigured: Boolean(process.env.NIMASU_ADMIN_PASSWORD),
      smtpConfigured: Boolean(process.env.SMTP_PASS || (await getSettings()).smtpPass),
      timestamp: new Date().toISOString()
    });
  }

  if (req.method === 'GET' && pathname === '/api/products') {
    const catalog = await products.find({}, { projection: { _id: 0, catalogPosition: 0 } })
      .sort({ catalogPosition: -1, _id: -1 }).toArray();
    return sendJson(res, 200, { products: catalog });
  }

  if (req.method === 'POST' && pathname === '/api/products') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const title = String(body.title || '').trim();
      const price = Number(body.price);
      if (!title || !Number.isFinite(price) || price < 0) {
        return sendJson(res, 400, { error: 'Valid product title and price are required.' });
      }
      let image = String(body.imageUrl || '').trim();
      if (body.imageData) {
        if (!/^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i.test(body.imageData)) {
          return sendJson(res, 400, { error: 'Unsupported image format.' });
        }
        let uploadedUrl = null;
        try {
          uploadedUrl = await uploadToCloudinary(body.imageData);
        } catch {
          uploadedUrl = null;
        }
        if (!uploadedUrl) return sendJson(res, 502, { error: 'Cloudinary could not save the image. Please try again.' });
        image = uploadedUrl;
      }
      if (image && !/^https?:\/\//i.test(image) && !/^assets\/[\w/.-]+$/i.test(image)) {
        return sendJson(res, 400, { error: 'Enter an HTTP(S) image URL.' });
      }
      if (!image) image = 'assets/products/default.svg';

      const requestedCategory = String(body.category || '').trim();
      const knownCategories = ['Hair Accessories', 'Jewellery & Bangles', 'Beauty & Nails', 'Bottles & Tumblers', 'Gifts & Decor'];
      const category = knownCategories.find(name => name.toLowerCase() === requestedCategory.toLowerCase())
        || requestedCategory || 'General';
      const product = {
        id: `nim-${randomUUID()}`,
        title,
        category,
        trend: String(body.trend || 'Trending Now').trim(),
        price,
        moq: Math.max(1, parseInt(body.moq, 10) || 1),
        stock: Math.max(0, parseInt(body.stock, 10) || 0),
        variants: Math.max(1, parseInt(body.variants, 10) || 1),
        badge: String(body.badge || '').trim(),
        description: String(body.description || '').trim(),
        image,
        whatsapp: sanitizePhone(body.whatsapp)
      };

      await products.insertOne({ ...product, catalogPosition: Date.now() });
      return sendJson(res, 201, { product });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Invalid product payload' });
    }
  }

  if (req.method === 'PATCH' && pathname.startsWith('/api/products/')) {
    let stock;
    try {
      ({ stock } = JSON.parse(await readBody(req)));
    } catch {
      return sendJson(res, 400, { error: 'Invalid stock payload.' });
    }
    if (!Number.isSafeInteger(stock) || stock < 0) {
      return sendJson(res, 400, { error: 'Stock must be a non-negative whole number.' });
    }
    const id = decodeURIComponent(pathname.slice('/api/products/'.length));
    const product = await products.findOneAndUpdate({ id }, { $set: { stock } }, {
      returnDocument: 'after', projection: { _id: 0, catalogPosition: 0 }
    });
    if (!product) return sendJson(res, 404, { error: 'Product not found.' });
    return sendJson(res, 200, { product });
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/products/')) {
    const id = decodeURIComponent(pathname.replace('/api/products/', ''));
    const result = await products.deleteOne({ id });
    if (!result.deletedCount) return sendJson(res, 404, { error: 'Product not found.' });
    return sendJson(res, 200, { deletedId: id });
  }

  if (req.method === 'GET' && pathname === '/api/settings') {
    const includePrivate = Boolean(req.headers.authorization);
    if (includePrivate && !await authorizeAdmin(db, req, res)) return;
    const s = await getSettings();
    return sendJson(res, 200, {
      settings: {
        storeName: s.storeName || 'nimasu',
        defaultWhatsapp: s.defaultWhatsapp || '917814955162',
        ...(includePrivate && {
          adminEmail: s.adminEmail || '',
          smtpHost: s.smtpHost || 'smtp.gmail.com',
          smtpPort: s.smtpPort || 465,
          smtpUser: s.smtpUser || '',
          hasSmtpPass: Boolean(s.smtpPass || process.env.SMTP_PASS)
        })
      }
    });
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const current = await getSettings();
      const updated = {
        ...current,
        storeName: body.storeName ? String(body.storeName).trim() : current.storeName,
        defaultWhatsapp: body.defaultWhatsapp !== undefined ? sanitizePhone(body.defaultWhatsapp) : current.defaultWhatsapp,
        adminEmail: body.adminEmail !== undefined ? String(body.adminEmail).trim() : current.adminEmail,
        smtpHost: body.smtpHost ? String(body.smtpHost).trim() : (current.smtpHost || 'smtp.gmail.com'),
        smtpPort: body.smtpPort ? Number(body.smtpPort) : (current.smtpPort || 465),
        smtpUser: body.smtpUser !== undefined ? String(body.smtpUser).trim() : (current.smtpUser || current.adminEmail || ''),
        smtpPass: body.smtpPass ? String(body.smtpPass).trim() : current.smtpPass
      };
      await settings.updateOne({ _id: 'store' }, { $set: updated }, { upsert: true, ignoreUndefined: true });
      return sendJson(res, 200, {
        settings: {
          storeName: updated.storeName,
          defaultWhatsapp: updated.defaultWhatsapp,
          adminEmail: updated.adminEmail,
          smtpHost: updated.smtpHost,
          smtpPort: updated.smtpPort,
          smtpUser: updated.smtpUser,
          hasSmtpPass: Boolean(updated.smtpPass || process.env.SMTP_PASS)
        }
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Invalid settings payload' });
    }
  }

  if (req.method === 'GET' && pathname === '/api/orders') {
    const records = await orders.find({}, { projection: { _id: 0 } }).sort({ createdAt: -1, _id: -1 }).toArray();
    return sendJson(res, 200, { orders: records });
  }

  if (req.method === 'POST' && pathname === '/api/orders') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const productTitle = String(body.productTitle || '').trim();
      const quantity = Math.max(1, parseInt(body.quantity, 10) || 1);
      const unitPrice = Math.max(0, Number(body.unitPrice) || 0);
      const estimatedTotal = Math.round(quantity * unitPrice * 100) / 100;

      if (!productTitle) return sendJson(res, 400, { error: 'Product title is required.' });

      const customer = await getCustomer(db, req);

      const order = {
        id: `ORD-${randomUUID()}`,
        productId: String(body.productId || ''),
        productTitle,
        category: String(body.category || ''),
        quantity,
        unitPrice,
        estimatedTotal,
        buyerName: customer?.name || String(body.buyerName || 'Website Visitor').trim(),
        buyerPhone: customer?.phone || sanitizePhone(body.buyerPhone),
        ...(customer ? { customerId: customer._id } : {}),
        note: String(body.note || '').trim(),
        channel: String(body.channel || 'WhatsApp Redirect'),
        createdAt: new Date().toISOString()
      };

      const conflict = await client.withSession(session => session.withTransaction(async () => {
        const item = await products.findOne({ id: order.productId }, { session });
        if (typeof item?.stock === 'number') {
          if (quantity > item.stock) return { available: item.stock };
          await products.updateOne({ _id: item._id }, { $inc: { stock: -quantity } }, { session });
        }
        await orders.insertOne({ ...order }, { session });
        return null;
      }));
      if (conflict) return sendJson(res, 409, { error: 'Insufficient stock.', ...conflict });

      const emailResult = await sendNotificationEmail({
        settings: await getSettings(),
        logToOutbox,
        subject: `[NIMASU Order] ${order.productTitle} (Qty: ${order.quantity})`,
        text: [
          `New Order / WhatsApp Inquiry on NIMASU!`,
          `Order ID: ${order.id}`,
          `Product: ${order.productTitle} (${order.category})`,
          `Quantity: ${order.quantity}`,
          `Unit Price: Rs. ${order.unitPrice}`,
          `Estimated Total: Rs. ${order.estimatedTotal}`,
          `Buyer: ${order.buyerName}${order.buyerPhone ? ` (${order.buyerPhone})` : ''}`,
          order.note ? `Note / City: ${order.note}` : '',
          `Time: ${order.createdAt}`
        ].filter(Boolean).join('\n')
      });

      return sendJson(res, 201, { order, email: emailResult });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Invalid order payload' });
    }
  }

  if (req.method === 'GET' && pathname === '/api/inquiries') {
    const records = await inquiries.find({}, { projection: { _id: 0 } }).sort({ createdAt: -1, _id: -1 }).toArray();
    return sendJson(res, 200, { inquiries: records });
  }

  if (req.method === 'POST' && pathname === '/api/inquiries') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const name = String(body.name || '').trim();
      const contact = String(body.contact || '').trim();
      const message = String(body.message || '').trim();

      if (!name || !message) {
        return sendJson(res, 400, { error: 'Name and message are required.' });
      }

      const inquiry = {
        id: `INQ-${randomUUID()}`,
        name,
        contact,
        subject: String(body.subject || 'Customer Question').trim(),
        message,
        createdAt: new Date().toISOString()
      };

      await inquiries.insertOne({ ...inquiry });

      const emailResult = await sendNotificationEmail({
        settings: await getSettings(),
        logToOutbox,
        subject: `[NIMASU Question] ${inquiry.subject} from ${inquiry.name}`,
        text: [
          `New Customer Question on NIMASU!`,
          `Inquiry ID: ${inquiry.id}`,
          `From: ${inquiry.name}`,
          `Contact (WhatsApp/Email): ${inquiry.contact || 'Not provided'}`,
          `Subject: ${inquiry.subject}`,
          `Message:\n${inquiry.message}`,
          `Time: ${inquiry.createdAt}`
        ].join('\n')
      });

      return sendJson(res, 201, { inquiry, email: emailResult });
    } catch (err) {
      return sendJson(res, 400, { error: err.message || 'Invalid inquiry payload' });
    }
  }

  return sendJson(res, 404, { error: 'API route not found' });
}

function serveStatic(req, res, pathname) {
  const rel = ['/', '/cart', '/admin'].includes(pathname) ? 'index.html' : pathname.replace(/^\/+/, '');
  const isUpload = pathname.startsWith(UPLOADS_URL_PREFIX);
  const directory = isUpload ? UPLOADS_DIR : FRONTEND_DIR;
  const resolved = path.join(directory, isUpload ? pathname.slice(UPLOADS_URL_PREFIX.length) : rel);

  if (resolved !== directory && !resolved.startsWith(directory + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      const fallback = path.join(FRONTEND_DIR, 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(fallback).pipe(res);
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(resolved).pipe(res);
  });
}

function createServer({ db, client }) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(db, client, req, res, url.pathname).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: 'Unable to complete the request.' });
      });
    }
    return serveStatic(req, res, url.pathname);
  });
}

if (require.main === module) {
  connectDatabase().then(connection => {
    const server = createServer(connection);
    server.listen(PORT, () => console.log(`NIMASU server running at http://localhost:${PORT}`));
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => server.close(() => connection.client.close()));
    }
  }).catch(error => {
    console.error('Unable to connect to MongoDB:', error.code || error.name);
    process.exitCode = 1;
  });
}

module.exports = { createServer, uploadToCloudinary };

