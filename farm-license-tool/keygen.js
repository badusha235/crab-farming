const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const keysDir = path.join(__dirname, 'keys');
if (!fs.existsSync(keysDir)) fs.mkdirSync(keysDir, { recursive: true });

const privPath = path.join(keysDir, 'private.pem');
const pubPath = path.join(keysDir, 'public.pem');
const pubJwkPath = path.join(keysDir, 'public.jwk.json');

if (fs.existsSync(privPath) && fs.existsSync(pubPath)) {
  console.log('Keys already exist in keys/. Delete them first if you want to rotate.');
  process.exit(0);
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1'
});

fs.writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'utf8');
fs.writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }), 'utf8');
fs.writeFileSync(pubJwkPath, JSON.stringify(publicKey.export({ format: 'jwk' }), null, 2), 'utf8');

console.log('Generated ECDSA P-256 keypair in farm-license-tool/keys/');
