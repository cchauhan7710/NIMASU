const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const deriveKey = promisify(scrypt);
const sessionSeconds = 60 * 60 * 24 * 7;
const digest = value => createHash('sha256').update(value).digest('hex');

function sessionId(req) {
  const token = /(?:^|;\s*)nimasu_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  return token ? digest(token) : null;
}

function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `nimasu_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function publicAccount({ name, email, phone, role }) {
  return { name, email, phone, role };
}

async function getCustomer(db, req) {
  const id = sessionId(req);
  if (!id) return null;
  const session = await db.collection('sessions').findOne({ _id: id, expiresAt: { $gt: new Date() } });
  return session ? db.collection('users').findOne({ _id: session.userId }, { projection: { passwordHash: 0, salt: 0 } }) : null;
}

async function handleCustomerAuth(db, req, res, pathname, readBody, sendJson) {
  if (req.method === 'GET' && pathname === '/api/account') {
    const user = await getCustomer(db, req);
    return sendJson(res, 200, { user: user ? publicAccount(user) : null });
  }
  // Browser requests from another origin must never change the local session.
  if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
    return sendJson(res, 403, { error: 'Cross-origin account requests are forbidden.' });
  }
  if (req.method === 'DELETE' && pathname === '/api/account') {
    const id = sessionId(req);
    if (id) await db.collection('sessions').deleteOne({ _id: id });
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return sendJson(res, 200, { user: null });
  }
  if (req.method !== 'POST' || !['/api/account/login', '/api/account/register'].includes(pathname)) {
    return sendJson(res, 404, { error: 'Account route not found.' });
  }

  let body;
  try {
    body = JSON.parse(await readBody(req, 4096));
  } catch {
    return sendJson(res, 400, { error: 'Invalid account request.' });
  }
  const registering = pathname.endsWith('/register');
  const identifier = body?.identifier ?? body?.email ?? body?.phone;
  const normalized = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
  const email = normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) ? normalized : '';
  const phone = normalized.replace(/[\s()+-]/g, '');
  const validPhone = /^\d{10,15}$/.test(phone);
  const password = body?.password;
  if ((!email && (registering || !validPhone)) || typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return sendJson(res, 400, { error: 'Enter a valid email address and a password of 12 to 128 characters.' });
  }
  const windowMs = 15 * 60 * 1000;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const attempts = await db.collection('authAttempts').findOneAndUpdate(
    { _id: digest(`${windowStart}:${req.socket.remoteAddress}:${email || phone}`) },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart + windowMs) } },
    { upsert: true, returnDocument: 'after' }
  );
  if (attempts.count > 12) return sendJson(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
  const users = db.collection('users');
  let user;
  if (registering) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 120) {
      return sendJson(res, 400, { error: 'Enter your name.' });
    }
    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await deriveKey(password, salt, 64)).toString('hex');
    user = { name, email, salt, passwordHash };
    try {
      const result = await users.insertOne(user);
      user._id = result.insertedId;
    } catch (error) {
      if (error.code === 11000) return sendJson(res, 409, { error: 'Unable to create this account. Try signing in.' });
      throw error;
    }
  } else {
    user = await users.findOne(email ? { email } : { phone });
    const actual = await deriveKey(password, user?.salt || 'nimasu-unknown-customer', 64);
    const expected = user ? Buffer.from(user.passwordHash, 'hex') : Buffer.alloc(64);
    if (!timingSafeEqual(actual, expected) || !user) {
      return sendJson(res, 401, { error: 'Incorrect sign-in details.' });
    }
  }
  const token = randomBytes(32).toString('hex');
  const sessions = db.collection('sessions');
  await sessions.insertOne({ _id: digest(token), userId: user._id, expiresAt: new Date(Date.now() + sessionSeconds * 1000) });
  const previous = sessionId(req);
  if (previous) await sessions.deleteOne({ _id: previous });
  res.setHeader('Set-Cookie', sessionCookie(token, sessionSeconds));
  return sendJson(res, 200, { user: publicAccount(user) });
}

module.exports = { getCustomer, handleCustomerAuth };
