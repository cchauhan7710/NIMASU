const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

async function runTests() {
  const catalogDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nimasu-catalog-'));
  process.env.NIMASU_PRODUCTS_FILE = path.join(catalogDir, 'products.json');
  process.env.NIMASU_ADMIN_ID = 'nimasu-test-admin';
  process.env.NIMASU_ADMIN_PASSWORD = randomUUID();
  const credentials = (id, password) => 'Basic ' + Buffer.from(id + ':' + password).toString('base64');
  const authorization = credentials(process.env.NIMASU_ADMIN_ID, process.env.NIMASU_ADMIN_PASSWORD);
  const { createServer } = require('../server');
  const dataDir = path.join(__dirname, '..', 'data');
  const ordersFile = path.join(dataDir, 'orders.json');
  const inquiriesFile = path.join(dataDir, 'inquiries.json');
  const outboxFile = path.join(dataDir, 'emails-outbox.json');

  const origOrders = fs.existsSync(ordersFile) ? fs.readFileSync(ordersFile, 'utf8') : '[]';
  const origInquiries = fs.existsSync(inquiriesFile) ? fs.readFileSync(inquiriesFile, 'utf8') : '[]';
  const origOutbox = fs.existsSync(outboxFile) ? fs.readFileSync(outboxFile, 'utf8') : null;

  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.strictEqual(health.ok, true);

    const readCatalog = async () => (await (await fetch(baseUrl + '/api/products')).json()).products;
    const writeCatalog = (route, method, body, authorized = true) => fetch(baseUrl + route, {
      method, headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: authorization } : {}) },
      body: JSON.stringify(body)
    });
    assert.deepStrictEqual(await readCatalog(), []);
    for (const [route, element] of [['/', 'catalogContainer'], ['/cart', 'cartPage'], ['/admin', 'adminPage']]) {
      const response = await fetch(baseUrl + route);
      assert.strictEqual(response.status, 200);
      assert.ok((await response.text()).includes('id="' + element + '"'));
    }
    const product = { title: 'Inventory test item', category: 'bottles & tumblers', stock: 7, price: 125, moq: 2 };
    assert.strictEqual((await writeCatalog('/api/products', 'POST', product, false)).status, 401);
    const signIn = (id, password) => fetch(baseUrl + '/api/admin', {
      headers: { Authorization: credentials(id, password) }
    });
    assert.strictEqual((await signIn('owner', process.env.NIMASU_ADMIN_PASSWORD)).status, 401);
    assert.strictEqual((await signIn(process.env.NIMASU_ADMIN_ID, 'wrong-password')).status, 401);
    assert.strictEqual((await writeCatalog('/api/admin', 'GET')).status, 200);
    const configuredId = process.env.NIMASU_ADMIN_ID;
    delete process.env.NIMASU_ADMIN_ID;
    assert.strictEqual((await signIn('owner', process.env.NIMASU_ADMIN_PASSWORD)).status, 401);
    assert.strictEqual((await signIn('NIMSU store', process.env.NIMASU_ADMIN_PASSWORD)).status, 200);
    process.env.NIMASU_ADMIN_ID = configuredId;
    const created = await writeCatalog('/api/products', 'POST', product);
    assert.strictEqual(created.status, 201);
    const { product: saved } = await created.json();
    assert.strictEqual(saved.category, 'Bottles & Tumblers');
    assert.deepStrictEqual(await readCatalog(), [saved]);

    const productRoute = '/api/products/' + saved.id;
    assert.strictEqual((await writeCatalog(productRoute, 'PATCH', { stock: 1.5 })).status, 400);
    assert.strictEqual((await writeCatalog(productRoute, 'PATCH', { stock: 3 })).status, 200);
    assert.strictEqual((await readCatalog())[0].stock, 3);
    assert.strictEqual(JSON.parse(fs.readFileSync(process.env.NIMASU_PRODUCTS_FILE, 'utf8'))[0].stock, 3);
    assert.strictEqual((await writeCatalog(productRoute, 'DELETE', undefined, false)).status, 401);
    assert.strictEqual((await writeCatalog(productRoute, 'DELETE')).status, 200);
    assert.deepStrictEqual(await readCatalog(), []);

    // Order endpoint + email notification outbox log
    const ordRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        productId: 'nim-101',
        productTitle: 'Pastel Organza Big Bow Hair Clip',
        category: 'Hair Accessories',
        quantity: 3,
        unitPrice: 149,
        buyerName: 'Riya',
        note: 'Pink color'
      })
    });
    assert.strictEqual(ordRes.status, 201);
    const ordData = await ordRes.json();
    assert.strictEqual(ordData.order.estimatedTotal, 447);
    assert.strictEqual(ordData.email.logged, true);

    // Inquiry endpoint + email notification outbox log
    const inqRes = await fetch(`${baseUrl}/api/inquiries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ananya',
        contact: 'ananya@example.com',
        subject: 'Bulk Order',
        message: 'Do you ship 50 pieces to Pune?'
      })
    });
    assert.strictEqual(inqRes.status, 201);
    const inqData = await inqRes.json();
    assert.strictEqual(inqData.inquiry.name, 'Ananya');
    assert.strictEqual(inqData.email.logged, true);

    // Verify HTML page serves
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.strictEqual(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Ask Us Anything'));

    console.log('All NIMASU catalog, inventory, order, inquiry & email tests passed!');
  } finally {
    fs.writeFileSync(ordersFile, origOrders, 'utf8');
    fs.writeFileSync(inquiriesFile, origInquiries, 'utf8');
    if (origOutbox !== null) fs.writeFileSync(outboxFile, origOutbox, 'utf8');
    else if (fs.existsSync(outboxFile)) fs.unlinkSync(outboxFile);
    await new Promise(resolve => server.close(resolve));
    if (fs.existsSync(process.env.NIMASU_PRODUCTS_FILE)) fs.unlinkSync(process.env.NIMASU_PRODUCTS_FILE);
    fs.rmdirSync(catalogDir);
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

