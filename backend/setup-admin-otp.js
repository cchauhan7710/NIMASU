const { randomBytes } = require('node:crypto');
const { digest, encodeSecret } = require('./admin-otp');

const secret = encodeSecret(randomBytes(20));
const recoveryCodes = Array.from({ length: 8 }, () => randomBytes(10).toString('hex').toUpperCase());
console.log('Authenticator account: NIMASU Store Admin (time based)');
console.log('NIMASU_ADMIN_TOTP_SECRET=' + secret);
console.log('NIMASU_ADMIN_RECOVERY_HASHES=' + recoveryCodes.map(digest).join(','));
console.log('\nSingle-use backup codes. Keep these private and store them somewhere safe.');
console.log(recoveryCodes.join('\n'));
