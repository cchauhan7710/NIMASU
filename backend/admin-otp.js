const { createHash, createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const digest = value => createHash('sha256').update(value).digest('hex');
const equal = (a, b) => timingSafeEqual(Buffer.from(digest(a), 'hex'), Buffer.from(digest(b), 'hex'));

function encodeSecret(bytes) {
  const bits = [...bytes].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map(group => alphabet[parseInt(group.padEnd(5, '0'), 2)]).join('');
}

function decodeSecret(secret) {
  if (!/^[A-Z2-7]{32}$/.test(secret)) return null;
  const bits = [...secret].map(character => alphabet.indexOf(character).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
}

function codeForStep(key, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function consumeAdminCode(db, secret, submitted) {
  const key = decodeSecret(secret);
  const code = submitted.trim().toUpperCase();
  const currentStep = Math.floor(Date.now() / 30000);
  let id;
  let expiresAt;
  if (/^\d{6}$/.test(code)) {
    const step = [currentStep, currentStep - 1, currentStep + 1].find(step => equal(code, codeForStep(key, step)));
    if (step === undefined) return false;
    id = 'otp:' + digest(secret + ':' + step);
    expiresAt = new Date((step + 3) * 30000);
  } else {
    const hash = digest(code);
    const hashes = (process.env.NIMASU_ADMIN_RECOVERY_HASHES || '').split(',').map(value => value.trim());
    if (!/^[A-F0-9]{20}$/.test(code) || !hashes.some(value => equal(hash, value))) return false;
    id = 'recovery:' + hash;
  }
  try {
    await db.collection('adminUsedCodes').insertOne({ _id: id, ...(expiresAt && { expiresAt }) });
    return true;
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
}

function newAdminToken() {
  return randomBytes(32).toString('hex');
}

module.exports = { codeForStep, consumeAdminCode, decodeSecret, digest, encodeSecret, equal, newAdminToken };
