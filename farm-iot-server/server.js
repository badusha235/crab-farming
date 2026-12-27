const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT, 10) || 4560;
const HOST = process.env.HOST || '0.0.0.0';
const LICENSE_BASE = String(process.env.LICENSE_BASE || 'https://license.bmaker.in').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const LICENSE_ADMIN_USER = process.env.LICENSE_ADMIN_USER || ADMIN_USER;
const LICENSE_ADMIN_PASS = process.env.LICENSE_ADMIN_PASS || ADMIN_PASS;
const LOCAL_CLIENTS_FILE = path.join(__dirname, '..', 'farm-license-tool', 'clients.json');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'iot.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const MAX_HISTORY_PER_DEVICE = 1000;
const HISTORY_MIN_GAP_MS = 10 * 1000;
const OFFLINE_AFTER_MS = 65 * 1000;
const LICENSE_CACHE_MS = 60 * 1000;
const licenseCacheMap = new Map();

function randomToken(bytes) {
  return crypto.randomBytes(bytes || 16).toString('hex');
}

function randomPin() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

const MODULE_DEFS = {
  temp: 'Water Temp',
  flow: 'Water Flow',
  ph: 'Water pH',
  do: 'Dissolved O2',
  salinity: 'Salinity',
  nh3: 'Ammonia',
  relays: 'Pump Controls'
};

function normalizeModules(rawMods) {
  if (!Array.isArray(rawMods)) return [];
  const out = [];
  rawMods.forEach(m => {
    const k = String(m || '').trim().toLowerCase();
    if (MODULE_DEFS[k] && out.indexOf(k) < 0) out.push(k);
  });
  return out;
}

function formatRoleLabel(modules) {
  const list = normalizeModules(modules);
  if (!list.length) return 'General Controller';
  if (list.length >= 4) return 'All-in-One (' + list.length + ' modules)';
  return list.map(k => MODULE_DEFS[k]).join(' + ');
}

function createDefaultDb() {
  const starterSecret = 'crab_iot_' + randomToken(12);
  return {
    seq: { command: 1, deviceNum: 1002 },
    devices: {
      'IOT-1001': {
        iotId: 'IOT-1001',
        name: 'Tank 1',
        clientName: '',
        assignedDeviceId: '',
        modules: ['temp'],
        pairPin: '482910',
        deviceSecret: starterSecret,
        pairedClients: [],
        pairedClientNames: {},
        createdAt: new Date().toISOString(),
        lastSeenAt: null,
        telemetry: null,
        actuators: {
          flow: { on: true, level: 'Medium' },
          clean: { running: false, pct: 0 },
          air: { on: true, mode: 'Standard' },
          level: { level: 'Medium' }
        },
        history: [],
        commands: []
      }
    }
  };
}

let db = loadDb();

function loadDb() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.devices) {
        if (!parsed.seq) parsed.seq = { command: 1, deviceNum: 1002 };
        return parsed;
      }
    }
  } catch (e) {
    console.error('Failed loading iot.json, recreating:', e.message);
  }
  const fresh = createDefaultDb();
  writeDbSync(fresh);
  console.log('Seeded starter IoT controller IOT-1001 | PIN: 482910 | Secret:', fresh.devices['IOT-1001'].deviceSecret);
  return fresh;
}

function writeDbSync(dataObj) {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(dataObj || db, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      writeDbSync(db);
    } catch (e) {
      console.error('Failed saving iot.json:', e.message);
    }
  }, 300);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Device-Id, X-IOT-ID, X-IOT-KEY');
}

function sendJson(res, status, obj) {
  setCors(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req, maxBytes) {
  const limit = maxBytes || 32768;
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function safeEq(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const SESSION_COOKIE = 'farm_iot_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map();

function parseCookies(req) {
  const out = {};
  const raw = (req && req.headers && req.headers.cookie) || '';
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
    }
  });
  return out;
}

function getValidSessionToken(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const exp = sessions.get(token);
  if (!exp || Date.now() > exp) {
    sessions.delete(token);
    return null;
  }
  return token;
}

function createSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

function isAdminAuth(req) {
  if (getValidSessionToken(req)) return true;
  const auth = String((req && req.headers && req.headers.authorization) || '');
  if (!auth.startsWith('Basic ')) return false;
  try {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const idx = decoded.indexOf(':');
    if (idx < 0) return false;
    return safeEq(decoded.slice(0, idx), ADMIN_USER) && safeEq(decoded.slice(idx + 1), ADMIN_PASS);
  } catch (e) {
    return false;
  }
}

function requestBasicAuth(res) {
  res.writeHead(401, {
    'WWW-Authenticate': 'Basic realm="Farm IoT Admin"',
    'Content-Type': 'text/plain'
  });
  res.end('Authentication required');
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1f3a"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#bg)"/>
  <path d="M20 20 A17 17 0 0 1 44 20" fill="none" stroke="#38bdf8" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M25 25 A10 10 0 0 1 39 25" fill="none" stroke="#7dd3fc" stroke-width="3.2" stroke-linecap="round"/>
  <circle cx="32" cy="29" r="2.6" fill="#38bdf8"/>
  <path d="M20 40 C14 38 12 33 14 29 C16 26 20 28 19 32 C21 31 23 34 21 37" fill="none" stroke="#fb923c" stroke-width="3" stroke-linecap="round"/>
  <path d="M44 40 C50 38 52 33 50 29 C48 26 44 28 45 32 C43 31 41 34 43 37" fill="none" stroke="#fb923c" stroke-width="3" stroke-linecap="round"/>
  <path d="M19 44 L12 47 M20 49 L14 53" fill="none" stroke="#ea580c" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M45 44 L52 47 M44 49 L50 53" fill="none" stroke="#ea580c" stroke-width="2.8" stroke-linecap="round"/>
  <ellipse cx="32" cy="46" rx="13" ry="9" fill="#ff5722"/>
  <ellipse cx="32" cy="43.5" rx="9" ry="5" fill="#ff8a50" opacity="0.5"/>
  <circle cx="27.5" cy="38" r="2.3" fill="#0b1f3a"/>
  <circle cx="36.5" cy="38" r="2.3" fill="#0b1f3a"/>
  <circle cx="27" cy="37.5" r="0.8" fill="#ffffff"/>
  <circle cx="36" cy="37.5" r="0.8" fill="#ffffff"/>
</svg>`;

const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign In · Crab Farm IoT Hub</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" href="/favicon.svg">
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 20px; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: linear-gradient(135deg, #0f172a 0%, #0b3a75 55%, #0284c7 100%);
      color: #0f172a;
    }
    .card {
      width: 100%; max-width: 390px; background: #fff; border-radius: 18px; padding: 32px 28px;
      box-shadow: 0 24px 64px rgba(2,6,23,.4);
    }
    .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; }
    .brand-icon {
      width: 44px; height: 44px; border-radius: 12px;
      background: linear-gradient(135deg, #0284c7, #0b3a75);
      display: flex; align-items: center; justify-content: center; font-size: 22px;
    }
    .brand h1 { margin: 0; font-size: 18px; letter-spacing: -.01em; }
    .brand p { margin: 2px 0 0; font-size: 12.5px; color: #64748b; }
    label { display: block; font-size: 12px; font-weight: 700; margin: 14px 0 5px; color: #334155; }
    input {
      width: 100%; padding: 11px 12px; border: 1px solid #cbd5e1; border-radius: 10px;
      font-size: 14px; outline: none; transition: border-color .15s, box-shadow .15s;
    }
    input:focus { border-color: #0284c7; box-shadow: 0 0 0 3px rgba(2,132,199,.15); }
    button {
      width: 100%; margin-top: 20px; background: #0284c7; color: #fff; border: 0;
      padding: 12px; border-radius: 10px; font-size: 14px; font-weight: 700; cursor: pointer;
    }
    button:hover { background: #0369a1; }
    .err {
      margin-top: 14px; padding: 9px 12px; border-radius: 9px;
      background: #fee2e2; color: #991b1b; font-size: 12.5px; font-weight: 600;
    }
  </style>
</head>
<body>
  <form class="card" onsubmit="doLogin(event)">
    <div class="brand">
      <div class="brand-icon"><img src="/favicon.svg" alt="IoT" style="width:44px;height:44px;border-radius:12px;display:block"></div>
      <div>
        <h1>Crab Farm IoT Hub</h1>
        <p>Sign in to manage client ESP32 controllers</p>
      </div>
    </div>
    <label for="u">Username</label>
    <input id="u" type="text" placeholder="farmer" autocomplete="username" required autofocus>
    <label for="p">Password</label>
    <input id="p" type="password" placeholder="Enter password" autocomplete="current-password" required>
    <button type="submit" id="btn">Sign In</button>
    <div class="err" id="err" hidden></div>
  </form>
  <script>
    async function doLogin(e) {
      e.preventDefault();
      var btn = document.getElementById('btn');
      var err = document.getElementById('err');
      err.hidden = true;
      btn.disabled = true;
      btn.textContent = 'Signing in...';
      try {
        var res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: document.getElementById('u').value.trim(),
            password: document.getElementById('p').value
          })
        });
        if (res.ok) {
          location.href = '/';
          return;
        }
        var data = await res.json().catch(function() { return {}; });
        err.textContent = data.error || 'Invalid username or password';
        err.hidden = false;
      } catch (ex) {
        err.textContent = 'Network error. Please try again.';
        err.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sign In';
      }
    }
  </script>
</body>
</html>`;

function fetchJson(targetUrl, timeoutMs, extraHeaders) {
  return new Promise((resolve, reject) => {
    const mod = targetUrl.startsWith('https:') ? https : http;
    const req = mod.get(targetUrl, { timeout: timeoutMs || 4000, headers: extraHeaders || {} }, resp => {
      let body = '';
      resp.on('data', c => body += c);
      resp.on('end', () => {
        if (resp.statusCode < 200 || resp.statusCode >= 300) {
          return reject(new Error('HTTP ' + resp.statusCode));
        }
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error('Bad JSON'));
        }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.on('error', reject);
  });
}

function normalizeLicenseClient(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const deviceId = String(raw.deviceId || '').trim().toUpperCase();
  if (!deviceId) return null;
  const client = String(raw.client || deviceId).trim();
  const expiresAt = raw.expiresAt || null;
  const blocked = !!raw.blocked;
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const expired = !blocked && !isNaN(expMs) && expMs < Date.now();
  return {
    client,
    deviceId,
    expiresAt,
    blocked,
    expired,
    status: blocked ? 'Blocked' : (expired ? 'Expired' : 'Active'),
    appVersion: raw.appVersion || null,
    appVersionCode: raw.appVersionCode || null,
    lastSeenAt: raw.lastSeenAt || null
  };
}

async function fetchLicenseClients(req) {
  const authCandidates = [];
  if (db.licenseAuth && db.licenseAuth.username && db.licenseAuth.password) {
    authCandidates.push('Basic ' + Buffer.from(db.licenseAuth.username + ':' + db.licenseAuth.password).toString('base64'));
  }
  if (LICENSE_ADMIN_USER && LICENSE_ADMIN_PASS) {
    const envAuth = 'Basic ' + Buffer.from(LICENSE_ADMIN_USER + ':' + LICENSE_ADMIN_PASS).toString('base64');
    if (authCandidates.indexOf(envAuth) < 0) authCandidates.push(envAuth);
  }
  const incomingAuth = req && req.headers && req.headers.authorization;
  if (incomingAuth && authCandidates.indexOf(incomingAuth) < 0) {
    authCandidates.push(incomingAuth);
  }

  let lastErr = '';
  for (let i = 0; i < authCandidates.length; i++) {
    try {
      const list = await fetchJson(LICENSE_BASE + '/api/clients', 4500, { Authorization: authCandidates[i] });
      if (Array.isArray(list)) {
        return {
          clients: list.map(normalizeLicenseClient).filter(Boolean),
          source: 'remote',
          warning: null
        };
      }
    } catch (e) {
      lastErr = e && e.message ? e.message : 'Fetch failed';
    }
  }

  try {
    if (fs.existsSync(LOCAL_CLIENTS_FILE)) {
      const localList = JSON.parse(fs.readFileSync(LOCAL_CLIENTS_FILE, 'utf8'));
      if (Array.isArray(localList)) {
        return {
          clients: localList.map(normalizeLicenseClient).filter(Boolean),
          source: 'local-file',
          warning: 'Remote ' + LICENSE_BASE + ' unavailable (' + (lastErr || 'error') + '); using local clients.json'
        };
      }
    }
  } catch (e) {}

  return {
    clients: [],
    source: 'error',
    warning: 'Could not load clients from ' + LICENSE_BASE + ' (' + (lastErr || 'Auth/Network error') + '). Set LICENSE_ADMIN_USER / LICENSE_ADMIN_PASS if different.'
  };
}

function groupControllersByLicenseClients(licenseClients, devices) {
  const byDevId = new Map();
  const byName = new Map();
  const clientGroups = licenseClients.map(c => {
    const entry = Object.assign({}, c, { controllers: [], controllerCount: 0, onlineCount: 0 });
    byDevId.set(c.deviceId, entry);
    const nameKey = c.client.toLowerCase();
    if (!byName.has(nameKey)) byName.set(nameKey, entry);
    return entry;
  });

  const unassigned = [];
  devices.forEach(dev => {
    let target = null;
    const assignedId = String(dev.assignedDeviceId || '').trim().toUpperCase();
    if (assignedId && byDevId.has(assignedId)) {
      target = byDevId.get(assignedId);
    }
    if (!target && Array.isArray(dev.pairedClients)) {
      for (let i = 0; i < dev.pairedClients.length; i++) {
        const pid = String(dev.pairedClients[i] || '').trim().toUpperCase();
        if (pid && byDevId.has(pid)) {
          target = byDevId.get(pid);
          break;
        }
      }
    }
    if (!target && dev.clientName) {
      const nk = String(dev.clientName).trim().toLowerCase();
      if (nk && byName.has(nk)) target = byName.get(nk);
    }

    if (target) {
      target.controllers.push(dev);
      target.controllerCount = target.controllers.length;
      if (dev.online) target.onlineCount++;
    } else {
      unassigned.push(dev);
    }
  });

  return { clients: clientGroups, unassigned };
}

function decodeLicensePayload(code) {
  let raw = String(code || '').trim().replace(/\s+/g, '');
  if (raw.toUpperCase().startsWith('CRAB1-')) {
    raw = raw.slice(6).replace(/-/g, '');
  }
  const dot = raw.indexOf('.');
  if (dot < 0) return null;
  try {
    let b64 = raw.slice(0, dot).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

async function verifyAppDeviceLicense(deviceId) {
  const id = String(deviceId || '').trim().toUpperCase();
  if (!/^CRAB-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(id)) {
    return { ok: false, reason: 'Invalid app Device ID format' };
  }
  const cached = licenseCacheMap.get(id);
  if (cached && (Date.now() - cached.checkedAt) < LICENSE_CACHE_MS) {
    return cached;
  }
  try {
    const data = await fetchJson(LICENSE_BASE + '/licenses/' + encodeURIComponent(id) + '.json?t=' + Date.now(), 4000);
    if (!data || data.blocked) {
      const res = { ok: false, checkedAt: Date.now(), reason: 'License is blocked' };
      licenseCacheMap.set(id, res);
      return res;
    }
    const payload = decodeLicensePayload(data.code);
    if (!payload || payload.b || (payload.e && Date.parse(payload.e) < Date.now())) {
      const res = { ok: false, checkedAt: Date.now(), reason: 'License expired' };
      licenseCacheMap.set(id, res);
      return res;
    }
    const res = { ok: true, checkedAt: Date.now(), clientName: String(payload.c || '').trim(), reason: '' };
    licenseCacheMap.set(id, res);
    return res;
  } catch (e) {
    if (e && /HTTP 404/.test(e.message)) {
      return { ok: false, reason: 'Device ID not registered on license server' };
    }
    if (cached && cached.ok) return cached;
    return { ok: false, reason: 'Could not verify license status (' + e.message + ')' };
  }
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function authHardwareDevice(req, body) {
  const iotId = String(req.headers['x-iot-id'] || (body && body.iotId) || '').trim().toUpperCase();
  const key = String(req.headers['x-iot-key'] || (body && body.deviceKey) || '').trim();
  const dev = db.devices[iotId];
  if (!dev || !key || !safeEq(key, dev.deviceSecret)) return null;
  return dev;
}

function isOnline(dev) {
  if (!dev || !dev.lastSeenAt) return false;
  const ms = Date.parse(dev.lastSeenAt);
  return !isNaN(ms) && (Date.now() - ms) <= OFFLINE_AFTER_MS;
}

function buildAppState(dev) {
  const mods = normalizeModules(dev.modules);
  return {
    ok: true,
    iotId: dev.iotId,
    name: dev.name,
    clientName: dev.clientName || '',
    modules: mods,
    roleLabel: formatRoleLabel(mods),
    online: isOnline(dev),
    lastSeenAt: dev.lastSeenAt,
    telemetry: dev.telemetry,
    actuators: dev.actuators || {},
    history: (dev.history || []).slice(-200),
    pendingCommands: (dev.commands || []).filter(c => c.status === 'pending')
  };
}

function sanitizeAdminDevice(dev) {
  const mods = normalizeModules(dev.modules);
  return {
    iotId: dev.iotId,
    name: dev.name,
    clientName: dev.clientName || '',
    assignedDeviceId: dev.assignedDeviceId || '',
    modules: mods,
    roleLabel: formatRoleLabel(mods),
    pairPin: dev.pairPin,
    deviceSecret: dev.deviceSecret,
    pairedClients: dev.pairedClients || [],
    pairedClientNames: dev.pairedClientNames || {},
    online: isOnline(dev),
    lastSeenAt: dev.lastSeenAt,
    telemetry: dev.telemetry,
    historyCount: (dev.history || []).length,
    createdAt: dev.createdAt
  };
}

const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crab Farm IoT Hub Admin</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="alternate icon" href="/favicon.svg">
<style>
  * { box-sizing:border-box; }
  body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; background:#f1f5f9; color:#0f172a; padding:20px; }
  .wrap { max-width:1140px; margin:0 auto; }
  .head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:12px; background:#0b1f3a; color:#fff; padding:18px 22px; border-radius:16px; margin-bottom:16px; }
  .head h1 { margin:0; font-size:20px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .head p { margin:4px 0 0; font-size:13px; color:#94a3b8; }
  .sync-pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; font-size:11px; font-weight:700; background:rgba(16,185,129,.18); color:#6ee7b7; border:1px solid rgba(110,231,183,.3); }
  .sync-pill.warn { background:rgba(245,158,11,.2); color:#fcd34d; border-color:rgba(252,211,77,.35); }
  .kpis { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin-bottom:16px; }
  .kpi { background:#fff; border:1px solid #e2e8f0; border-radius:13px; padding:14px 16px; }
  .kpi span { display:block; font-size:11px; font-weight:700; text-transform:uppercase; color:#64748b; }
  .kpi strong { display:block; font-size:24px; font-weight:800; margin-top:4px; }
  .card { background:#fff; border:1px solid #e2e8f0; border-radius:14px; padding:16px 18px; margin-bottom:14px; box-shadow:0 4px 14px rgba(15,23,42,.04); }
  .warn-banner { background:#fffbeb; border:1px solid #fde68a; color:#92400e; border-radius:12px; padding:10px 14px; font-size:12.5px; margin-bottom:14px; font-weight:600; }
  .form-grid { display:grid; grid-template-columns:2fr 1fr; gap:10px; align-items:end; }
  label.lbl { display:block; font-size:11px; font-weight:700; color:#64748b; margin-bottom:4px; text-transform:uppercase; }
  input[type=text], input[type=password], select { width:100%; padding:9px 11px; border:1px solid #cbd5e1; border-radius:9px; font-size:13.5px; background:#fff; }
  .mod-checks { display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; align-items:center; }
  .mod-chk { display:inline-flex; align-items:center; gap:5px; padding:5px 10px; border:1px solid #cbd5e1; border-radius:999px; font-size:12px; font-weight:600; cursor:pointer; background:#f8fafc; }
  .mod-chk input { margin:0; }
  button { padding:8px 14px; border:0; border-radius:9px; background:#0284c7; color:#fff; font-weight:700; font-size:12.5px; cursor:pointer; }
  button:hover { filter:brightness(.96); }
  button.sec { background:#e2e8f0; color:#0f172a; }
  button.ghost-w { background:rgba(255,255,255,.14); color:#fff; border:1px solid rgba(255,255,255,.22); }
  button.del { background:#fee2e2; color:#b91c1c; }
  button.sm { padding:5px 10px; font-size:11.5px; }
  .toolbar { display:flex; gap:10px; flex-wrap:wrap; align-items:center; justify-content:space-between; margin-bottom:14px; }
  .client-grid { display:flex; flex-direction:column; gap:10px; margin-bottom:18px; }
  .client-row { background:#fff; border:1px solid #cbd5e1; border-radius:14px; padding:14px 18px; display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap; cursor:pointer; transition:border-color .15s, box-shadow .15s, transform .12s; box-shadow:0 3px 10px rgba(15,23,42,.03); }
  .client-row:hover { border-color:#0284c7; box-shadow:0 8px 22px rgba(2,132,199,.10); transform:translateY(-1px); }
  .c-main { display:flex; flex-direction:column; gap:5px; min-width:240px; }
  .c-name { font-size:16px; font-weight:800; color:#0b1f3a; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .c-sub { font-size:12px; color:#64748b; display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .c-right { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
  .grp-card { background:#fff; border:1px solid #cbd5e1; border-radius:15px; overflow:hidden; margin-bottom:14px; box-shadow:0 4px 12px rgba(15,23,42,.04); }
  .grp-head { background:#f8fafc; border-bottom:1px solid #e2e8f0; padding:12px 16px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
  .grp-title { font-size:15px; font-weight:800; color:#0b1f3a; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .detail-head { background:#fff; border:1px solid #cbd5e1; border-radius:15px; padding:16px 18px; margin-bottom:14px; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:10px 12px; border-bottom:1px solid #f1f5f9; vertical-align:top; }
  th { font-size:11px; text-transform:uppercase; color:#64748b; background:#fcfdff; }
  tr:last-child td { border-bottom:0; }
  .pill { display:inline-block; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700; }
  .pill.on { background:#dcfce7; color:#15803d; }
  .pill.off { background:#f1f5f9; color:#64748b; }
  .pill.exp { background:#fef3c7; color:#b45309; }
  .pill.blk { background:#fee2e2; color:#b91c1c; }
  .pill.role { background:#e0f2fe; color:#0369a1; }
  code { background:#f1f5f9; padding:2px 6px; border-radius:6px; font-size:12px; }
  .modal-bg { position:fixed; inset:0; background:rgba(15,23,42,.55); display:flex; align-items:center; justify-content:center; padding:16px; z-index:50; }
  .modal-bg[hidden] { display:none !important; }
  .modal-box { background:#fff; border-radius:16px; max-width:480px; width:100%; padding:20px; box-shadow:0 20px 50px rgba(0,0,0,.25); }
  [hidden] { display:none !important; }
  @media(max-width:720px){ .kpis{grid-template-columns:repeat(2,1fr);} .form-grid{grid-template-columns:1fr;} }
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <img src="/favicon.svg" alt="Crab Farm IoT" style="width:42px;height:42px;border-radius:11px;flex-shrink:0">
      <div>
        <h1>
          Crab Farm IoT Hub Admin
          <span id="sync-badge" class="sync-pill">Syncing license.bmaker.in...</span>
        </h1>
        <p>Select a licensed farm from <strong>license.bmaker.in</strong> to view &amp; add its ESP32 controllers.</p>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <button class="sec" onclick="loadAll()">Refresh</button>
      <button class="ghost-w" onclick="logoutAdmin()">Sign Out</button>
    </div>
  </div>

  <div id="warn-box" class="warn-banner" hidden></div>

  <!-- LEVEL 1: LICENSED CLIENT LIST -->
  <div id="view-clients">
    <div class="kpis">
      <div class="kpi"><span>License Clients</span><strong id="k-clients">0</strong></div>
      <div class="kpi"><span>Active Licenses</span><strong id="k-active">0</strong></div>
      <div class="kpi"><span>Assigned Controllers</span><strong id="k-devs">0</strong></div>
      <div class="kpi"><span>Online Now</span><strong id="k-online">0</strong></div>
    </div>

    <div class="toolbar">
      <div style="display:flex;gap:6px;align-items:center;flex:1;max-width:400px">
        <input id="q-search" name="iot_filter_q" type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" readonly onfocus="this.removeAttribute('readonly')" placeholder="Search client name or CRAB-... device ID..." oninput="renderClientList()" style="flex:1">
        <button type="button" class="sec sm" onclick="clearSearch()" title="Clear search">Clear</button>
      </div>
      <select id="q-filter" onchange="renderClientList()" style="max-width:210px">
        <option value="all">All License Clients</option>
        <option value="has-iot">With IoT Controllers</option>
        <option value="online">Online IoT Now</option>
        <option value="active">Active License Only</option>
      </select>
    </div>

    <div id="clients-host" class="client-grid"><div class="card">Loading clients from license.bmaker.in...</div></div>
    <div id="unassigned-host"></div>
  </div>

  <!-- LEVEL 2: SELECTED CLIENT WORKSPACE -->
  <div id="view-client-detail" hidden>
    <div class="detail-head">
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
        <button class="sec" onclick="goBackToClients()">&larr; Back to Clients</button>
        <div>
          <div style="font-size:18px;font-weight:800;color:#0b1f3a;display:flex;align-items:center;gap:8px;flex-wrap:wrap" id="d-client-title">Client</div>
          <div style="font-size:12.5px;color:#64748b;margin-top:2px" id="d-client-sub"></div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap" id="d-client-badges"></div>
    </div>

    <div class="kpis">
      <div class="kpi"><span>Client Controllers</span><strong id="dk-devs">0</strong></div>
      <div class="kpi"><span>Online Now</span><strong id="dk-online">0</strong></div>
      <div class="kpi"><span>Offline</span><strong id="dk-offline">0</strong></div>
      <div class="kpi"><span>License Status</span><strong id="dk-lic" style="font-size:18px;padding-top:4px">-</strong></div>
    </div>

    <div class="card">
      <h3 style="margin:0 0 10px;font-size:15px;" id="add-for-title">Add Controller for this Client</h3>
      <div class="form-grid">
        <div><label class="lbl">Box / Tank / Pipe Label</label><input id="new-name" type="text" placeholder="e.g. Tank 1 / Main Intake Pipe"></div>
        <div><button onclick="createDeviceForSelected()" style="width:100%;padding:10px 14px">+ Add IoT Controller</button></div>
      </div>
      <div class="mod-checks" id="new-mods">
        <span style="font-size:11px;font-weight:700;color:#64748b;text-transform:uppercase">Purpose / Sensors:</span>
        <label class="mod-chk"><input type="checkbox" value="temp" checked> 🌡️ Water Temp</label>
        <label class="mod-chk"><input type="checkbox" value="flow"> 🌊 Water Flow</label>
        <label class="mod-chk"><input type="checkbox" value="ph"> 🧪 Water pH</label>
        <label class="mod-chk"><input type="checkbox" value="do"> 🫧 DO</label>
        <label class="mod-chk"><input type="checkbox" value="salinity"> 🧂 Salinity</label>
        <label class="mod-chk"><input type="checkbox" value="relays"> ⚡ Pump Relays</label>
      </div>
    </div>

    <div id="client-devs-host"></div>
  </div>
</div>

<div class="modal-bg" id="edit-modal" hidden>
  <div class="modal-box">
    <h3 style="margin:0 0 12px" id="em-title">Edit Controller</h3>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div>
        <label class="lbl">Assigned License Client (from license.bmaker.in)</label>
        <select id="em-client-select"></select>
      </div>
      <div><label class="lbl">Box / Tank Label</label><input id="em-name" type="text" placeholder="e.g. Tank 1"></div>
      <div>
        <label class="lbl">Purpose / Sensors</label>
        <div class="mod-checks" id="em-mods">
          <label class="mod-chk"><input type="checkbox" value="temp"> 🌡️ Temp</label>
          <label class="mod-chk"><input type="checkbox" value="flow"> 🌊 Flow</label>
          <label class="mod-chk"><input type="checkbox" value="ph"> 🧪 pH</label>
          <label class="mod-chk"><input type="checkbox" value="do"> 🫧 DO</label>
          <label class="mod-chk"><input type="checkbox" value="salinity"> 🧂 Salinity</label>
          <label class="mod-chk"><input type="checkbox" value="relays"> ⚡ Relays</label>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px">
        <button class="sec" onclick="closeEdit()">Cancel</button>
        <button onclick="saveEdit()">Save Changes</button>
      </div>
    </div>
  </div>
</div>

<div class="modal-bg" id="lic-auth-modal" hidden>
  <div class="modal-box">
    <h3 style="margin:0 0 8px">Connect license.bmaker.in</h3>
    <p style="margin:0 0 12px;font-size:12.5px;color:#64748b">Enter your admin login for <strong>license.bmaker.in</strong> so live clients load here automatically.</p>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div><label class="lbl">License Admin Username</label><input id="la-user" type="text" autocomplete="off" placeholder="farmer"></div>
      <div><label class="lbl">License Admin Password</label><div id="la-pass-slot"></div></div>
      <div id="la-err" style="color:#b91c1c;font-size:12px;font-weight:600" hidden></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px">
        <button class="sec" onclick="closeLicAuth()">Cancel</button>
        <button id="la-btn" onclick="saveLicAuth()">Verify &amp; Sync Clients</button>
      </div>
    </div>
  </div>
</div>

<script>
var allClients = [];
var unassignedDevices = [];
var selectedDeviceId = '';
var editingIotId = '';
var syncMeta = { source: '', licenseBase: '', warning: null };

function esc(s){ return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function getCheckedMods(sel){
  return Array.prototype.slice.call(document.querySelectorAll(sel+' input[type=checkbox]:checked')).map(function(cb){return cb.value;});
}
function copyText(txt){
  if(navigator.clipboard) navigator.clipboard.writeText(txt).then(function(){alert('Copied: '+txt);});
}
function licPill(c){
  if(c.status==='Blocked') return '<span class="pill blk">Blocked</span>';
  if(c.status==='Expired') return '<span class="pill exp">Expired</span>';
  return '<span class="pill on">Active</span>';
}
function findDeviceById(iotId){
  for(var i=0;i<allClients.length;i++){
    var devs = allClients[i].controllers || [];
    for(var j=0;j<devs.length;j++){ if(devs[j].iotId===iotId) return devs[j]; }
  }
  for(var k=0;k<unassignedDevices.length;k++){
    if(unassignedDevices[k].iotId===iotId) return unassignedDevices[k];
  }
  return null;
}

function buildDeviceRowsHtml(list){
  return list.map(function(x){
    var t = x.telemetry || {};
    var readings = [];
    if(t.temp!=null) readings.push('Temp: '+t.temp+' °C');
    if(t.flow_lph!=null) readings.push('Flow: '+t.flow_lph+' L/h');
    if(t.ph!=null) readings.push('pH: '+t.ph);
    var idArg = JSON.stringify(x.iotId).replace(/"/g,'&quot;');
    var secArg = JSON.stringify(x.deviceSecret).replace(/"/g,'&quot;');
    return '<tr>'+
      '<td><strong>'+esc(x.iotId)+'</strong><br><span style="color:#64748b;font-size:12px">'+esc(x.name)+'</span></td>'+
      '<td><span class="pill role">'+esc(x.roleLabel||'General')+'</span></td>'+
      '<td><code>'+esc(x.pairPin)+'</code> <button class="sec sm" onclick="copyText('+secArg+')">Copy Secret</button></td>'+
      '<td><span class="pill '+(x.online?'on':'off')+'">'+(x.online?'Online':'Offline')+'</span>'+(x.lastSeenAt?'<br><span style="font-size:11px;color:#64748b">'+esc(x.lastSeenAt.slice(0,19).replace('T',' '))+'</span>':'')+'</td>'+
      '<td>'+(readings.length?esc(readings.join(' · ')):'<span style="color:#94a3b8">No data yet</span>')+'</td>'+
      '<td><div style="display:flex;gap:5px;flex-wrap:wrap"><button class="sec sm" onclick="openEdit('+idArg+')">Edit</button><button class="del sm" onclick="delDev('+idArg+')">Delete</button></div></td>'+
    '</tr>';
  }).join('');
}

function renderClientList(){
  var q = (document.getElementById('q-search').value||'').toLowerCase().trim();
  var f = document.getElementById('q-filter').value||'all';

  var activeLic = 0, totalDevs = 0, onlineDevs = 0;
  allClients.forEach(function(c){
    if(c.status==='Active') activeLic++;
    totalDevs += c.controllerCount || 0;
    onlineDevs += c.onlineCount || 0;
  });
  document.getElementById('k-clients').textContent = allClients.length;
  document.getElementById('k-active').textContent = activeLic;
  document.getElementById('k-devs').textContent = totalDevs;
  document.getElementById('k-online').textContent = onlineDevs;

  var filtered = allClients.filter(function(c){
    if(f==='has-iot' && !(c.controllerCount>0)) return false;
    if(f==='online' && !(c.onlineCount>0)) return false;
    if(f==='active' && c.status!=='Active') return false;
    if(q){
      var hay = [c.client, c.deviceId, c.status, c.appVersion].join(' ').toLowerCase();
      if(hay.indexOf(q)<0) return false;
    }
    return true;
  });

  var host = document.getElementById('clients-host');
  if(!allClients.length){
    host.innerHTML = '<div class="card" style="text-align:center;color:#64748b">No license clients found in license.bmaker.in yet.</div>';
  } else if(!filtered.length){
    host.innerHTML = '<div class="card" style="text-align:center;color:#64748b">No matching clients found.</div>';
  } else {
    host.innerHTML = filtered.map(function(c){
      var devArg = JSON.stringify(c.deviceId).replace(/"/g,'&quot;');
      var iotSummary = c.controllerCount
        ? '<span class="pill '+(c.onlineCount?'on':'off')+'">'+c.onlineCount+'/'+c.controllerCount+' Online</span>'
        : '<span class="pill off">0 Controllers</span>';
      var verBadge = c.appVersion ? '<span>App v'+esc(c.appVersion)+'</span>' : '';
      var expText = c.expiresAt ? ('Exp: '+esc(String(c.expiresAt).slice(0,10))) : 'No expiry';
      return '<div class="client-row" onclick="openClient('+devArg+')">'+
        '<div class="c-main">'+
          '<div class="c-name">👤 '+esc(c.client)+' '+licPill(c)+'</div>'+
          '<div class="c-sub"><code>'+esc(c.deviceId)+'</code> <span>'+expText+'</span> '+verBadge+'</div>'+
        '</div>'+
        '<div class="c-right">'+
          iotSummary+
          '<button type="button" onclick="event.stopPropagation();openClient('+devArg+')">Manage IoT &rarr;</button>'+
        '</div>'+
      '</div>';
    }).join('');
  }

  var unHost = document.getElementById('unassigned-host');
  if(!unassignedDevices.length){
    unHost.innerHTML = '';
  } else {
    unHost.innerHTML = '<div class="grp-card" style="margin-top:8px">'+
      '<div class="grp-head">'+
        '<div class="grp-title">📦 Unassigned / Legacy Controllers <span class="pill off">'+unassignedDevices.length+'</span></div>'+
        '<div style="font-size:12px;color:#64748b;font-weight:600">Click Edit to assign to a license client, or Delete</div>'+
      '</div>'+
      '<div style="overflow-x:auto"><table>'+
        '<thead><tr><th>Controller</th><th>Purpose / Role</th><th>PIN &amp; Secret</th><th>Status</th><th>Live Readings</th><th>Actions</th></tr></thead>'+
        '<tbody>'+buildDeviceRowsHtml(unassignedDevices)+'</tbody>'+
      '</table></div>'+
    '</div>';
  }
}

function renderClientDetail(){
  var c = allClients.find(function(x){ return x.deviceId===selectedDeviceId; });
  if(!c){
    selectedDeviceId = '';
    renderView();
    return;
  }
  var devs = c.controllers || [];
  var onCount = c.onlineCount || 0;
  var offCount = Math.max(0, devs.length - onCount);

  document.getElementById('d-client-title').innerHTML = '👤 '+esc(c.client)+' '+licPill(c);
  document.getElementById('d-client-sub').innerHTML = 'License Device ID: <code>'+esc(c.deviceId)+'</code>'+(c.expiresAt?' · Expires '+esc(String(c.expiresAt).slice(0,10)):'')+(c.appVersion?' · App v'+esc(c.appVersion):'');
  document.getElementById('d-client-badges').innerHTML = '<span class="pill '+(onCount?'on':'off')+'">'+onCount+'/'+devs.length+' Online</span>';

  document.getElementById('dk-devs').textContent = devs.length;
  document.getElementById('dk-online').textContent = onCount;
  document.getElementById('dk-offline').textContent = offCount;
  document.getElementById('dk-lic').textContent = c.status;

  document.getElementById('add-for-title').textContent = 'Add Controller for '+c.client+' ('+c.deviceId+')';

  var host = document.getElementById('client-devs-host');
  if(!devs.length){
    host.innerHTML = '<div class="card" style="text-align:center;color:#64748b;padding:28px">No IoT controllers assigned to <strong>'+esc(c.client)+'</strong> yet. Use the form above to add one!</div>';
  } else {
    host.innerHTML = '<div class="grp-card">'+
      '<div class="grp-head"><div class="grp-title">Controllers for '+esc(c.client)+' ('+devs.length+')</div></div>'+
      '<div style="overflow-x:auto"><table>'+
        '<thead><tr><th>Controller</th><th>Purpose / Role</th><th>PIN &amp; Secret</th><th>Status</th><th>Live Readings</th><th>Actions</th></tr></thead>'+
        '<tbody>'+buildDeviceRowsHtml(devs)+'</tbody>'+
      '</table></div>'+
    '</div>';
  }
}

function renderView(){
  var listEl = document.getElementById('view-clients');
  var detEl = document.getElementById('view-client-detail');
  if(selectedDeviceId){
    listEl.hidden = true;
    detEl.hidden = false;
    renderClientDetail();
  } else {
    detEl.hidden = true;
    listEl.hidden = false;
    renderClientList();
  }
}

function openClient(deviceId){
  selectedDeviceId = String(deviceId || '').toUpperCase();
  if(history.replaceState) history.replaceState(null, '', '#client='+encodeURIComponent(selectedDeviceId));
  renderView();
}
function goBackToClients(){
  selectedDeviceId = '';
  if(history.replaceState) history.replaceState(null, '', location.pathname);
  renderView();
}

async function loadAll(){
  var r = await fetch('/api/admin/clients');
  var d = await r.json();
  allClients = d.clients || [];
  unassignedDevices = d.unassigned || [];
  syncMeta = { source: d.source || '', licenseBase: d.licenseBase || '', warning: d.warning || null };

  var badge = document.getElementById('sync-badge');
  if(d.source==='remote'){
    badge.className = 'sync-pill';
    badge.textContent = 'Synced · license.bmaker.in ('+allClients.length+' clients)';
  } else if(d.source==='local-file'){
    badge.className = 'sync-pill warn';
    badge.textContent = 'Local clients.json ('+allClients.length+' clients)';
  } else {
    badge.className = 'sync-pill warn';
    badge.textContent = 'Sync Error';
  }

  var warnBox = document.getElementById('warn-box');
  if(d.warning){
    warnBox.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap"><span>'+esc(d.warning)+'</span><button type="button" class="sm" onclick="openLicAuth()">Connect license.bmaker.in</button></div>';
    warnBox.hidden = false;
  } else {
    warnBox.hidden = true;
  }

  if(!selectedDeviceId && location.hash.indexOf('#client=')===0){
    var hId = decodeURIComponent(location.hash.slice(8)).toUpperCase();
    if(allClients.some(function(c){return c.deviceId===hId;})) selectedDeviceId = hId;
  }
  renderView();
}

async function createDeviceForSelected(){
  var c = allClients.find(function(x){ return x.deviceId===selectedDeviceId; });
  if(!c) return;
  var name = document.getElementById('new-name').value.trim();
  var modules = getCheckedMods('#new-mods');
  await fetch('/api/admin/devices',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      clientName: c.client,
      assignedDeviceId: c.deviceId,
      name: name,
      modules: modules
    })
  });
  document.getElementById('new-name').value='';
  await loadAll();
}

function openEdit(iotId){
  var x = findDeviceById(iotId);
  if(!x) return;
  editingIotId = iotId;
  document.getElementById('em-title').textContent = 'Edit '+iotId;
  var sel = document.getElementById('em-client-select');
  var opts = '<option value="">-- Unassigned / Office Stock --</option>';
  allClients.forEach(function(c){
    opts += '<option value="'+esc(c.deviceId)+'">'+esc(c.client)+' ('+esc(c.deviceId)+')</option>';
  });
  sel.innerHTML = opts;
  var curId = (x.assignedDeviceId || (x.pairedClients&&x.pairedClients[0]) || '').toUpperCase();
  if(!curId && x.clientName){
    var byN = allClients.find(function(c){return c.client.toLowerCase()===x.clientName.toLowerCase();});
    if(byN) curId = byN.deviceId;
  }
  sel.value = allClients.some(function(c){return c.deviceId===curId;}) ? curId : '';
  document.getElementById('em-name').value = x.name || '';
  var mods = x.modules || [];
  document.querySelectorAll('#em-mods input[type=checkbox]').forEach(function(cb){
    cb.checked = mods.indexOf(cb.value) >= 0;
  });
  document.getElementById('edit-modal').hidden = false;
}
function closeEdit(){ document.getElementById('edit-modal').hidden = true; }
async function saveEdit(){
  if(!editingIotId) return;
  var chosenDevId = document.getElementById('em-client-select').value;
  var chosenClient = allClients.find(function(c){return c.deviceId===chosenDevId;});
  await fetch('/api/admin/devices/'+encodeURIComponent(editingIotId),{
    method:'PUT',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      clientName: chosenClient ? chosenClient.client : '',
      assignedDeviceId: chosenClient ? chosenClient.deviceId : '',
      name: document.getElementById('em-name').value.trim(),
      modules: getCheckedMods('#em-mods')
    })
  });
  closeEdit();
  await loadAll();
}
async function delDev(id){
  if(!confirm('Delete '+id+'?')) return;
  await fetch('/api/admin/devices/'+encodeURIComponent(id),{method:'DELETE'});
  await loadAll();
}
function openLicAuth(){
  document.getElementById('la-err').hidden = true;
  document.getElementById('la-pass-slot').innerHTML = '<input id="la-pass" type="password" autocomplete="new-password" placeholder="Enter password">';
  document.getElementById('lic-auth-modal').hidden = false;
}
function closeLicAuth(){
  document.getElementById('la-pass-slot').innerHTML = '';
  document.getElementById('lic-auth-modal').hidden = true;
}
function clearSearch(){
  var qEl = document.getElementById('q-search');
  if(qEl){ qEl.value = ''; renderClientList(); }
}
async function logoutAdmin(){
  try { await fetch('/api/logout', { method: 'POST' }); } catch (e) {}
  location.href = '/login';
}
async function saveLicAuth(){
  var u = document.getElementById('la-user').value.trim();
  var pEl = document.getElementById('la-pass');
  var p = pEl ? pEl.value : '';
  var err = document.getElementById('la-err');
  var btn = document.getElementById('la-btn');
  err.hidden = true;
  btn.disabled = true; btn.textContent = 'Checking...';
  try {
    var r = await fetch('/api/admin/license-auth',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({username:u,password:p})
    });
    var d = await r.json().catch(function(){return{};});
    if(!r.ok) throw new Error(d.error || ('Failed ('+r.status+')'));
    closeLicAuth();
    await loadAll();
  } catch(e){
    err.textContent = e.message || 'Login failed';
    err.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = 'Verify & Sync Clients';
  }
}
document.getElementById('q-search').value = '';
setTimeout(function(){
  var el = document.getElementById('q-search');
  if(el && el.matches && !el.matches(':focus') && el.value){ el.value = ''; renderClientList(); }
}, 150);
loadAll();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', 'http://localhost');
  const urlPath = reqUrl.pathname;

  if (req.method === 'OPTIONS') {
    setCors(res);
    res.writeHead(204);
    return res.end();
  }

  if (req.method === 'GET' && urlPath === '/health') {
    return sendJson(res, 200, {
      ok: true,
      time: new Date().toISOString(),
      devices: Object.keys(db.devices).length
    });
  }

  // ---------- ESP32 HARDWARE ENDPOINTS ----------
  if (req.method === 'POST' && urlPath === '/api/device/telemetry') {
    try {
      const body = await readJsonBody(req);
      const dev = authHardwareDevice(req, body);
      if (!dev) return sendJson(res, 401, { error: 'Invalid IoT device credentials' });

      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const telem = {
        sensorName: String(body.sensorName || dev.name || dev.iotId).slice(0, 40),
        temp: numOrNull(body.temp),
        ph: numOrNull(body.ph),
        do: numOrNull(body.do),
        salinity: numOrNull(body.salinity),
        nh3: numOrNull(body.nh3),
        flow_lph: numOrNull(body.flow_lph),
        updatedAt: nowIso,
        ts: nowMs
      };
      dev.lastSeenAt = nowIso;
      dev.telemetry = telem;

      if (body.actuators && typeof body.actuators === 'object') {
        dev.actuators = Object.assign({}, dev.actuators || {}, body.actuators);
      }

      if (!Array.isArray(dev.history)) dev.history = [];
      const lastPt = dev.history[dev.history.length - 1];
      if (!lastPt || (nowMs - (lastPt.ts || 0)) >= HISTORY_MIN_GAP_MS) {
        dev.history.push({
          ts: nowMs,
          time: nowIso,
          source: telem.sensorName,
          temp: telem.temp,
          ph: telem.ph,
          flow_lph: telem.flow_lph
        });
        if (dev.history.length > MAX_HISTORY_PER_DEVICE) {
          dev.history = dev.history.slice(-MAX_HISTORY_PER_DEVICE);
        }
      }
      scheduleSave();

      const pending = (dev.commands || []).filter(c => c.status === 'pending');
      return sendJson(res, 200, {
        ok: true,
        serverTime: nowIso,
        commands: pending
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/device/commands') {
    const dev = authHardwareDevice(req, null);
    if (!dev) return sendJson(res, 401, { error: 'Invalid IoT device credentials' });
    dev.lastSeenAt = new Date().toISOString();
    scheduleSave();
    return sendJson(res, 200, {
      ok: true,
      commands: (dev.commands || []).filter(c => c.status === 'pending')
    });
  }

  if (req.method === 'POST' && urlPath === '/api/device/ack') {
    try {
      const body = await readJsonBody(req);
      const dev = authHardwareDevice(req, body);
      if (!dev) return sendJson(res, 401, { error: 'Invalid IoT device credentials' });
      dev.lastSeenAt = new Date().toISOString();
      const cmdId = Number(body.commandId);
      const cmd = (dev.commands || []).find(c => c.id === cmdId);
      if (cmd) {
        cmd.status = body.status === 'rejected' ? 'rejected' : 'applied';
        cmd.ackedAt = new Date().toISOString();
      }
      if (body.actuators && typeof body.actuators === 'object') {
        dev.actuators = Object.assign({}, dev.actuators || {}, body.actuators);
      }
      if (Array.isArray(dev.commands) && dev.commands.length > 50) {
        dev.commands = dev.commands.slice(-50);
      }
      scheduleSave();
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // ---------- MOBILE APP ENDPOINTS (LICENSE-VERIFIED) ----------
  if (req.method === 'POST' && urlPath === '/api/iot/pair') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const iotId = String(body.iotId || '').trim().toUpperCase();
      const pairPin = String(body.pairPin || '').trim();

      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const dev = db.devices[iotId];
      if (!dev) return sendJson(res, 404, { error: 'Controller ID not found: ' + iotId });
      if (!safeEq(pairPin, dev.pairPin)) return sendJson(res, 403, { error: 'Incorrect pairing PIN' });

      if (!Array.isArray(dev.pairedClients)) dev.pairedClients = [];
      if (dev.pairedClients.indexOf(deviceId) < 0) dev.pairedClients.push(deviceId);
      if (!dev.pairedClientNames || typeof dev.pairedClientNames !== 'object') dev.pairedClientNames = {};
      if (lic.clientName) {
        dev.pairedClientNames[deviceId] = lic.clientName;
        if (!dev.clientName) dev.clientName = lic.clientName;
      }
      if (!dev.assignedDeviceId) dev.assignedDeviceId = deviceId;
      scheduleSave();

      return sendJson(res, 200, buildAppState(dev));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/iot/unpair') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const iotId = String(body.iotId || '').trim().toUpperCase();
      const dev = db.devices[iotId];
      if (dev && Array.isArray(dev.pairedClients)) {
        dev.pairedClients = dev.pairedClients.filter(id => id !== deviceId);
        scheduleSave();
      }
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/iot/state') {
    const deviceId = String(reqUrl.searchParams.get('deviceId') || req.headers['x-device-id'] || '').trim().toUpperCase();
    const iotId = String(reqUrl.searchParams.get('iotId') || '').trim().toUpperCase();
    const lic = await verifyAppDeviceLicense(deviceId);
    if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

    const dev = db.devices[iotId];
    if (!dev) return sendJson(res, 404, { error: 'Controller not found' });
    if ((dev.pairedClients || []).indexOf(deviceId) < 0) {
      return sendJson(res, 403, { error: 'App is not paired to ' + iotId + '. Re-enter pairing PIN.' });
    }
    return sendJson(res, 200, buildAppState(dev));
  }

  if (req.method === 'POST' && urlPath === '/api/iot/command') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const iotId = String(body.iotId || '').trim().toUpperCase();
      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const dev = db.devices[iotId];
      if (!dev) return sendJson(res, 404, { error: 'Controller not found' });
      if ((dev.pairedClients || []).indexOf(deviceId) < 0) {
        return sendJson(res, 403, { error: 'App is not paired to ' + iotId });
      }
      if (!isOnline(dev)) {
        return sendJson(res, 503, { error: 'ESP32 controller is currently offline' });
      }

      const cmd = {
        id: db.seq.command++,
        target: String(body.target || '').slice(0, 24),
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
        byDeviceId: deviceId,
        status: 'pending',
        createdAt: new Date().toISOString()
      };
      if (!Array.isArray(dev.commands)) dev.commands = [];
      dev.commands.push(cmd);
      if (dev.commands.length > 50) dev.commands = dev.commands.slice(-50);
      scheduleSave();
      return sendJson(res, 200, { ok: true, command: cmd });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // ---------- PUBLIC FAVICON & ADMIN LOGIN / SESSION ROUTES ----------
  if ((req.method === 'GET' || req.method === 'HEAD') && (urlPath === '/favicon.svg' || urlPath === '/favicon.ico')) {
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=86400'
    });
    return res.end(req.method === 'HEAD' ? undefined : FAVICON_SVG);
  }

  if (req.method === 'GET' && urlPath === '/login') {
    if (isAdminAuth(req)) {
      res.writeHead(302, { Location: '/' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(LOGIN_HTML);
  }
  if (req.method === 'POST' && urlPath === '/api/login') {
    try {
      const creds = await readJsonBody(req);
      if (safeEq(String(creds.username || '').trim(), ADMIN_USER) && safeEq(creds.password || '', ADMIN_PASS)) {
        const token = createSession();
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Set-Cookie': SESSION_COOKIE + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000)
        });
        return res.end(JSON.stringify({ ok: true }));
      }
      return sendJson(res, 401, { error: 'Invalid username or password' });
    } catch (e) {
      return sendJson(res, 400, { error: 'Invalid request' });
    }
  }
  if (req.method === 'POST' && urlPath === '/api/logout') {
    const token = getValidSessionToken(req);
    if (token) sessions.delete(token);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': SESSION_COOKIE + '=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  // ---------- ADMIN PORTAL ENDPOINTS (SESSION OR BASIC AUTH) ----------
  const isAdminPage = (urlPath === '/' || urlPath === '/index.html' || urlPath === '/admin');
  if (isAdminPage || urlPath.startsWith('/api/admin/')) {
    if (!isAdminAuth(req)) {
      if (isAdminPage && !(req.headers.authorization || '').startsWith('Basic ')) {
        res.writeHead(302, { Location: '/login' });
        return res.end();
      }
      return requestBasicAuth(res);
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && isAdminPage) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(req.method === 'HEAD' ? undefined : ADMIN_HTML);
    }

    if (req.method === 'POST' && urlPath === '/api/admin/license-auth') {
      try {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        if (!username || !password) return sendJson(res, 400, { error: 'Username and password required' });
        const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
        const list = await fetchJson(LICENSE_BASE + '/api/clients', 5000, { Authorization: auth });
        if (!Array.isArray(list)) return sendJson(res, 502, { error: 'Unexpected response from license server' });
        db.licenseAuth = { username, password };
        writeDbSync(db);
        return sendJson(res, 200, { ok: true, count: list.length });
      } catch (e) {
        return sendJson(res, 401, { error: 'License server rejected credentials (' + e.message + ')' });
      }
    }

    if (req.method === 'GET' && urlPath === '/api/admin/clients') {
      const licData = await fetchLicenseClients(req);
      const devices = Object.values(db.devices).map(sanitizeAdminDevice);
      const grouped = groupControllersByLicenseClients(licData.clients, devices);
      return sendJson(res, 200, {
        ok: true,
        source: licData.source,
        warning: licData.warning,
        licenseBase: LICENSE_BASE,
        clients: grouped.clients,
        unassigned: grouped.unassigned
      });
    }

    if (req.method === 'GET' && urlPath === '/api/admin/devices') {
      const devices = Object.values(db.devices).map(sanitizeAdminDevice);
      return sendJson(res, 200, { ok: true, devices });
    }

    if (req.method === 'POST' && urlPath === '/api/admin/devices') {
      try {
        const body = await readJsonBody(req);
        const num = db.seq.deviceNum++;
        const iotId = 'IOT-' + num;
        const mods = normalizeModules(body.modules);
        const name = String(body.name || formatRoleLabel(mods)).trim().slice(0, 48);
        const clientName = String(body.clientName || '').trim().slice(0, 60);
        const assignedDeviceId = String(body.assignedDeviceId || '').trim().toUpperCase().slice(0, 24);
        db.devices[iotId] = {
          iotId,
          name,
          clientName,
          assignedDeviceId,
          modules: mods,
          pairPin: randomPin(),
          deviceSecret: 'crab_iot_' + randomToken(12),
          pairedClients: [],
          pairedClientNames: {},
          createdAt: new Date().toISOString(),
          lastSeenAt: null,
          telemetry: null,
          actuators: {
            flow: { on: true, level: 'Medium' },
            clean: { running: false, pct: 0 },
            air: { on: true, mode: 'Standard' },
            level: { level: 'Medium' }
          },
          history: [],
          commands: []
        };
        writeDbSync(db);
        return sendJson(res, 200, { ok: true, device: sanitizeAdminDevice(db.devices[iotId]) });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    const adminEdit = urlPath.match(/^\/api\/admin\/devices\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'PUT' && adminEdit) {
      try {
        const id = adminEdit[1].toUpperCase();
        const dev = db.devices[id];
        if (!dev) return sendJson(res, 404, { error: 'Not found' });
        const body = await readJsonBody(req);
        if (body.name !== undefined) dev.name = String(body.name || '').trim().slice(0, 48) || dev.name;
        if (body.clientName !== undefined) dev.clientName = String(body.clientName || '').trim().slice(0, 60);
        if (body.assignedDeviceId !== undefined) dev.assignedDeviceId = String(body.assignedDeviceId || '').trim().toUpperCase().slice(0, 24);
        if (Array.isArray(body.modules)) dev.modules = normalizeModules(body.modules);
        writeDbSync(db);
        return sendJson(res, 200, { ok: true, device: sanitizeAdminDevice(dev) });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    const adminDel = urlPath.match(/^\/api\/admin\/devices\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'DELETE' && adminDel) {
      const id = adminDel[1].toUpperCase();
      if (!db.devices[id]) return sendJson(res, 404, { error: 'Not found' });
      delete db.devices[id];
      writeDbSync(db);
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('Farm IoT Hub listening on http://' + HOST + ':' + PORT);
  console.log('Admin Console: http://127.0.0.1:' + PORT + '/admin');
  console.log('License Server Base:', LICENSE_BASE);
});
