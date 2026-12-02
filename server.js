const { randomUUID, timingSafeEqual, createHash } = require('node:crypto');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { sendNotificationEmail } = require('./mailer');

const PORT = process.env.PORT || 3000;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, 'data');
const UPLOADS_DIR = path.join(ROOT_DIR, 'assets', 'uploads');
const PRODUCTS_FILE = process.env.NIMASU_PRODUCTS_FILE || path.join(DATA_DIR, 'products.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const INQUIRIES_FILE = path.join(DATA_DIR, 'inquiries.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon'
};

function ensureDirs() {
  [DATA_DIR, UPLOADS_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  });
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function readProducts() {
  return fs.existsSync(PRODUCTS_FILE) ? JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8')) : [];
}

function writeProducts(products) {
  const temporary = PRODUCTS_FILE + '.tmp';
  writeJson(temporary, products);
  fs.renameSync(temporary, PRODUCTS_FILE);
}

function authorizeAdmin(req, res) {
  const username = process.env.NIMASU_ADMIN_ID?.trim() || 'NIMSU store';
  const password = process.env.NIMASU_ADMIN_PASSWORD;
  if (!password) {
    sendJson(res, 503, { error: 'Set NIMASU_ADMIN_PASSWORD on the server to enable owner access.' });
    return false;
  }
  if (username.includes(':')) {
    sendJson(res, 503, { error: 'NIMASU_ADMIN_ID cannot contain a colon.' });
    return false;
  }
  const digest = value => createHash('sha256').update(value).digest();
  const expected = 'Basic ' + Buffer.from(username + ':' + password, 'utf8').toString('base64');
  if (!timingSafeEqual(digest(req.headers.authorization || ''), digest(expected))) {
    sendJson(res, 401, { error: 'Incorrect admin ID or password.' });
    return false;
  }
  return true;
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

function saveBase64Image(dataUrl, title) {
  const match = /^data:(image\/(png|jpeg|jpg|webp|gif));base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  const rawExt = match[2].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const slug = String(title || 'product').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 32) || 'product';
  const fileName = `${slug}-${Date.now()}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), Buffer.from(match[3], 'base64'));
  return `assets/uploads/${fileName}`;
}

function sanitizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}

async function handleApi(req, res, pathname) {
  const productWrite = (req.method === 'POST' && pathname === '/api/products')
    || (['PATCH', 'DELETE'].includes(req.method) && pathname.startsWith('/api/products/'));
  const ownerRoute = pathname === '/api/admin' || productWrite
    || (req.method === 'PUT' && pathname === '/api/settings')
    || (req.method === 'GET' && ['/api/orders', '/api/inquiries'].includes(pathname));
  if (ownerRoute && !authorizeAdmin(req, res)) return;
  if (req.method === 'GET' && pathname === '/api/admin') return sendJson(res, 200, { ok: true });

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, timestamp: new Date().toISOString() });
  }

  if (req.method === 'GET' && pathname === '/api/products') {
    return sendJson(res, 200, { products: readProducts() });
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
        const saved = saveBase64Image(body.imageData, title);
        if (!saved) return sendJson(res, 400, { error: 'Unsupported image format.' });
        image = saved;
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

      const products = readProducts();
      products.unshift(product);
      writeProducts(products);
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
    const products = readProducts();
    const product = products.find(item => item.id === id);
    if (!product) return sendJson(res, 404, { error: 'Product not found.' });
    product.stock = stock;
    writeProducts(products);
    return sendJson(res, 200, { product });
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/products/')) {
    const id = decodeURIComponent(pathname.replace('/api/products/', ''));
    const products = readProducts();
    const next = products.filter((p) => p.id !== id);
    if (next.length === products.length) return sendJson(res, 404, { error: 'Product not found.' });
    writeProducts(next);
    return sendJson(res, 200, { deletedId: id });
  }

  if (req.method === 'GET' && pathname === '/api/settings') {
    const s = readJson(SETTINGS_FILE, {});
    return sendJson(res, 200, {
      settings: {
        storeName: s.storeName || 'nimasu',
        defaultWhatsapp: s.defaultWhatsapp || '919876543210',
        adminEmail: s.adminEmail || '',
        smtpHost: s.smtpHost || 'smtp.gmail.com',
        smtpPort: s.smtpPort || 465,
        smtpUser: s.smtpUser || '',
        hasSmtpPass: Boolean(s.smtpPass || process.env.SMTP_PASS)
      }
    });
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const current = readJson(SETTINGS_FILE, {});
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
      writeJson(SETTINGS_FILE, updated);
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
    return sendJson(res, 200, { orders: readJson(ORDERS_FILE, []) });
  }

  if (req.method === 'POST' && pathname === '/api/orders') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const productTitle = String(body.productTitle || '').trim();
      const quantity = Math.max(1, parseInt(body.quantity, 10) || 1);
      const unitPrice = Math.max(0, Number(body.unitPrice) || 0);
      const estimatedTotal = Math.round(quantity * unitPrice * 100) / 100;

      if (!productTitle) return sendJson(res, 400, { error: 'Product title is required.' });

      // Inventory check: stock tracked product ke liye order quantity stock se zyada nahi ho sakti
      const products = readProducts();
      const productIndex = products.findIndex((p) => p.id === String(body.productId || ''));
      if (productIndex !== -1 && typeof products[productIndex].stock === 'number') {
        const available = products[productIndex].stock;
        if (available <= 0) return sendJson(res, 409, { error: 'Yeh product abhi out of stock hai.' });
        if (quantity > available) {
          return sendJson(res, 409, { error: `Sirf ${available} piece available hain.`, available });
        }
        products[productIndex].stock = available - quantity;
        writeProducts(products);
      }

      const order = {
        id: `ORD-${Date.now()}`,
        productId: String(body.productId || ''),
        productTitle,
        category: String(body.category || ''),
        quantity,
        unitPrice,
        estimatedTotal,
        buyerName: String(body.buyerName || 'Website Visitor').trim(),
        buyerPhone: sanitizePhone(body.buyerPhone),
        note: String(body.note || '').trim(),
        channel: String(body.channel || 'WhatsApp Redirect'),
        createdAt: new Date().toISOString()
      };

      const orders = readJson(ORDERS_FILE, []);
      orders.unshift(order);
      writeJson(ORDERS_FILE, orders);

      const settings = readJson(SETTINGS_FILE, {});
      const emailResult = await sendNotificationEmail({
        settings,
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
    return sendJson(res, 200, { inquiries: readJson(INQUIRIES_FILE, []) });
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
        id: `INQ-${Date.now()}`,
        name,
        contact,
        subject: String(body.subject || 'Customer Question').trim(),
        message,
        createdAt: new Date().toISOString()
      };

      const inquiries = readJson(INQUIRIES_FILE, []);
      inquiries.unshift(inquiry);
      writeJson(INQUIRIES_FILE, inquiries);

      const settings = readJson(SETTINGS_FILE, {});
      const emailResult = await sendNotificationEmail({
        settings,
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
  const resolved = path.normalize(path.join(ROOT_DIR, rel));

  if (!resolved.startsWith(ROOT_DIR) || resolved.startsWith(DATA_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      const fallback = path.join(ROOT_DIR, 'index.html');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(fallback).pipe(res);
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(resolved).pipe(res);
  });
}

function createServer() {
  ensureDirs();
  return http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url.pathname).catch(() => {
        if (!res.headersSent) sendJson(res, 500, { error: 'Unable to complete the request.' });
      });
    }
    return serveStatic(req, res, url.pathname);
  });
}

if (require.main === module) {
  const server = createServer();
  server.listen(PORT, () => {
    console.log(`NIMASU server running at http://localhost:${PORT}`);
  });
}

module.exports = { createServer };

