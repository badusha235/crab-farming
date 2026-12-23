const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const privPath = path.join(__dirname, 'keys', 'private.pem');

function b64UrlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function addMonths(date, months) {
  const d = new Date(date.getTime());
  d.setMonth(d.getMonth() + months);
  return d;
}

function createLicense({ client, deviceId, months, expiresAt, blocked = false }) {
  if (!fs.existsSync(privPath)) {
    throw new Error('Missing keys/private.pem. Run "npm run keygen" first.');
  }
  const cleanClient = String(client || '').trim();
  const cleanDevice = String(deviceId || '').trim().toUpperCase();

  if (!cleanClient) throw new Error('Client name is required');
  if (!cleanDevice) throw new Error('Device ID is required');

  const now = new Date();
  let expires;

  if (blocked) {
    expires = new Date(0);
  } else if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '') {
    const parsed = new Date(expiresAt);
    if (isNaN(parsed.getTime())) {
      throw new Error('Invalid expiry date and time');
    }
    if (parsed.getTime() <= now.getTime()) {
      throw new Error('Expiry date and time must be in the future');
    }
    expires = parsed;
  } else {
    const m = parseInt(months, 10);
    if (isNaN(m) || m < 1 || m > 120) {
      throw new Error('Provide a valid expiry date/time or months paid (1–120)');
    }
    expires = addMonths(now, m);
  }

  const payload = {
    v: 1,
    c: cleanClient,
    d: cleanDevice,
    i: now.toISOString(),
    e: expires.toISOString(),
    b: !!blocked
  };

  const payloadB64 = b64UrlEncode(JSON.stringify(payload));
  const privatePem = fs.readFileSync(privPath, 'utf8');

  // IEEE P1363 raw (r || s) signature for WebCrypto SubtleCrypto compatibility
  const sig = crypto.sign('sha256', Buffer.from(payloadB64, 'utf8'), {
    key: privatePem,
    dsaEncoding: 'ieee-p1363'
  });

  const sigB64 = b64UrlEncode(sig);
  const rawToken = `${payloadB64}.${sigB64}`;
  // Group into readable 4-char chunks prefixed with CRAB1-
  const grouped = 'CRAB1-' + rawToken.match(/.{1,4}/g).join('-');

  return {
    payload,
    code: grouped,
    rawToken
  };
}

module.exports = { createLicense };
