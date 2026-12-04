const assert = require('assert');
const { randomUUID, scryptSync } = require('node:crypto');
const { connectDatabase } = require('../database');
const { codeForStep, decodeSecret, digest } = require('../admin-otp');

async function runTests() {
  process.env.ADMIN_EMAIL = ' ';
  process.env.SMTP_PASS = ' ';
  process.env.NIMASU_ADMIN_TOTP_SECRET = '';
  process.env.NIMASU_ADMIN_ID = 'nimasu-test-admin';
  process.env.NIMASU_ADMIN_PASSWORD = randomUUID();
  const credentials = (id, password) => 'Basic ' + Buffer.from(id + ':' + password).toString('base64');
  const authorization = credentials(process.env.NIMASU_ADMIN_ID, process.env.NIMASU_ADMIN_PASSWORD);
  const { createServer } = require('../server');
  const { db, client } = await connectDatabase('nimasu_test_' + randomUUID().replaceAll('-', '').slice(0, 24));
  const users = db.collection('users');
  await users.createIndex({ phone: 1 }, { unique: true });
  const upgraded = await connectDatabase(db.databaseName);
  await upgraded.client.close();
  assert.ok(!(await users.indexes()).some(index => index.name === 'phone_1'));
  const server = createServer({ db, client });
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.strictEqual(health.ok, true);
    assert.strictEqual(typeof health.cloudinaryConfigured, 'boolean');
    assert.strictEqual(health.adminConfigured, true);

    const account = { name: 'Test Buyer', email: 'Buyer@example.test', password: randomUUID() };
    const authenticate = (route, body) => fetch(baseUrl + '/api/account/' + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const registration = await authenticate('register', account);
    assert.strictEqual(registration.status, 200);
    const initialCookie = registration.headers.get('set-cookie');
    assert.match(initialCookie, /HttpOnly/);
    assert.strictEqual((await authenticate('register', { ...account, email: account.email.toLowerCase() })).status, 409);
    assert.strictEqual((await authenticate('register', { ...account, email: 'second@example.test' })).status, 200);
    assert.strictEqual((await authenticate('register', { ...account, email: undefined, phone: '919000000001' })).status, 400);
    assert.strictEqual((await authenticate('login', { ...account, password: randomUUID() })).status, 401);
    const login = await authenticate('login', account);
    assert.strictEqual(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const customer = await (await fetch(baseUrl + '/api/account', { headers: { cookie } })).json();
    assert.deepStrictEqual(customer.user, { name: account.name, email: account.email.toLowerCase() });
    assert.strictEqual((await fetch(baseUrl + '/api/admin', { headers: { cookie } })).status, 401);
    await fetch(baseUrl + '/api/account', { method: 'DELETE', headers: { cookie } });
    assert.strictEqual((await (await fetch(baseUrl + '/api/account', { headers: { cookie } })).json()).user, null);
    const legacyPhone = '919000000001';
    const legacySalt = randomUUID();
    await db.collection('users').insertOne({
      name: 'Legacy Buyer', phone: legacyPhone, role: 'Retailer', salt: legacySalt,
      passwordHash: scryptSync(account.password, legacySalt, 64).toString('hex')
    });
    assert.strictEqual((await authenticate('login', { identifier: legacyPhone, password: account.password })).status, 200);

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
    assert.strictEqual((await db.collection('products').findOne({ id: saved.id })).stock, 3);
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

    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    assert.strictEqual(codeForStep(decodeSecret(secret), 1), '287082');
    process.env.NIMASU_ADMIN_TOTP_SECRET = secret;
    const backup = 'AABBCCDDEEFF00112233';
    process.env.NIMASU_ADMIN_RECOVERY_HASHES = digest(backup);
    const adminLogin = code => fetch(baseUrl + '/api/admin', {
      method: 'POST',
      headers: { authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code })
    });
    assert.strictEqual((await writeCatalog('/api/orders', 'GET')).status, 401);
    assert.strictEqual((await adminLogin('')).status, 428);
    assert.strictEqual((await adminLogin('invalid')).status, 401);
    const otp = codeForStep(decodeSecret(secret), Math.floor(Date.now() / 30000));
    const verified = await adminLogin(otp);
    assert.strictEqual(verified.status, 200);
    const token = (await verified.json()).token;
    assert.strictEqual((await adminLogin(otp)).status, 401);
    assert.strictEqual((await adminLogin(backup)).status, 200);
    assert.strictEqual((await adminLogin(backup)).status, 401);
    const adminSession = { authorization: 'Bearer ' + token };
    assert.strictEqual((await fetch(baseUrl + '/api/orders', { headers: adminSession })).status, 200);
    assert.strictEqual((await fetch(baseUrl + '/api/admin', { method: 'DELETE', headers: adminSession })).status, 200);
    assert.strictEqual((await fetch(baseUrl + '/api/orders', { headers: adminSession })).status, 401);

    console.log('NIMASU storefront, customer accounts, inventory, notifications and admin verification tests passed.');
  } finally {
    await new Promise(resolve => server.close(resolve));
    try {
      await db.dropDatabase();
    } finally {
      await client.close();
    }
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

