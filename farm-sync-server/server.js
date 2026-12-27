const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');

const PORT = parseInt(process.env.PORT, 10) || 4570;
const HOST = process.env.HOST || '0.0.0.0';
const LICENSE_BASE = String(process.env.LICENSE_BASE || 'https://license.bmaker.in').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const LICENSE_ADMIN_USER = process.env.LICENSE_ADMIN_USER || ADMIN_USER;
const LICENSE_ADMIN_PASS = process.env.LICENSE_ADMIN_PASS || ADMIN_PASS;
const LOCAL_CLIENTS_FILE = path.join(__dirname, '..', 'farm-license-tool', 'clients.json');

const DATA_DIR = process.env.SYNC_DATA_DIR ? path.resolve(process.env.SYNC_DATA_DIR) : path.join(__dirname, 'data');
const FARMS_DB_DIR = path.join(DATA_DIR, 'farms');
const REGISTRY_FILE = path.join(DATA_DIR, 'farms.json');
if (!fs.existsSync(FARMS_DB_DIR)) fs.mkdirSync(FARMS_DB_DIR, { recursive: true });

const LICENSE_CACHE_MS = 60 * 1000;
const MAX_OPEN_FARM_DBS = 15;
const ALLOWED_ENTITIES = new Set(['settings', 'species', 'delivery', 'crab', 'box', 'dead_log', 'harvest']);

const licenseCacheMap = new Map();
const openFarmDbs = new Map(); // farmId -> { db, readyPromise, lastUsedMs, queue }

function randomPin() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function createDefaultRegistry() {
  return {
    seq: { farmNum: 1001 },
    farms: {},
    licenseAuth: null
  };
}

let registry = loadRegistry();

function loadRegistry() {
  try {
    if (fs.existsSync(REGISTRY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return Object.assign(createDefaultRegistry(), parsed);
      }
    }
  } catch (e) {}
  const fresh = createDefaultRegistry();
  writeRegistrySync(fresh);
  return fresh;
}

function writeRegistrySync(data) {
  const tmp = REGISTRY_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, REGISTRY_FILE);
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { writeRegistrySync(registry); } catch (e) {}
  }, 250);
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Device-Id');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, data) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes) {
  const limit = maxBytes || (8 * 1024 * 1024); // 8 MB for initial seed snapshots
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

const SESSION_COOKIE = 'farm_sync_session';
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
    'WWW-Authenticate': 'Basic realm="Farm Sync Admin"',
    'Content-Type': 'text/plain'
  });
  res.end('Authentication required');
}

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
  let res;
  try {
    const rec = await fetchJson(LICENSE_BASE + '/licenses/' + encodeURIComponent(id) + '.json', 4000);
    if (!rec || rec.blocked) {
      res = { ok: false, reason: 'Subscription blocked by admin' };
    } else {
      const payload = decodeLicensePayload(rec.code);
      if (!payload) {
        res = { ok: false, reason: 'Invalid license payload' };
      } else {
        const expMs = payload.e ? Date.parse(payload.e) : 0;
        if (expMs && Date.now() > expMs) {
          res = { ok: false, reason: 'License expired' };
        } else {
          res = { ok: true, clientName: payload.c || '', deviceId: id };
        }
      }
    }
  } catch (e) {
    res = cached ? cached : { ok: false, reason: 'License not found or server unreachable' };
  }
  licenseCacheMap.set(id, Object.assign({ checkedAt: Date.now() }, res));
  return res;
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
  if (registry.licenseAuth && registry.licenseAuth.username && registry.licenseAuth.password) {
    authCandidates.push('Basic ' + Buffer.from(registry.licenseAuth.username + ':' + registry.licenseAuth.password).toString('base64'));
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
        return { clients: list.map(normalizeLicenseClient).filter(Boolean), source: 'remote', warning: null };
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
    warning: 'Could not load clients from ' + LICENSE_BASE + ' (' + (lastErr || 'Auth/Network error') + ').'
  };
}

// ---------- PER-FARM BOUNDED SQLITE (WAL + LRU CACHE) ----------
function dbRun(db, sql, params) {
  return new Promise((resolve, reject) => {
    db.run(sql, params || [], function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(db, sql, params) {
  return new Promise((resolve, reject) => {
    db.get(sql, params || [], (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

function dbAll(db, sql, params) {
  return new Promise((resolve, reject) => {
    db.all(sql, params || [], (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

function evictIdleFarmDbsIfNeeded(keepFarmId) {
  if (openFarmDbs.size <= MAX_OPEN_FARM_DBS) return;
  let oldestKey = null;
  let oldestTs = Infinity;
  for (const [k, entry] of openFarmDbs.entries()) {
    if (k === keepFarmId) continue;
    if (entry.lastUsedMs < oldestTs) {
      oldestTs = entry.lastUsedMs;
      oldestKey = k;
    }
  }
  if (oldestKey) {
    const victim = openFarmDbs.get(oldestKey);
    openFarmDbs.delete(oldestKey);
    if (victim && victim.db) {
      victim.queue.then(() => {
        try { victim.db.close(); } catch (e) {}
      }).catch(() => {
        try { victim.db.close(); } catch (e) {}
      });
    }
  }
}

function getFarmDbEntry(farmId) {
  const safeId = String(farmId || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeId) throw new Error('Invalid farmId');
  let entry = openFarmDbs.get(safeId);
  if (entry) {
    entry.lastUsedMs = Date.now();
    return entry;
  }

  const filePath = path.join(FARMS_DB_DIR, safeId + '.sqlite');
  const db = new sqlite3.Database(filePath);
  const readyPromise = (async () => {
    await dbRun(db, 'PRAGMA journal_mode = WAL;');
    await dbRun(db, 'PRAGMA synchronous = NORMAL;');
    await dbRun(db, 'PRAGMA busy_timeout = 5000;');
    await dbRun(db, `CREATE TABLE IF NOT EXISTS records (
      entity TEXT NOT NULL,
      rec_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      seq INTEGER NOT NULL,
      PRIMARY KEY (entity, rec_id)
    );`);
    await dbRun(db, `CREATE TABLE IF NOT EXISTS sync_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      op_id TEXT NOT NULL UNIQUE,
      entity TEXT NOT NULL,
      rec_id TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      device_id TEXT NOT NULL
    );`);
  })();

  entry = { db, filePath, readyPromise, lastUsedMs: Date.now(), queue: Promise.resolve() };
  openFarmDbs.set(safeId, entry);
  evictIdleFarmDbsIfNeeded(safeId);
  return entry;
}

function withFarmDbLock(farmId, fn) {
  const entry = getFarmDbEntry(farmId);
  const run = entry.queue.then(async () => {
    await entry.readyPromise;
    entry.lastUsedMs = Date.now();
    return fn(entry.db);
  });
  entry.queue = run.catch(() => {});
  return run;
}

async function getLatestSeq(db) {
  const row = await dbGet(db, 'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM sync_log');
  return row ? Number(row.maxSeq || 0) : 0;
}

async function applyOpsTransaction(db, deviceId, staffLabel, ops) {
  const nowIso = new Date().toISOString();
  const ackOpIds = [];
  const cleanOps = Array.isArray(ops) ? ops : [];

  await dbRun(db, 'BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < cleanOps.length; i++) {
      const op = cleanOps[i];
      if (!op || typeof op !== 'object') continue;
      const entity = String(op.entity || '').trim();
      const recId = String(op.recId || '').trim();
      if (!ALLOWED_ENTITIES.has(entity) || !recId) continue;

      const opId = String(op.opId || (deviceId + ':' + entity + ':' + recId + ':' + Date.now() + ':' + i)).slice(0, 120);
      const deleted = op.deleted ? 1 : 0;
      const dataJson = JSON.stringify(op.data && typeof op.data === 'object' ? op.data : {});
      const updatedAt = String(op.updatedAt || nowIso);
      const updatedBy = String(staffLabel || op.updatedBy || deviceId).slice(0, 48);

      const ins = await dbRun(
        db,
        'INSERT OR IGNORE INTO sync_log (op_id, entity, rec_id, deleted, data_json, updated_at, updated_by, device_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [opId, entity, recId, deleted, dataJson, updatedAt, updatedBy, deviceId]
      );
      ackOpIds.push(opId);

      if (ins.changes > 0) {
        const seq = ins.lastID;
        const up = await dbRun(
          db,
          `INSERT INTO records (entity, rec_id, deleted, data_json, updated_at, updated_by, seq)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(entity, rec_id) DO UPDATE SET
             deleted = excluded.deleted,
             data_json = excluded.data_json,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by,
             seq = excluded.seq
           WHERE excluded.updated_at >= records.updated_at`,
          [entity, recId, deleted, dataJson, updatedAt, updatedBy, seq]
        );
        if (up.changes === 0) {
          await dbRun(db, 'DELETE FROM sync_log WHERE seq = ?', [seq]);
        }
      }
    }
    await dbRun(db, 'COMMIT');
  } catch (e) {
    try { await dbRun(db, 'ROLLBACK'); } catch (e2) {}
    throw e;
  }

  const latestSeq = await getLatestSeq(db);
  return { latestSeq, ackOpIds };
}

function sanitizeFarmForAdmin(f) {
  const devs = f.devices ? Object.values(f.devices) : [];
  const filePath = path.join(FARMS_DB_DIR, f.farmId + '.sqlite');
  let dbSizeBytes = 0;
  try {
    if (fs.existsSync(filePath)) dbSizeBytes = fs.statSync(filePath).size;
  } catch (e) {}
  return {
    farmId: f.farmId,
    name: f.name,
    joinPin: f.joinPin,
    maxDevices: f.maxDevices || 4,
    clientName: f.clientName || '',
    assignedDeviceId: f.assignedDeviceId || '',
    devices: devs,
    deviceCount: devs.length,
    dbSizeBytes,
    createdAt: f.createdAt
  };
}

function sanitizeFarmForClient(f) {
  const devs = f.devices ? Object.values(f.devices) : [];
  return {
    farmId: f.farmId,
    name: f.name,
    maxDevices: f.maxDevices || 4,
    deviceCount: devs.length,
    devices: devs.map(d => ({ deviceId: d.deviceId, label: d.label, lastSyncAt: d.lastSyncAt }))
  };
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1f3a"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#bg)"/>
  <path d="M19 25 C19 19 24 15 30 16 C33 12 40 13 42 18 C46 19 48 23 47 26 C47 30 43 32 39 32 L23 32 C20 32 19 29 19 25 Z" fill="#38bdf8" opacity="0.92"/>
  <path d="M27 24 L37 24 M32 19 L32 29" stroke="#0b1f3a" stroke-width="2.4" stroke-linecap="round"/>
  <ellipse cx="32" cy="46" rx="12" ry="8" fill="#ff5722"/>
  <path d="M21 41 C16 39 14 35 16 32 M43 41 C48 39 50 35 48 32" fill="none" stroke="#fb923c" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M20 45 L14 48 M21 49 L16 53 M44 45 L50 48 M43 49 L48 53" fill="none" stroke="#ea580c" stroke-width="2.5" stroke-linecap="round"/>
  <circle cx="28" cy="39" r="2" fill="#0b1f3a"/>
  <circle cx="36" cy="39" r="2" fill="#0b1f3a"/>
</svg>`;

const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign In · Crab Farm Cloud Sync</title>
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
      <img src="/favicon.svg" alt="Cloud Sync" style="width:44px;height:44px;border-radius:12px;display:block">
      <div>
        <h1>Crab Farm Cloud Sync</h1>
        <p>Sign in to manage multi-phone farm groups</p>
      </div>
    </div>
    <label for="u">Username</label>
    <input id="u" type="text" placeholder="admin" autocomplete="username" required autofocus>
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
      btn.disabled = true; btn.textContent = 'Signing in...';
      try {
        var res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: document.getElementById('u').value.trim(), password: document.getElementById('p').value })
        });
        if (res.ok) { location.href = '/'; return; }
        var data = await res.json().catch(function(){return{};});
        err.textContent = data.error || 'Invalid credentials';
        err.hidden = false;
      } catch (ex) {
        err.textContent = 'Network error';
        err.hidden = false;
      } finally {
        btn.disabled = false; btn.textContent = 'Sign In';
      }
    }
  </script>
</body>
</html>`;

const ADMIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Crab Farm Cloud Sync Admin</title>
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
  .form-grid { display:grid; grid-template-columns:2fr 1fr 1fr; gap:10px; align-items:end; }
  label.lbl { display:block; font-size:11px; font-weight:700; color:#64748b; margin-bottom:4px; text-transform:uppercase; }
  input[type=text], input[type=number], input[type=search], select { width:100%; padding:9px 11px; border:1px solid #cbd5e1; border-radius:9px; font-size:13.5px; background:#fff; }
  button { padding:8px 14px; border:0; border-radius:9px; background:#0284c7; color:#fff; font-weight:700; font-size:12.5px; cursor:pointer; }
  button.sec { background:#e2e8f0; color:#0f172a; }
  button.ghost-w { background:rgba(255,255,255,.14); color:#fff; border:1px solid rgba(255,255,255,.22); }
  button.del { background:#fee2e2; color:#b91c1c; }
  button.sm { padding:5px 10px; font-size:11.5px; }
  .toolbar { display:flex; gap:10px; flex-wrap:wrap; align-items:center; justify-content:space-between; margin-bottom:14px; }
  .grp-card { background:#fff; border:1px solid #cbd5e1; border-radius:15px; overflow:hidden; margin-bottom:14px; box-shadow:0 4px 12px rgba(15,23,42,.04); }
  .grp-head { background:#f8fafc; border-bottom:1px solid #e2e8f0; padding:12px 16px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
  .grp-title { font-size:15px; font-weight:800; color:#0b1f3a; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:10px 12px; border-bottom:1px solid #f1f5f9; vertical-align:top; }
  th { font-size:11px; text-transform:uppercase; color:#64748b; background:#fcfdff; }
  tr:last-child td { border-bottom:0; }
  .pill { display:inline-block; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700; }
  .pill.on { background:#dcfce7; color:#15803d; }
  .pill.off { background:#f1f5f9; color:#64748b; }
  .pill.role { background:#e0f2fe; color:#0369a1; }
  code { background:#f1f5f9; padding:2px 6px; border-radius:6px; font-size:12px; }
  .modal-bg { position:fixed; inset:0; background:rgba(15,23,42,.55); display:flex; align-items:center; justify-content:center; padding:16px; z-index:50; }
  .modal-bg[hidden], [hidden] { display:none !important; }
  .modal-box { background:#fff; border-radius:16px; max-width:480px; width:100%; padding:20px; box-shadow:0 20px 50px rgba(0,0,0,.25); }
  @media(max-width:720px){ .kpis{grid-template-columns:repeat(2,1fr);} .form-grid{grid-template-columns:1fr;} }
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <img src="/favicon.svg" alt="Cloud Sync" style="width:42px;height:42px;border-radius:11px;flex-shrink:0">
      <div>
        <h1>
          Crab Farm Cloud Sync Admin
          <span id="sync-badge" class="sync-pill">Loading...</span>
        </h1>
        <p>Create isolated per-farm SQLite groups so 2–10+ phones stay synced live across one sector.</p>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center">
      <button class="sec" onclick="loadAll()">Refresh</button>
      <button class="ghost-w" onclick="logoutAdmin()">Sign Out</button>
    </div>
  </div>

  <div id="warn-box" class="warn-banner" hidden></div>

  <div class="kpis">
    <div class="kpi"><span>Farm Groups</span><strong id="k-farms">0</strong></div>
    <div class="kpi"><span>Linked Phones</span><strong id="k-phones">0</strong></div>
    <div class="kpi"><span>Licensed Clients</span><strong id="k-clients">0</strong></div>
    <div class="kpi"><span>Total DB Size</span><strong id="k-size">0 KB</strong></div>
  </div>

  <div class="card">
    <h3 style="margin:0 0 10px;font-size:15px;">Create Farm Sync Group</h3>
    <div class="form-grid">
      <div>
        <label class="lbl">Client Owner (from license.bmaker.in)</label>
        <select id="new-client-sel"><option value="">-- Optional / Any Licensed Client --</option></select>
      </div>
      <div>
        <label class="lbl">Farm / Sector Name</label>
        <input id="new-name" type="text" autocomplete="off" placeholder="e.g. Kochi Sector A">
      </div>
      <div>
        <label class="lbl">Max Phones (Seats)</label>
        <input id="new-max" type="number" min="1" max="50" value="4">
      </div>
    </div>
    <div style="margin-top:10px;display:flex;justify-content:flex-end">
      <button onclick="createFarm()">+ Create Farm Group</button>
    </div>
  </div>

  <div class="toolbar">
    <div style="display:flex;gap:6px;align-items:center;flex:1;max-width:380px">
      <input id="q-search" name="sync_filter_q" type="search" autocomplete="off" readonly onfocus="this.removeAttribute('readonly')" placeholder="Search FARM-1001, name, or CRAB-..." oninput="renderFarms()" style="flex:1">
      <button type="button" class="sec sm" onclick="clearSearch()">Clear</button>
    </div>
  </div>

  <div id="farms-host"><div class="card">Loading farm groups...</div></div>
</div>

<div class="modal-bg" id="lic-auth-modal" hidden>
  <div class="modal-box">
    <h3 style="margin:0 0 8px">Connect license.bmaker.in</h3>
    <p style="margin:0 0 12px;font-size:12.5px;color:#64748b">Enter your admin login for <strong>license.bmaker.in</strong> to sync licensed client owners.</p>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div><label class="lbl">License Admin Username</label><input id="la-user" type="text" autocomplete="off" placeholder="farmer"></div>
      <div><label class="lbl">License Admin Password</label><div id="la-pass-slot"></div></div>
      <div id="la-err" style="color:#b91c1c;font-size:12px;font-weight:600" hidden></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px">
        <button class="sec" onclick="closeLicAuth()">Cancel</button>
        <button id="la-btn" onclick="saveLicAuth()">Verify &amp; Sync</button>
      </div>
    </div>
  </div>
</div>

<div class="modal-bg" id="edit-farm-modal" hidden>
  <div class="modal-box">
    <h3 style="margin:0 0 12px" id="ef-title">Edit Farm Group</h3>
    <div style="display:flex;flex-direction:column;gap:10px">
      <div><label class="lbl">Client Owner (license.bmaker.in)</label><select id="ef-client-sel"></select></div>
      <div><label class="lbl">Farm / Sector Name</label><input id="ef-name" type="text" autocomplete="off"></div>
      <div><label class="lbl">Max Phones (Seats)</label><input id="ef-max" type="number" min="1" max="50"></div>
      <div>
        <label class="lbl">Join PIN</label>
        <div style="display:flex;gap:8px">
          <input id="ef-pin" type="text" autocomplete="off" style="flex:1">
          <button type="button" class="sec sm" onclick="regenFarmPin()">New PIN</button>
        </div>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px">
        <button class="sec" onclick="closeEditFarm()">Cancel</button>
        <button onclick="saveEditFarm()">Save Changes</button>
      </div>
    </div>
  </div>
</div>

<script>
var allFarms = [];
var allClients = [];
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function fmtBytes(b){ if(!b) return '0 KB'; if(b<1024*1024) return Math.max(1,Math.round(b/1024))+' KB'; return (b/(1024*1024)).toFixed(1)+' MB'; }
function clearSearch(){ document.getElementById('q-search').value=''; renderFarms(); }
async function logoutAdmin(){ try{await fetch('/api/logout',{method:'POST'});}catch(e){} location.href='/login'; }

function openLicAuth(){
  document.getElementById('la-err').hidden = true;
  document.getElementById('la-pass-slot').innerHTML = '<input id="la-pass" type="password" autocomplete="new-password" placeholder="Enter password">';
  document.getElementById('lic-auth-modal').hidden = false;
}
function closeLicAuth(){
  document.getElementById('la-pass-slot').innerHTML = '';
  document.getElementById('lic-auth-modal').hidden = true;
}
async function saveLicAuth(){
  var u = document.getElementById('la-user').value.trim();
  var pEl = document.getElementById('la-pass');
  var p = pEl ? pEl.value : '';
  var err = document.getElementById('la-err');
  var btn = document.getElementById('la-btn');
  err.hidden = true; btn.disabled = true; btn.textContent = 'Checking...';
  try {
    var r = await fetch('/api/admin/license-auth', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});
    var d = await r.json().catch(function(){return{};});
    if(!r.ok) throw new Error(d.error || 'Failed');
    closeLicAuth();
    await loadAll();
  } catch(e){
    err.textContent = e.message || 'Login failed'; err.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = 'Verify & Sync';
  }
}

function renderFarms(){
  var q = (document.getElementById('q-search').value||'').toLowerCase().trim();
  var phonesTot = 0, bytesTot = 0;
  allFarms.forEach(function(f){ phonesTot += f.deviceCount||0; bytesTot += f.dbSizeBytes||0; });
  document.getElementById('k-farms').textContent = allFarms.length;
  document.getElementById('k-phones').textContent = phonesTot;
  document.getElementById('k-clients').textContent = allClients.length;
  document.getElementById('k-size').textContent = fmtBytes(bytesTot);

  var filtered = allFarms.filter(function(f){
    if(!q) return true;
    var hay = [f.farmId, f.name, f.clientName, f.assignedDeviceId].concat((f.devices||[]).map(function(d){return d.deviceId+' '+d.label;})).join(' ').toLowerCase();
    return hay.indexOf(q)>=0;
  });

  var host = document.getElementById('farms-host');
  if(!filtered.length){
    host.innerHTML = '<div class="card" style="text-align:center;color:#64748b">No Farm Sync Groups created yet.</div>';
    return;
  }
  host.innerHTML = filtered.map(function(f){
    var fidArg = JSON.stringify(f.farmId).replace(/"/g,'&quot;');
    var devRows = (f.devices||[]).length ? (f.devices||[]).map(function(d){
      var didArg = JSON.stringify(d.deviceId).replace(/"/g,'&quot;');
      return '<tr>'+
        '<td><code>'+esc(d.deviceId)+'</code></td>'+
        '<td><strong>'+esc(d.label||'Phone')+'</strong></td>'+
        '<td><span class="pill role">'+esc(d.role||'member')+'</span></td>'+
        '<td>'+(d.lastSyncAt?esc(d.lastSyncAt.slice(0,19).replace('T',' ')):'Never')+' (seq '+(d.lastSeq||0)+')</td>'+
        '<td><button class="del sm" onclick="removePhone('+fidArg+','+didArg+')">Remove Seat</button></td>'+
      '</tr>';
    }).join('') : '<tr><td colspan="5" style="color:#94a3b8">No phones joined yet. Enter Farm ID <strong>'+esc(f.farmId)+'</strong> &amp; PIN <code>'+esc(f.joinPin)+'</code> in mobile Settings &rarr; Cloud Team Sync.</td></tr>';

    return '<div class="grp-card">'+
      '<div class="grp-head">'+
        '<div class="grp-title">🌾 '+esc(f.farmId)+' · '+esc(f.name)+' <span class="pill on">'+f.deviceCount+'/'+f.maxDevices+' Phones</span> <span class="pill off">'+fmtBytes(f.dbSizeBytes)+' SQLite</span></div>'+
        '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">'+
          (f.clientName?'<span style="font-size:12px;color:#475569;font-weight:600">Owner: '+esc(f.clientName)+'</span>':'')+
          '<span style="font-size:12px">Join PIN: <code>'+esc(f.joinPin)+'</code></span>'+
          '<button class="sec sm" onclick="openEditFarm('+fidArg+')">Edit</button>'+
          '<button class="del sm" onclick="delFarm('+fidArg+')">Delete Group</button>'+
        '</div>'+
      '</div>'+
      '<div style="overflow-x:auto"><table>'+
        '<thead><tr><th>Phone Device ID</th><th>Staff / Label</th><th>Role</th><th>Last Sync</th><th>Actions</th></tr></thead>'+
        '<tbody>'+devRows+'</tbody>'+
      '</table></div>'+
    '</div>';
  }).join('');
}

async function loadAll(){
  var [rF, rC] = await Promise.all([fetch('/api/admin/farms'), fetch('/api/admin/clients')]);
  var dF = await rF.json();
  var dC = await rC.json();
  allFarms = dF.farms || [];
  allClients = dC.clients || [];

  var sel = document.getElementById('new-client-sel');
  var curVal = sel.value;
  var opts = '<option value="">-- Optional / Any Licensed Client --</option>';
  allClients.forEach(function(c){ opts += '<option value="'+esc(c.deviceId)+'">'+esc(c.client)+' ('+esc(c.deviceId)+')</option>'; });
  sel.innerHTML = opts;
  if(curVal) sel.value = curVal;

  var badge = document.getElementById('sync-badge');
  if(dC.source==='remote'){ badge.className='sync-pill'; badge.textContent='Synced · license.bmaker.in ('+allClients.length+' clients)'; }
  else { badge.className='sync-pill warn'; badge.textContent=(dC.source==='local-file'?'Local clients.json':'Sync Warning'); }

  var wb = document.getElementById('warn-box');
  if(dC.warning){ wb.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap"><span>'+esc(dC.warning)+'</span><button type="button" class="sm" onclick="openLicAuth()">Connect license.bmaker.in</button></div>'; wb.hidden=false; }
  else { wb.hidden=true; }

  renderFarms();
}

async function createFarm(){
  var devId = document.getElementById('new-client-sel').value;
  var cli = allClients.find(function(c){return c.deviceId===devId;});
  var name = document.getElementById('new-name').value.trim();
  var maxDevices = Math.max(1, Math.min(50, parseInt(document.getElementById('new-max').value,10)||4));
  await fetch('/api/admin/farms',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      name: name || (cli ? cli.client + ' Cloud' : 'Crab Farm Sector'),
      maxDevices: maxDevices,
      clientName: cli ? cli.client : '',
      assignedDeviceId: cli ? cli.deviceId : ''
    })
  });
  document.getElementById('new-name').value='';
  await loadAll();
}
async function removePhone(farmId, deviceId){
  if(!confirm('Disconnect '+deviceId+' from '+farmId+'?')) return;
  await fetch('/api/admin/farms/'+encodeURIComponent(farmId)+'/devices/'+encodeURIComponent(deviceId),{method:'DELETE'});
  await loadAll();
}
var editingFarmId = '';
function openEditFarm(farmId){
  var f = allFarms.find(function(x){return x.farmId===farmId;});
  if(!f) return;
  editingFarmId = farmId;
  document.getElementById('ef-title').textContent = 'Edit '+farmId;
  var sel = document.getElementById('ef-client-sel');
  var opts = '<option value="">-- Optional / Any Licensed Client --</option>';
  allClients.forEach(function(c){ opts += '<option value="'+esc(c.deviceId)+'">'+esc(c.client)+' ('+esc(c.deviceId)+')</option>'; });
  sel.innerHTML = opts;
  sel.value = f.assignedDeviceId || '';
  document.getElementById('ef-name').value = f.name || '';
  document.getElementById('ef-max').value = f.maxDevices || 4;
  document.getElementById('ef-pin').value = f.joinPin || '';
  document.getElementById('edit-farm-modal').hidden = false;
}
function closeEditFarm(){ document.getElementById('edit-farm-modal').hidden = true; }
function regenFarmPin(){ document.getElementById('ef-pin').value = String(Math.floor(100000 + Math.random() * 900000)); }
async function saveEditFarm(){
  if(!editingFarmId) return;
  var devId = document.getElementById('ef-client-sel').value;
  var cli = allClients.find(function(c){return c.deviceId===devId;});
  await fetch('/api/admin/farms/'+encodeURIComponent(editingFarmId),{
    method:'PUT',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({
      name: document.getElementById('ef-name').value.trim(),
      maxDevices: Math.max(1, Math.min(50, parseInt(document.getElementById('ef-max').value,10)||4)),
      joinPin: document.getElementById('ef-pin').value.trim(),
      clientName: cli ? cli.client : '',
      assignedDeviceId: cli ? cli.deviceId : ''
    })
  });
  closeEditFarm();
  await loadAll();
}
async function delFarm(farmId){
  if(!confirm('Delete farm group '+farmId+' and its cloud SQLite file?')) return;
  await fetch('/api/admin/farms/'+encodeURIComponent(farmId),{method:'DELETE'});
  await loadAll();
}
document.getElementById('q-search').value='';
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

  if ((req.method === 'GET' || req.method === 'HEAD') && (urlPath === '/favicon.svg' || urlPath === '/favicon.ico')) {
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' });
    return res.end(req.method === 'HEAD' ? undefined : FAVICON_SVG);
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({
      ok: true,
      time: new Date().toISOString(),
      farms: Object.keys(registry.farms).length,
      openDbs: openFarmDbs.size
    }));
  }

  // ---------- MOBILE SYNC ENDPOINTS ----------
  if (req.method === 'POST' && urlPath === '/api/sync/join') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const farmId = String(body.farmId || '').trim().toUpperCase();
      const joinPin = String(body.joinPin || '').trim();
      const label = String(body.label || 'Phone').trim().slice(0, 32) || 'Phone';

      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const farm = registry.farms[farmId];
      if (!farm) return sendJson(res, 404, { error: 'Farm ID not found: ' + farmId });
      if (!safeEq(joinPin, farm.joinPin)) return sendJson(res, 403, { error: 'Incorrect Join PIN' });

      if (!farm.devices || typeof farm.devices !== 'object') farm.devices = {};
      const maxDevs = farm.maxDevices || 4;
      if (!farm.devices[deviceId] && Object.keys(farm.devices).length >= maxDevs) {
        return sendJson(res, 403, { error: 'Farm seat limit reached (' + maxDevs + ' phones max). Remove an old phone in Admin.' });
      }

      const prev = farm.devices[deviceId];
      farm.devices[deviceId] = {
        deviceId,
        label,
        role: prev && prev.role ? prev.role : (Object.keys(farm.devices).length === 0 ? 'owner' : 'member'),
        joinedAt: prev && prev.joinedAt ? prev.joinedAt : new Date().toISOString(),
        lastSyncAt: new Date().toISOString(),
        lastSeq: prev && prev.lastSeq ? prev.lastSeq : 0
      };
      if (!farm.clientName && lic.clientName) farm.clientName = lic.clientName;
      scheduleSave();

      const info = await withFarmDbLock(farmId, async db => {
        const latestSeq = await getLatestSeq(db);
        const recCountRow = await dbGet(db, 'SELECT COUNT(*) AS cnt FROM records WHERE deleted = 0');
        return { latestSeq, hasData: Number((recCountRow && recCountRow.cnt) || 0) > 0 };
      });

      return sendJson(res, 200, {
        ok: true,
        farm: sanitizeFarmForClient(farm),
        latestSeq: info.latestSeq,
        needsSeed: !info.hasData
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/sync/leave') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const farmId = String(body.farmId || '').trim().toUpperCase();
      const farm = registry.farms[farmId];
      if (farm && farm.devices && farm.devices[deviceId]) {
        delete farm.devices[deviceId];
        scheduleSave();
      }
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/sync/seed') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const farmId = String(body.farmId || '').trim().toUpperCase();
      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const farm = registry.farms[farmId];
      if (!farm || !farm.devices || !farm.devices[deviceId]) {
        return sendJson(res, 403, { error: 'Phone is not joined to ' + farmId });
      }
      const staffLabel = (farm.devices[deviceId] && farm.devices[deviceId].label) || deviceId;

      const out = await withFarmDbLock(farmId, async db => {
        const curSeq = await getLatestSeq(db);
        if (curSeq > 0) {
          return { alreadySeeded: true, latestSeq: curSeq };
        }
        const resTx = await applyOpsTransaction(db, deviceId, staffLabel, body.ops);
        return { alreadySeeded: false, latestSeq: resTx.latestSeq, ackOpIds: resTx.ackOpIds };
      });

      farm.devices[deviceId].lastSyncAt = new Date().toISOString();
      farm.devices[deviceId].lastSeq = out.latestSeq;
      scheduleSave();
      return sendJson(res, 200, Object.assign({ ok: true }, out));
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/sync/snapshot') {
    try {
      const deviceId = String(reqUrl.searchParams.get('deviceId') || '').trim().toUpperCase();
      const farmId = String(reqUrl.searchParams.get('farmId') || '').trim().toUpperCase();
      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const farm = registry.farms[farmId];
      if (!farm || !farm.devices || !farm.devices[deviceId]) {
        return sendJson(res, 403, { error: 'Phone is not joined to ' + farmId });
      }

      const snap = await withFarmDbLock(farmId, async db => {
        const latestSeq = await getLatestSeq(db);
        const rows = await dbAll(db, 'SELECT entity, rec_id, deleted, data_json, updated_at, updated_by, seq FROM records');
        return {
          latestSeq,
          records: rows.map(r => ({
            entity: r.entity,
            recId: r.rec_id,
            deleted: !!r.deleted,
            data: JSON.parse(r.data_json || '{}'),
            updatedAt: r.updated_at,
            updatedBy: r.updated_by || '',
            seq: r.seq
          }))
        };
      });

      farm.devices[deviceId].lastSyncAt = new Date().toISOString();
      farm.devices[deviceId].lastSeq = snap.latestSeq;
      scheduleSave();
      return sendJson(res, 200, { ok: true, farm: sanitizeFarmForClient(farm), latestSeq: snap.latestSeq, records: snap.records });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/sync/push') {
    try {
      const body = await readJsonBody(req);
      const deviceId = String(body.deviceId || '').trim().toUpperCase();
      const farmId = String(body.farmId || '').trim().toUpperCase();
      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const farm = registry.farms[farmId];
      if (!farm || !farm.devices || !farm.devices[deviceId]) {
        return sendJson(res, 403, { error: 'Phone is not joined to ' + farmId });
      }
      const staffLabel = String(body.label || farm.devices[deviceId].label || deviceId).slice(0, 32);
      farm.devices[deviceId].label = staffLabel;

      const out = await withFarmDbLock(farmId, db => applyOpsTransaction(db, deviceId, staffLabel, body.ops));
      farm.devices[deviceId].lastSyncAt = new Date().toISOString();
      farm.devices[deviceId].lastSeq = out.latestSeq;
      scheduleSave();

      return sendJson(res, 200, { ok: true, latestSeq: out.latestSeq, ackOpIds: out.ackOpIds });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/sync/pull') {
    try {
      const deviceId = String(reqUrl.searchParams.get('deviceId') || '').trim().toUpperCase();
      const farmId = String(reqUrl.searchParams.get('farmId') || '').trim().toUpperCase();
      const since = Math.max(0, parseInt(reqUrl.searchParams.get('since'), 10) || 0);
      const lic = await verifyAppDeviceLicense(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason || 'License invalid' });

      const farm = registry.farms[farmId];
      if (!farm || !farm.devices || !farm.devices[deviceId]) {
        return sendJson(res, 403, { error: 'Phone is not joined to ' + farmId });
      }

      const data = await withFarmDbLock(farmId, async db => {
        const latestSeq = await getLatestSeq(db);
        const rows = await dbAll(
          db,
          'SELECT seq, op_id, entity, rec_id, deleted, data_json, updated_at, updated_by, device_id FROM sync_log WHERE seq > ? ORDER BY seq ASC LIMIT 500',
          [since]
        );
        return {
          latestSeq,
          changes: rows.map(r => ({
            seq: r.seq,
            opId: r.op_id,
            entity: r.entity,
            recId: r.rec_id,
            deleted: !!r.deleted,
            data: JSON.parse(r.data_json || '{}'),
            updatedAt: r.updated_at,
            updatedBy: r.updated_by || '',
            deviceId: r.device_id
          }))
        };
      });

      farm.devices[deviceId].lastSyncAt = new Date().toISOString();
      farm.devices[deviceId].lastSeq = data.latestSeq;
      scheduleSave();
      return sendJson(res, 200, {
        ok: true,
        latestSeq: data.latestSeq,
        changes: data.changes,
        farm: sanitizeFarmForClient(farm)
      });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // ---------- ADMIN LOGIN / SESSION ----------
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
      return sendJson(res, 401, { error: 'Invalid credentials' });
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

  // ---------- ADMIN PORTAL ----------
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
        registry.licenseAuth = { username, password };
        writeRegistrySync(registry);
        return sendJson(res, 200, { ok: true, count: list.length });
      } catch (e) {
        return sendJson(res, 401, { error: 'License server rejected credentials (' + e.message + ')' });
      }
    }

    if (req.method === 'GET' && urlPath === '/api/admin/clients') {
      const licData = await fetchLicenseClients(req);
      return sendJson(res, 200, {
        ok: true,
        source: licData.source,
        warning: licData.warning,
        clients: licData.clients
      });
    }

    if (req.method === 'GET' && urlPath === '/api/admin/farms') {
      const farms = Object.values(registry.farms).map(sanitizeFarmForAdmin);
      return sendJson(res, 200, { ok: true, farms });
    }

    if (req.method === 'POST' && urlPath === '/api/admin/farms') {
      try {
        const body = await readJsonBody(req);
        const num = registry.seq.farmNum++;
        const farmId = 'FARM-' + num;
        const name = String(body.name || ('Farm Sector ' + num)).trim().slice(0, 60);
        const maxDevices = Math.max(1, Math.min(50, parseInt(body.maxDevices, 10) || 4));
        const clientName = String(body.clientName || '').trim().slice(0, 60);
        const assignedDeviceId = String(body.assignedDeviceId || '').trim().toUpperCase().slice(0, 24);
        registry.farms[farmId] = {
          farmId,
          name,
          joinPin: randomPin(),
          maxDevices,
          clientName,
          assignedDeviceId,
          devices: {},
          createdAt: new Date().toISOString()
        };
        writeRegistrySync(registry);
        await withFarmDbLock(farmId, async () => true);
        return sendJson(res, 200, { ok: true, farm: sanitizeFarmForAdmin(registry.farms[farmId]) });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    const delDevMatch = urlPath.match(/^\/api\/admin\/farms\/([A-Za-z0-9_-]+)\/devices\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'DELETE' && delDevMatch) {
      const fId = delDevMatch[1].toUpperCase();
      const dId = delDevMatch[2].toUpperCase();
      const farm = registry.farms[fId];
      if (!farm) return sendJson(res, 404, { error: 'Farm not found' });
      if (farm.devices) delete farm.devices[dId];
      writeRegistrySync(registry);
      return sendJson(res, 200, { ok: true });
    }

    const editFarmMatch = urlPath.match(/^\/api\/admin\/farms\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'PUT' && editFarmMatch) {
      try {
        const fId = editFarmMatch[1].toUpperCase();
        const farm = registry.farms[fId];
        if (!farm) return sendJson(res, 404, { error: 'Farm not found' });
        const body = await readJsonBody(req);
        if (body.name !== undefined && String(body.name).trim()) farm.name = String(body.name).trim().slice(0, 60);
        if (body.maxDevices !== undefined) farm.maxDevices = Math.max(1, Math.min(50, parseInt(body.maxDevices, 10) || farm.maxDevices || 4));
        if (body.joinPin !== undefined && String(body.joinPin).trim()) farm.joinPin = String(body.joinPin).trim().slice(0, 12);
        if (body.clientName !== undefined) farm.clientName = String(body.clientName || '').trim().slice(0, 60);
        if (body.assignedDeviceId !== undefined) farm.assignedDeviceId = String(body.assignedDeviceId || '').trim().toUpperCase().slice(0, 24);
        writeRegistrySync(registry);
        return sendJson(res, 200, { ok: true, farm: sanitizeFarmForAdmin(farm) });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    const delFarmMatch = urlPath.match(/^\/api\/admin\/farms\/([A-Za-z0-9_-]+)$/);
    if (req.method === 'DELETE' && delFarmMatch) {
      const fId = delFarmMatch[1].toUpperCase();
      if (!registry.farms[fId]) return sendJson(res, 404, { error: 'Farm not found' });
      delete registry.farms[fId];
      writeRegistrySync(registry);
      const entry = openFarmDbs.get(fId);
      if (entry) {
        openFarmDbs.delete(fId);
        try { await entry.queue; } catch (e) {}
        await new Promise(resolve => { try { entry.db.close(() => resolve()); } catch (e) { resolve(); } });
      }
      const dbPath = path.join(FARMS_DB_DIR, fId + '.sqlite');
      ['', '-wal', '-shm'].forEach(sfx => {
        try { if (fs.existsSync(dbPath + sfx)) fs.unlinkSync(dbPath + sfx); } catch (e) {}
      });
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('Farm Cloud Sync Server listening on http://' + HOST + ':' + PORT);
  console.log('Admin Console: http://127.0.0.1:' + PORT + '/admin');
  console.log('License Server Base:', LICENSE_BASE);
});
