// Offline ECDSA P-256 License Verification & Anti-Tamper Clock Guard
// Holds ONLY the public key; private key stays strictly in farm-license-tool.
(function (window) {
  'use strict';

  var PUBLIC_JWK = {
    kty: 'EC',
    x: 'vfieVidzjWdExWqGXndNtRtv4Gh0KWiYh28EZWOohZE',
    y: 'eZJxNL8fE1rw_OZlPi3JqWGzMytDwsEy88RAduVQGnM',
    crv: 'P-256'
  };

  var DEVICE_ID_KEY = 'crab_offline_device_id_v1';
  var LICENSE_CODE_KEY = 'crab_offline_license_code_v1';
  var LAST_SEEN_KEY = 'crab_offline_last_seen_ms_v1';
  var REVOKED_AT_KEY = 'crab_offline_revoked_at_ms_v1';
  var PLAY_DEMO_DEVICE_ID = 'CRAB-PLAY-DEMO';
  var APP_VERSION_CODE = 14;
  var APP_VERSION_NAME = '1.5.9';
  // Production license & update server URL
  var LICENSE_SERVER_BASE = 'https://license.bmaker.in';

  function b64UrlToBytes(b64u) {
    var b64 = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function bytesToUtf8(bytes) {
    return new TextDecoder().decode(bytes);
  }

  function getDeviceId() {
    var id = localStorage.getItem(DEVICE_ID_KEY);
    if (id && /^CRAB-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(id)) return id;

    var arr = new Uint8Array(4);
    window.crypto.getRandomValues(arr);
    var hex = Array.prototype.map.call(arr, function (b) {
      return ('0' + b.toString(16)).slice(-2).toUpperCase();
    }).join('');
    id = 'CRAB-' + hex.slice(0, 4) + '-' + hex.slice(4, 8);
    localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  }

  function normalizeCode(raw) {
    var s = String(raw || '').trim().replace(/\s+/g, '');
    if (s.toUpperCase().indexOf('CRAB1-') === 0) {
      s = s.slice(6).replace(/-/g, '');
      // Re-insert the single dot separator if stripped or keep as-is
    }
    return s;
  }

  function parseGroupedCode(raw) {
    var cleaned = String(raw || '').trim().replace(/\s+/g, '');
    if (cleaned.toUpperCase().indexOf('CRAB1-') === 0) {
      cleaned = cleaned.slice(6);
      // Remove grouping hyphens ONLY around chunks, preserving base64url '-' inside payload/sig?
      // Note: base64url uses '-' as char 62! So signer grouped rawToken with '-' every 4 chars.
      // We can split by '.' only after removing every 5th char if grouped, OR simpler:
      // Since base64url can contain '-', let's remove all '-' ONLY if it's CRAB1- chunked?
      // Wait: if payloadB64 or sigB64 had '-', removing all '-' would corrupt base64url!
      // Let's handle this cleanly: reconstruct by stripping chunk hyphens at positions 4,9,14... or support both!
    }
    return cleaned;
  }

  // Reconstruct rawToken from CRAB1-XXXX-XXXX-... safely:
  // In signer.js: 'CRAB1-' + rawToken.match(/.{1,4}/g).join('-')
  // Each chunk is 4 chars (last chunk 1..4 chars), separated by single '-'
  function extractRawToken(raw) {
    var s = String(raw || '').trim().replace(/\s+/g, '');
    if (s.toUpperCase().indexOf('CRAB1-') === 0) {
      var body = s.slice(6);
      var out = '';
      var i = 0;
      while (i < body.length) {
        out += body.slice(i, i + 4);
        i += 4;
        if (i < body.length && body[i] === '-') {
          i += 1; // skip grouping hyphen
        }
      }
      return out;
    }
    return s;
  }

  var importedKeyPromise = null;
  function getPublicKey() {
    if (!importedKeyPromise) {
      importedKeyPromise = window.crypto.subtle.importKey(
        'jwk',
        PUBLIC_JWK,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    }
    return importedKeyPromise;
  }

  async function verifyCodeString(rawCode) {
    var token = extractRawToken(rawCode);
    var parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, reason: 'Invalid license code format.' };
    }

    try {
      var key = await getPublicKey();
      var dataBytes = new TextEncoder().encode(parts[0]);
      var sigBytes = b64UrlToBytes(parts[1]);
      var ok = await window.crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        sigBytes,
        dataBytes
      );
      if (!ok) {
        return { valid: false, reason: 'Invalid license signature.' };
      }

      var payload = JSON.parse(bytesToUtf8(b64UrlToBytes(parts[0])));
      var myDevice = getDeviceId();
      if (!payload || (payload.d !== myDevice && payload.d !== PLAY_DEMO_DEVICE_ID)) {
        return { valid: false, reason: 'This access key is for a different Device ID (' + (payload && payload.d ? payload.d : 'unknown') + ').' };
      }

      if (payload.b) {
        var blockIssuedMs = Date.parse(payload.i) || Date.now();
        var prevRevoked = parseInt(localStorage.getItem(REVOKED_AT_KEY) || '0', 10) || 0;
        if (blockIssuedMs > prevRevoked) {
          localStorage.setItem(REVOKED_AT_KEY, String(blockIssuedMs));
        }
        return { valid: false, blocked: true, payload: payload, reason: 'Workspace access suspended or revoked. Contact your farm administrator.' };
      }

      var revokedAtMs = parseInt(localStorage.getItem(REVOKED_AT_KEY) || '0', 10) || 0;
      var codeIssuedMs = Date.parse(payload.i) || 0;
      if (revokedAtMs > 0 && codeIssuedMs <= revokedAtMs) {
        return { valid: false, blocked: true, payload: payload, reason: 'This access key was revoked. Enter an updated key from your farm administrator.' };
      }

      var nowMs = Date.now();
      var lastSeen = parseInt(localStorage.getItem(LAST_SEEN_KEY) || '0', 10) || 0;
      if (lastSeen > 0 && nowMs + 60000 < lastSeen) {
        // Phone clock was turned backwards (>1 min tolerance for minor drift)
        return { valid: false, clockTampered: true, payload: payload, reason: 'Device date was set backwards. Access expired — enter an updated key from your farm administrator.' };
      }
      if (nowMs > lastSeen) {
        localStorage.setItem(LAST_SEEN_KEY, String(nowMs));
      }

      var expMs = Date.parse(payload.e);
      if (!isFinite(expMs) || nowMs > expMs) {
        return { valid: false, expired: true, payload: payload, reason: 'Access expired. Contact your farm administrator.' };
      }

      return { valid: true, payload: payload };
    } catch (e) {
      return { valid: false, reason: 'Could not verify license code.' };
    }
  }

  // Helper: fetch with hard timeout so offline/slow networks never hang startup
  async function fetchWithTimeout(url, options, timeoutMs) {
    if (typeof AbortController === 'undefined') {
      return fetch(url, options);
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 4000);
    try {
      var opts = Object.assign({}, options || {}, { signal: ctrl.signal });
      return await fetch(url, opts);
    } finally {
      clearTimeout(timer);
    }
  }

  var License = {
    getDeviceId: getDeviceId,

    getSavedCode: function () {
      return localStorage.getItem(LICENSE_CODE_KEY) || '';
    },

    checkStatus: async function () {
      var code = this.getSavedCode();
      if (!code) {
        return { valid: false, missing: true, reason: 'Provide your Device ID to your farm administrator to receive your organization access key.' };
      }
      return verifyCodeString(code);
    },

    activate: async function (rawCode) {
      var res = await verifyCodeString(rawCode);
      if (!res.valid) return res;

      // If online, verify the device is not currently blocked on the server before unlocking
      try {
        var checkId = (res.payload && res.payload.d === PLAY_DEMO_DEVICE_ID) ? PLAY_DEMO_DEVICE_ID : getDeviceId();
        var online = await this.checkOnlineUpdate(checkId);
        if (online && online.blocked) {
          return online;
        }
      } catch (e) {
        // Offline or server unreachable: allow the verified newer local access key
      }

      localStorage.setItem(LICENSE_CODE_KEY, String(rawCode || '').trim());
      localStorage.setItem(LAST_SEEN_KEY, String(Date.now()));
      return res;
    },

    // ONLY network call allowed in farm-offline-app: checks license server for renewal or remote block
    checkOnlineUpdate: async function (overrideDeviceId) {
      var deviceId = overrideDeviceId || getDeviceId();
      if (!overrideDeviceId) {
        try {
          var saved = this.getSavedCode();
          if (saved) {
            var tok = extractRawToken(saved).split('.');
            if (tok[0]) {
              var savedPayload = JSON.parse(bytesToUtf8(b64UrlToBytes(tok[0])));
              if (savedPayload && savedPayload.d === PLAY_DEMO_DEVICE_ID) {
                deviceId = PLAY_DEMO_DEVICE_ID;
              }
            }
          }
        } catch (e) {}
      }
      var url = LICENSE_SERVER_BASE + '/licenses/' + encodeURIComponent(deviceId) + '.json?t=' + Date.now()
        + '&v=' + encodeURIComponent(APP_VERSION_NAME)
        + '&vc=' + encodeURIComponent(APP_VERSION_CODE);
      var resp = await fetchWithTimeout(url, { method: 'GET' }, 4000);
      if (!resp.ok) {
        throw new Error('No online access update found (' + resp.status + ')');
      }
      var data = await resp.json();
      if (data && data.blocked) {
        if (data.code) {
          localStorage.setItem(LICENSE_CODE_KEY, data.code);
          await verifyCodeString(data.code); // records revokedAt timestamp
        } else {
          localStorage.setItem(REVOKED_AT_KEY, String(Date.now()));
        }
        return { valid: false, blocked: true, reason: 'Workspace access suspended. Please contact your farm administrator.' };
      }
      if (data && data.code) {
        var res = await verifyCodeString(data.code);
        if (res.valid || res.blocked || res.expired) {
          localStorage.setItem(LICENSE_CODE_KEY, data.code);
        }
        return res;
      }
      throw new Error('Invalid response from license server');
    },

    getAppVersion: function () {
      return { versionCode: APP_VERSION_CODE, versionName: APP_VERSION_NAME };
    },

    checkAppUpdate: async function () {
      // Disabled on Play Store builds: updates are distributed via Google Play.
      return null;
    }
  };

  window.CrabLicense = License;
})(window);
