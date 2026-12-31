const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createLicense } = require('./signer');

const PORT = parseInt(process.env.PORT, 10) || 4545;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';
const CHAT_SERVER_BASE = String(process.env.CHAT_SERVER_BASE || 'http://127.0.0.1:4550').replace(/\/+$/, '');
const CHAT_ADMIN_USER = process.env.CHAT_ADMIN_USER || ADMIN_USER;
const CHAT_ADMIN_PASS = process.env.CHAT_ADMIN_PASS || ADMIN_PASS;
const IOT_SERVER_BASE = String(process.env.IOT_SERVER_BASE || 'http://127.0.0.1:4560').replace(/\/+$/, '');
const IOT_ADMIN_USER = process.env.IOT_ADMIN_USER || ADMIN_USER;
const IOT_ADMIN_PASS = process.env.IOT_ADMIN_PASS || ADMIN_PASS;
const SYNC_SERVER_BASE = String(process.env.SYNC_SERVER_BASE || 'http://127.0.0.1:4570').replace(/\/+$/, '');
const SYNC_ADMIN_USER = process.env.SYNC_ADMIN_USER || ADMIN_USER;
const SYNC_ADMIN_PASS = process.env.SYNC_ADMIN_PASS || ADMIN_PASS;
const SESSION_COOKIE = 'farm_lic_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const sessions = new Map();
const CLIENTS_FILE = path.join(__dirname, 'clients.json');
const VERSION_FILE = path.join(__dirname, 'app-version.json');
const VERSION_HISTORY_FILE = path.join(__dirname, 'app-version-history.json');
const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
const ARCHIVE_DIR = path.join(DOWNLOADS_DIR, 'app-versions');
const DEFAULT_APK_FILENAME = 'app.apk';
const DEFAULT_APK_URL = 'https://license.bmaker.in/downloads/' + DEFAULT_APK_FILENAME;
const MAX_APK_BYTES = 100 * 1024 * 1024; // 100 MB
if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });

function getApkInfo() {
  const filePath = path.join(DOWNLOADS_DIR, DEFAULT_APK_FILENAME);
  if (!fs.existsSync(filePath)) {
    return { exists: false, filename: DEFAULT_APK_FILENAME, size: 0, updatedAt: null, url: DEFAULT_APK_URL };
  }
  const stat = fs.statSync(filePath);
  return {
    exists: true,
    filename: DEFAULT_APK_FILENAME,
    size: stat.size,
    updatedAt: stat.mtime.toISOString(),
    url: DEFAULT_APK_URL
  };
}

function loadVersionHistory() {
  try {
    if (fs.existsSync(VERSION_HISTORY_FILE)) {
      return JSON.parse(fs.readFileSync(VERSION_HISTORY_FILE, 'utf8'));
    }
  } catch (e) {}
  const cur = loadAppVersion();
  return cur && cur.updatedAt ? [cur] : [];
}

function loadAppVersion() {
  try {
    if (fs.existsSync(VERSION_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
      return {
        versionCode: parsed.versionCode || 1,
        versionName: parsed.versionName || '1.0',
        apkUrl: parsed.apkUrl || DEFAULT_APK_URL,
        notes: parsed.notes || '',
        forceUpdate: !!parsed.forceUpdate,
        updatedAt: parsed.updatedAt || null
      };
    }
  } catch (e) {}
  return { versionCode: 1, versionName: '1.0', apkUrl: DEFAULT_APK_URL, notes: '', forceUpdate: false };
}

function sanitizeNotesHtml(input) {
  const allowed = new Set(['b', 'strong', 'i', 'em', 'u', 'br', 'p', 'div', 'ul', 'ol', 'li', 'h3', 'h4', 'span']);
  let s = String(input || '').trim();
  // Remove script/style blocks completely
  s = s.replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  // Keep only allowlisted tags with NO attributes
  s = s.replace(/<\s*(\/?)\s*([a-z0-9]+)(?:\s[^>]*)?(\/?)\s*>/gi, function (match, slash, tag, selfClose) {
    const t = tag.toLowerCase();
    if (!allowed.has(t)) return '';
    if (t === 'br') return '<br>';
    return '<' + (slash ? '/' : '') + t + '>';
  });
  return s.trim();
}

function saveAppVersion(v) {
  const rec = {
    versionCode: Math.max(1, parseInt(v.versionCode, 10) || 1),
    versionName: String(v.versionName || '1.0').trim(),
    apkUrl: String(v.apkUrl || DEFAULT_APK_URL).trim() || DEFAULT_APK_URL,
    notes: sanitizeNotesHtml(v.notes),
    forceUpdate: !!v.forceUpdate,
    updatedAt: new Date().toISOString()
  };
  const hist = loadVersionHistory();
  fs.writeFileSync(VERSION_FILE, JSON.stringify(rec, null, 2), 'utf8');
  hist.unshift(rec);
  fs.writeFileSync(VERSION_HISTORY_FILE, JSON.stringify(hist, null, 2), 'utf8');
  return rec;
}

function deleteVersionHistoryEntry(idx) {
  const hist = loadVersionHistory();
  if (!Number.isInteger(idx) || idx < 0 || idx >= hist.length) {
    return null;
  }
  hist.splice(idx, 1);
  fs.writeFileSync(VERSION_HISTORY_FILE, JSON.stringify(hist, null, 2), 'utf8');
  return hist;
}

function safeEq(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      out[k] = v;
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

function isAuthenticated(req) {
  if (getValidSessionToken(req)) return true;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const user = sep >= 0 ? decoded.slice(0, sep) : '';
    const pass = sep >= 0 ? decoded.slice(sep + 1) : '';
    if (safeEq(user, ADMIN_USER) && safeEq(pass, ADMIN_PASS)) return true;
  }
  return false;
}

function requireAdminAuth(req, res, urlPath) {
  if (isAuthenticated(req)) return true;
  if (urlPath === '/' || urlPath === '/index.html') {
    res.writeHead(302, { Location: '/login' });
    res.end();
    return false;
  }
  res.writeHead(401, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Authentication required' }));
  return false;
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#0b3a75"/>
  <path d="M18 28C11 26 8 20 11 14C14 10 19 13 17 18C20 17 22 20 20 24" fill="none" stroke="#ff7a45" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M46 28C53 26 56 20 53 14C50 10 45 13 47 18C44 17 42 20 44 24" fill="none" stroke="#ff7a45" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M17 34L8 37M18 40L9 45M21 45L14 52" fill="none" stroke="#fa541c" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M47 34L56 37M46 40L55 45M43 45L50 52" fill="none" stroke="#fa541c" stroke-width="3.5" stroke-linecap="round"/>
  <ellipse cx="32" cy="36" rx="16" ry="12" fill="#ff5722"/>
  <ellipse cx="32" cy="33" rx="12" ry="7" fill="#ff8a50" opacity="0.5"/>
  <circle cx="26" cy="24" r="3.2" fill="#0b1f3a"/>
  <circle cx="38" cy="24" r="3.2" fill="#0b1f3a"/>
  <circle cx="25.2" cy="23.2" r="1.1" fill="#ffffff"/>
  <circle cx="37.2" cy="23.2" r="1.1" fill="#ffffff"/>
</svg>`;

const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign In · Farm License Admin</title>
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
      <div class="brand-icon">🦀</div>
      <div>
        <h1>Farm License Admin</h1>
        <p>Sign in to manage licenses &amp; releases</p>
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

function loadClients() {
  try {
    if (fs.existsSync(CLIENTS_FILE)) {
      return JSON.parse(fs.readFileSync(CLIENTS_FILE, 'utf8'));
    }
  } catch (e) {}
  return [];
}

function saveClientRecord(result, extraFields) {
  const list = loadClients();
  const p = result.payload;
  const targetId = String(p.d || '').toUpperCase();
  const idx = list.findIndex(x => String(x.deviceId || '').toUpperCase() === targetId);
  const prev = idx >= 0 ? list[idx] : null;
  const extra = extraFields || {};
  const rec = {
    client: p.c,
    deviceId: p.d,
    expiresAt: p.e,
    blocked: !!p.b,
    code: result.code,
    appVersion: extra.appVersion !== undefined ? extra.appVersion : (prev && prev.appVersion ? prev.appVersion : undefined),
    appVersionCode: extra.appVersionCode !== undefined ? extra.appVersionCode : (prev && prev.appVersionCode ? prev.appVersionCode : undefined),
    lastSeenAt: extra.lastSeenAt !== undefined ? extra.lastSeenAt : (prev && prev.lastSeenAt ? prev.lastSeenAt : undefined),
    updatedAt: new Date().toISOString()
  };
  if (idx >= 0) list[idx] = rec;
  else list.unshift(rec);
  fs.writeFileSync(CLIENTS_FILE, JSON.stringify(list, null, 2), 'utf8');
  return list;
}

function recordClientPing(deviceId, rawVer, rawVerCode) {
  const list = loadClients();
  const targetId = String(deviceId || '').toUpperCase();
  const idx = list.findIndex(x => String(x.deviceId || '').toUpperCase() === targetId);
  if (idx < 0) return;

  const rec = list[idx];
  const ver = String(rawVer || '').trim().slice(0, 24);
  const parsedCode = parseInt(rawVerCode, 10);
  const verCode = !isNaN(parsedCode) && parsedCode > 0 ? parsedCode : null;
  const nowIso = new Date().toISOString();
  const prevSeenMs = rec.lastSeenAt ? Date.parse(rec.lastSeenAt) : 0;
  const seenStale = !prevSeenMs || isNaN(prevSeenMs) || (Date.now() - prevSeenMs >= 5 * 60 * 1000);

  let changed = false;
  if (ver && rec.appVersion !== ver) {
    rec.appVersion = ver;
    changed = true;
  }
  if (verCode && rec.appVersionCode !== verCode) {
    rec.appVersionCode = verCode;
    changed = true;
  }
  if (changed || seenStale) {
    rec.lastSeenAt = nowIso;
    fs.writeFileSync(CLIENTS_FILE, JSON.stringify(list, null, 2), 'utf8');
  }
}

const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Farm License Admin</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="alternate icon" href="/favicon.svg">
  <style>
    :root {
      --bg: #f1f5f9;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --sidebar: #0f172a;
      --sidebar-hover: #1e293b;
      --sidebar-active: #0284c7;
      --text: #0f172a;
      --muted: #64748b;
      --border: #e2e8f0;
      --primary: #0284c7;
      --primary-hover: #0369a1;
      --ok: #16a34a;
      --ok-bg: #dcfce7;
      --ok-text: #166534;
      --danger: #dc2626;
      --danger-hover: #b91c1c;
      --danger-bg: #fee2e2;
      --danger-text: #991b1b;
      --warn-bg: #fef3c7;
      --warn-text: #92400e;
      --radius: 14px;
      --shadow: 0 1px 3px rgba(15,23,42,.06), 0 8px 24px rgba(15,23,42,.04);
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); -webkit-font-smoothing: antialiased; }
    .app { display: flex; min-height: 100vh; }

    /* Sidebar */
    .sidebar {
      width: 248px; flex-shrink: 0; background: var(--sidebar); color: #e2e8f0;
      display: flex; flex-direction: column; position: fixed; inset: 0 auto 0 0; z-index: 40;
      transition: transform .22s ease;
    }
    .brand {
      display: flex; align-items: center; gap: 12px; padding: 22px 20px 18px;
      border-bottom: 1px solid rgba(255,255,255,.08);
    }
    .brand-icon {
      width: 40px; height: 40px; border-radius: 11px;
      background: linear-gradient(135deg, #0284c7, #0b3a75);
      display: flex; align-items: center; justify-content: center; font-size: 20px;
      box-shadow: 0 4px 12px rgba(2,132,199,.35);
    }
    .brand-text strong { display: block; font-size: 15px; color: #fff; letter-spacing: -.01em; }
    .brand-text span { font-size: 11px; color: #94a3b8; }

    .nav { padding: 14px 12px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
    .nav-label {
      font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em;
      color: #64748b; padding: 10px 12px 6px;
    }
    .nav-btn {
      display: flex; align-items: center; gap: 11px; width: 100%; text-align: left;
      background: transparent; border: 0; color: #cbd5e1; padding: 10px 12px;
      border-radius: 10px; font-size: 13.5px; font-weight: 600; cursor: pointer;
      transition: background .15s, color .15s;
    }
    .nav-btn:hover { background: var(--sidebar-hover); color: #fff; }
    .nav-btn.active { background: var(--sidebar-active); color: #fff; box-shadow: 0 4px 12px rgba(2,132,199,.3); }
    .nav-btn .ico { width: 18px; text-align: center; font-size: 15px; }
    .nav-badge {
      margin-left: auto; background: rgba(255,255,255,.14); color: #fff;
      font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
    }
    .nav-btn.active .nav-badge { background: rgba(255,255,255,.25); }

    .sidebar-foot {
      padding: 14px 16px; border-top: 1px solid rgba(255,255,255,.08); font-size: 12px; color: #94a3b8;
    }
    .status-dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%;
      background: #22c55e; margin-right: 7px; box-shadow: 0 0 0 3px rgba(34,197,94,.2);
    }
    .host-line { margin-top: 4px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #64748b; word-break: break-all; }

    /* Backdrop for mobile sidebar */
    .backdrop { display: none; position: fixed; inset: 0; background: rgba(15,23,42,.5); z-index: 30; }

    /* Main content */
    .main { flex: 1; margin-left: 248px; display: flex; flex-direction: column; min-width: 0; }
    .topbar {
      background: var(--surface); border-bottom: 1px solid var(--border);
      padding: 16px 28px; display: flex; align-items: center; justify-content: space-between; gap: 16px;
      position: sticky; top: 0; z-index: 20;
    }
    .topbar-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
    .menu-btn {
      display: none; background: var(--surface-alt); border: 1px solid var(--border);
      color: var(--text); width: 38px; height: 38px; border-radius: 10px; font-size: 18px;
      cursor: pointer; align-items: center; justify-content: center;
    }
    .topbar h1 { margin: 0; font-size: 19px; letter-spacing: -.015em; }
    .topbar p { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); }
    .topbar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

    .content { padding: 24px 28px 40px; max-width: 1160px; width: 100%; }
    .view { display: none; flex-direction: column; gap: 20px; }
    .view.active { display: flex; }

    /* KPI grid */
    .kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
    .kpi {
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 18px 20px; box-shadow: var(--shadow); display: flex; flex-direction: column; gap: 6px;
    }
    .kpi-top { display: flex; align-items: center; justify-content: space-between; }
    .kpi-label { font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
    .kpi-ico {
      width: 32px; height: 32px; border-radius: 9px; display: flex; align-items: center; justify-content: center;
      font-size: 15px; background: var(--surface-alt);
    }
    .kpi-val { font-size: 28px; font-weight: 800; letter-spacing: -.02em; }
    .kpi-sub { font-size: 12px; color: var(--muted); }
    .kpi.ok .kpi-ico { background: var(--ok-bg); color: var(--ok-text); }
    .kpi.blk .kpi-ico { background: var(--danger-bg); color: var(--danger-text); }
    .kpi.ver .kpi-ico { background: #e0f2fe; color: #0369a1; }

    /* Cards & grids */
    .grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 20px; align-items: start; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
      padding: 22px 24px; box-shadow: var(--shadow);
    }
    .card-head {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      margin-bottom: 16px; flex-wrap: wrap;
    }
    .card-head h2 { margin: 0; font-size: 16px; letter-spacing: -.01em; }
    .card-head p { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); }
    .card-sub { margin: 0 0 14px; font-size: 12.5px; color: var(--muted); }

    /* Forms */
    .field { margin-bottom: 14px; }
    .field:last-child { margin-bottom: 0; }
    label { display: block; font-size: 12px; font-weight: 700; margin-bottom: 5px; color: #334155; }
    input[type=text], input[type=search], input[type=number], input[type=date], input[type=datetime-local], select {
      width: 100%; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 10px;
      font-size: 13.5px; color: var(--text); background: #fff; outline: none;
      transition: border-color .15s, box-shadow .15s; font-family: inherit;
    }
    input[type=text]:focus, input[type=search]:focus, input[type=number]:focus, input[type=date]:focus, input[type=datetime-local]:focus, select:focus {
      border-color: var(--primary); box-shadow: 0 0 0 3px rgba(2,132,199,.15);
    }
    .dt-grid { display: grid; grid-template-columns: 1.35fr 1fr; gap: 10px; align-items: end; }
    .time-pick { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
    .time-pick select { padding: 10px 6px; text-align: center; font-weight: 600; cursor: pointer; }
    .sub-lbl { display: block; font-size: 11px; font-weight: 600; color: var(--muted); margin-bottom: 4px; }
    .exp-preview {
      margin-top: 8px; padding: 8px 11px; border-radius: 9px;
      background: #f0f9ff; border: 1px solid #bae6fd; color: #0369a1;
      font-size: 12.5px; font-weight: 700;
    }
    .preset-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .preset-btn {
      background: var(--surface-alt); border: 1px solid var(--border); color: #334155;
      padding: 5px 10px; border-radius: 8px; font-size: 11.5px; font-weight: 600; cursor: pointer;
      transition: background .15s, border-color .15s, color .15s;
    }
    .preset-btn:hover { background: #e0f2fe; border-color: #7dd3fc; color: #0369a1; }
    .field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .check-row {
      display: flex; align-items: center; gap: 8px; cursor: pointer;
      font-size: 13px; font-weight: 600; color: #334155; margin: 4px 0 0;
    }
    .check-row input { width: 16px; height: 16px; accent-color: var(--primary); cursor: pointer; }
    .hint { font-size: 11.5px; color: var(--muted); margin-top: 5px; }

    /* Buttons */
    .btn-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 16px; }
    button.btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      background: var(--primary); color: #fff; border: 0; padding: 10px 16px;
      border-radius: 10px; font-weight: 700; cursor: pointer; font-size: 13px;
      transition: background .15s, transform .05s;
    }
    button.btn:hover { background: var(--primary-hover); }
    button.btn:active { transform: translateY(1px); }
    button.btn.danger { background: var(--danger); }
    button.btn.danger:hover { background: var(--danger-hover); }
    button.btn.ghost { background: var(--surface-alt); color: var(--text); border: 1px solid var(--border); }
    button.btn.ghost:hover { background: #e2e8f0; }
    button.btn.sm { padding: 6px 10px; font-size: 12px; border-radius: 8px; }

    /* Output panel */
    .out-empty {
      border: 1px dashed #cbd5e1; border-radius: 12px; padding: 36px 20px; text-align: center;
      color: var(--muted); font-size: 13px; background: var(--surface-alt);
    }
    .out-box { display: flex; flex-direction: column; gap: 12px; }
    .out-meta {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      background: var(--surface-alt); border: 1px solid var(--border); border-radius: 10px;
      padding: 12px 14px; font-size: 13px; flex-wrap: wrap;
    }
    pre.code-out {
      background: #0f172a; color: #e2e8f0; padding: 14px; border-radius: 10px;
      white-space: pre-wrap; word-break: break-all; font-size: 11.5px; margin: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; max-height: 220px; overflow: auto;
    }

    /* Tables & toolbar */
    .toolbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .toolbar input[type=text], .toolbar input[type=search] { width: 240px; padding: 8px 12px; font-size: 13px; }
    .toolbar select { width: auto; min-width: 130px; padding: 8px 10px; font-size: 13px; }
    #iot-clients-view, #iot-detail-view { display: flex; flex-direction: column; gap: 20px; }
    .iot-add-grid { display: grid; grid-template-columns: 2fr 1fr; gap: 10px; align-items: end; margin-bottom: 12px; }
    .sync-add-grid { display: grid; grid-template-columns: 2fr 2fr 1fr; gap: 10px; align-items: end; }
    .mod-checks { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .mod-chk {
      display: inline-flex; align-items: center; gap: 5px; padding: 5px 10px;
      border: 1px solid var(--border); border-radius: 999px; font-size: 12px;
      font-weight: 600; cursor: pointer; background: var(--surface-alt); margin: 0;
    }
    .mod-chk input { margin: 0; width: auto; }
    [hidden] { display: none !important; }
    .table-wrap { width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; min-width: 580px; }
    th, td { text-align: left; padding: 12px 10px; border-bottom: 1px solid var(--border); vertical-align: middle; }
    th {
      font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em;
      color: var(--muted); background: var(--surface-alt);
    }
    tbody tr:hover td { background: #f8fafc; }
    tbody tr:last-child td { border-bottom: 0; }
    code.dev {
      background: #f1f5f9; color: #0f172a; padding: 3px 7px; border-radius: 6px;
      font-size: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .actions-cell { display: flex; gap: 6px; flex-wrap: wrap; }

    /* Pills */
    .pill {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; white-space: nowrap;
    }
    .pill.ok { background: var(--ok-bg); color: var(--ok-text); }
    .pill.blk { background: var(--danger-bg); color: var(--danger-text); }
    .pill.info { background: #e0f2fe; color: #0369a1; }
    .pill.warn, .pill.exp { background: var(--warn-bg); color: var(--warn-text); }
    .pill.muted, .pill.off { background: #f1f5f9; color: #64748b; border: 1px solid #e2e8f0; }
    .ver-meta { font-size: 11px; color: var(--muted); margin-top: 3px; }

    /* Version preview card */
    .preview-card {
      background: linear-gradient(135deg, #0f172a, #1e293b); color: #fff;
      border-radius: 14px; padding: 20px; display: flex; flex-direction: column; gap: 10px;
    }
    .preview-label { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: #38bdf8; }
    .preview-ver { font-size: 24px; font-weight: 800; letter-spacing: -.02em; }
    .preview-notes { font-size: 13px; color: #cbd5e1; margin: 0; line-height: 1.45; }
    .preview-url {
      font-size: 11.5px; color: #94a3b8; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      word-break: break-all; background: rgba(255,255,255,.06); padding: 8px 10px; border-radius: 8px;
    }
    .quick-grid { display: flex; gap: 10px; flex-wrap: wrap; }
    .empty-state { padding: 28px 16px; text-align: center; color: var(--muted); font-size: 13px; }
    .pager {
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); flex-wrap: wrap;
    }
    .pager-info { font-size: 12.5px; color: var(--muted); font-weight: 600; }
    .pager-btns { display: flex; align-items: center; gap: 8px; }
    .apk-upload-box {
      background: var(--surface-alt); border: 1px dashed #94a3b8; border-radius: 12px;
      padding: 14px; margin-bottom: 14px;
    }
    .apk-upload-row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin-top: 8px; }
    .apk-upload-row input[type=file] { flex: 1; min-width: 180px; font-size: 12.5px; }
    .apk-meta { font-size: 12px; color: var(--muted); margin-top: 6px; }
    .apk-prog-wrap { height: 7px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin-top: 10px; }
    .apk-prog-bar { height: 100%; width: 0%; background: var(--primary); transition: width .12s linear; }
    .rte-wrap { border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; background: #fff; }
    .rte-wrap:focus-within { border-color: var(--primary); box-shadow: 0 0 0 3px rgba(2,132,199,.15); }
    .rte-bar {
      display: flex; gap: 4px; flex-wrap: wrap; padding: 6px 8px;
      background: var(--surface-alt); border-bottom: 1px solid var(--border);
    }
    .rte-btn {
      background: #fff; border: 1px solid var(--border); color: var(--text);
      min-width: 30px; height: 28px; padding: 0 8px; border-radius: 7px;
      font-size: 12.5px; font-weight: 700; cursor: pointer;
    }
    .rte-btn:hover { background: #e0f2fe; border-color: #7dd3fc; color: #0369a1; }
    .rte-editor {
      min-height: 110px; max-height: 240px; overflow-y: auto; padding: 10px 12px;
      font-size: 13.5px; line-height: 1.5; outline: none; color: var(--text);
    }
    .rte-editor:empty::before { content: attr(data-placeholder); color: #94a3b8; pointer-events: none; }
    .rte-editor ul, .rte-editor ol, .rich-notes ul, .rich-notes ol { margin: 6px 0; padding-left: 20px; }
    .rte-editor h3, .rte-editor h4, .rich-notes h3, .rich-notes h4 { margin: 6px 0 4px; font-size: 14px; font-weight: 800; }
    .rte-editor p, .rich-notes p { margin: 4px 0; }
    button.btn:disabled { opacity: .45; cursor: not-allowed; }

    /* Toast */
    #toast {
      position: fixed; right: 24px; bottom: 24px; z-index: 60;
      background: #0f172a; color: #fff; padding: 12px 18px; border-radius: 11px;
      font-size: 13px; font-weight: 600; box-shadow: 0 12px 32px rgba(15,23,42,.25);
      opacity: 0; transform: translateY(12px); pointer-events: none;
      transition: opacity .2s ease, transform .2s ease;
    }
    #toast.show { opacity: 1; transform: translateY(0); }
    #toast.ok { background: #166534; }
    #toast.err { background: #991b1b; }

    /* Modal */
    .modal-bg {
      position: fixed; inset: 0; z-index: 50; background: rgba(15,23,42,.55);
      display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .modal-bg[hidden] { display: none; }
    .modal-card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 16px;
      padding: 22px 24px; width: 100%; max-width: 480px; box-shadow: 0 24px 64px rgba(15,23,42,.25);
    }
    .modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
    .modal-head h3 { margin: 0; font-size: 16px; }
    .modal-head p { margin: 3px 0 0; font-size: 12.5px; color: var(--muted); }
    .modal-close {
      background: var(--surface-alt); border: 1px solid var(--border); color: var(--text);
      width: 32px; height: 32px; border-radius: 8px; cursor: pointer; font-size: 15px;
    }
    .modal-close:hover { background: #e2e8f0; }

    /* Responsive */
    @media (max-width: 980px) {
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-2 { grid-template-columns: 1fr; }
    }
    @media (max-width: 768px) {
      .sidebar { transform: translateX(-100%); }
      .sidebar.open { transform: translateX(0); }
      .backdrop.open { display: block; }
      .main { margin-left: 0; }
      .menu-btn { display: inline-flex; }
      .topbar { padding: 14px 16px; }
      .content { padding: 16px 16px 32px; }
      .toolbar input[type=text], .toolbar input[type=search] { width: 100%; }
      .field-row, .dt-grid, .iot-add-grid, .sync-add-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="app">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-icon">🦀</div>
        <div class="brand-text">
          <strong>Farm License</strong>
          <span>Admin Console</span>
        </div>
      </div>

      <nav class="nav">
        <div class="nav-label">Menu</div>
        <button class="nav-btn active" data-view="dashboard" onclick="switchView('dashboard')">
          <span class="ico">📊</span><span>Dashboard</span>
        </button>
        <button class="nav-btn" data-view="clients" onclick="switchView('clients')">
          <span class="ico">👥</span><span>Clients</span>
          <span class="nav-badge" id="nav-clients-count">0</span>
        </button>
        <button class="nav-btn" data-view="updates" onclick="switchView('updates')">
          <span class="ico">🚀</span><span>App Updates</span>
        </button>
        <button class="nav-btn" data-view="chat" onclick="switchView('chat')">
          <span class="ico">💬</span><span>Chat Control</span>
        </button>
        <button class="nav-btn" data-view="iot" onclick="switchView('iot')">
          <span class="ico">🔌</span><span>IoT Controllers</span>
        </button>
        <button class="nav-btn" data-view="sync" onclick="switchView('sync')">
          <span class="ico">☁️</span><span>Cloud Team Sync</span>
        </button>
      </nav>

      <div class="sidebar-foot">
        <div><span class="status-dot"></span>Server Online</div>
        <div class="host-line" id="host-label">127.0.0.1:4545</div>
        <button class="nav-btn" style="margin-top:10px;padding:8px 10px;background:rgba(255,255,255,.06);color:#fca5a5" onclick="logout()">
          <span class="ico">🚪</span><span>Sign Out</span>
        </button>
      </div>
    </aside>

    <div class="backdrop" id="backdrop" onclick="toggleSidebar(false)"></div>

    <div class="main">
      <header class="topbar">
        <div class="topbar-left">
          <button class="menu-btn" onclick="toggleSidebar()" aria-label="Menu">☰</button>
          <div>
            <h1 id="page-title">Dashboard</h1>
            <p id="page-sub">Overview of client licenses and app releases.</p>
          </div>
        </div>
        <div class="topbar-actions">
          <button class="btn ghost sm" onclick="refreshAll()">↻ Refresh</button>
          <button class="btn sm" onclick="openGenerateModal()">+ Generate License</button>
        </div>
      </header>

      <main class="content">
        <!-- Dashboard View -->
        <section class="view active" id="view-dashboard">
          <div class="kpi-grid">
            <div class="kpi">
              <div class="kpi-top"><span class="kpi-label">Total Clients</span><span class="kpi-ico">👥</span></div>
              <div class="kpi-val" id="kpi-total">0</div>
              <div class="kpi-sub">Registered devices</div>
            </div>
            <div class="kpi ok">
              <div class="kpi-top"><span class="kpi-label">Active</span><span class="kpi-ico">✓</span></div>
              <div class="kpi-val" id="kpi-active">0</div>
              <div class="kpi-sub">Currently enabled</div>
            </div>
            <div class="kpi blk">
              <div class="kpi-top"><span class="kpi-label">Blocked</span><span class="kpi-ico">⛔</span></div>
              <div class="kpi-val" id="kpi-blocked">0</div>
              <div class="kpi-sub">Access suspended</div>
            </div>
            <div class="kpi ver">
              <div class="kpi-top"><span class="kpi-label">App Version</span><span class="kpi-ico">📦</span></div>
              <div class="kpi-val" id="kpi-ver">–</div>
              <div class="kpi-sub" id="kpi-ver-sub">Version code –</div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Quick Actions</h2>
                <p>Common licensing and release tasks.</p>
              </div>
            </div>
            <div class="quick-grid">
              <button class="btn" onclick="openGenerateModal()">🔑 Generate License</button>
              <button class="btn ghost" onclick="switchView('clients')">👥 Manage Clients</button>
              <button class="btn ghost" onclick="switchView('updates')">🚀 Broadcast Update</button>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Recent Clients</h2>
                <p>Latest license updates across registered devices.</p>
              </div>
              <div class="toolbar">
                <button class="btn sm" onclick="openGenerateModal()">+ Generate License</button>
                <button class="btn ghost sm" onclick="switchView('clients')">View all →</button>
              </div>
            </div>
            <div id="recent-clients-wrap" class="table-wrap"><div class="empty-state">Loading...</div></div>
            <div id="recent-clients-pager" class="pager" hidden>
              <span class="pager-info" id="rc-pager-info">Page 1 of 1</span>
              <div class="pager-btns">
                <button class="btn ghost sm" id="rc-prev" onclick="changeRcPage(-1)">← Previous</button>
                <button class="btn ghost sm" id="rc-next" onclick="changeRcPage(1)">Next →</button>
              </div>
            </div>
          </div>
        </section>

        <!-- Clients View -->
        <section class="view" id="view-clients">
          <div class="card">
            <div class="card-head">
              <div>
                <h2>Saved Clients</h2>
                <p>Renew, block, or copy license codes for any registered device.</p>
              </div>
              <div class="toolbar">
                <input id="client-search" type="text" placeholder="Search name or device ID..." autocomplete="off" oninput="clPage=1;renderClients()">
                <select id="client-filter" onchange="clPage=1;renderClients()">
                  <option value="all">All Status</option>
                  <option value="active">Active Only</option>
                  <option value="blocked">Blocked Only</option>
                </select>
                <button class="btn sm" onclick="openGenerateModal()">+ Generate License</button>
              </div>
            </div>
            <div id="clients-wrap" class="table-wrap"><div class="empty-state">Loading...</div></div>
            <div id="clients-pager" class="pager" hidden>
              <span class="pager-info" id="cl-pager-info">Page 1 of 1</span>
              <div class="pager-btns">
                <button class="btn ghost sm" id="cl-prev" onclick="changeClPage(-1)">← Previous</button>
                <button class="btn ghost sm" id="cl-next" onclick="changeClPage(1)">Next →</button>
              </div>
            </div>
          </div>
        </section>

        <!-- App Updates View -->
        <section class="view" id="view-updates">
          <div class="grid-2">
            <div class="card">
              <div class="card-head">
                <div>
                  <h2>App Update Broadcast</h2>
                  <p>Clients on an older version code will receive an in-app update prompt.</p>
                </div>
              </div>
              <div class="field-row">
                <div class="field">
                  <label for="uv-code">Version Code</label>
                  <input id="uv-code" type="number" min="1" value="1">
                </div>
                <div class="field">
                  <label for="uv-name">Version Name</label>
                  <input id="uv-name" type="text" placeholder="e.g. 1.2">
                </div>
              </div>
              <div class="field">
                <label>Upload APK File (saved as <code>app.apk</code>)</label>
                <div class="apk-upload-box">
                  <div class="apk-upload-row">
                    <input id="uv-apk-file" type="file" accept=".apk">
                    <button type="button" class="btn sm" id="uv-upload-btn" onclick="uploadApk()">↑ Upload APK</button>
                  </div>
                  <div class="apk-prog-wrap" id="uv-prog-wrap" hidden><div class="apk-prog-bar" id="uv-prog-bar"></div></div>
                  <div class="apk-meta" id="uv-apk-info">Checking uploaded APK...</div>
                </div>
              </div>
              <div class="field">
                <label for="uv-url">APK Download URL</label>
                <input id="uv-url" type="text" value="https://license.bmaker.in/downloads/app.apk" placeholder="https://license.bmaker.in/downloads/app.apk">
                <div class="hint">Defaults to <code>https://license.bmaker.in/downloads/app.apk</code>.</div>
              </div>
              <div class="field">
                <label>Release Notes</label>
                <div class="rte-wrap">
                  <div class="rte-bar" role="toolbar" aria-label="Release notes formatting">
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('bold')" title="Bold"><b>B</b></button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('italic')" title="Italic"><i>I</i></button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('underline')" title="Underline"><u>U</u></button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('insertUnorderedList')" title="Bullet list">• List</button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('insertOrderedList')" title="Numbered list">1. List</button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteBlock('h3')" title="Heading">H3</button>
                    <button type="button" class="rte-btn" onmousedown="event.preventDefault()" onclick="rteCmd('removeFormat')" title="Clear formatting">Clear</button>
                  </div>
                  <div id="uv-notes-editor" class="rte-editor" contenteditable="true" data-placeholder="Write release notes with bold, bullets, headings..." oninput="livePreviewNotes()"></div>
                </div>
                <div class="hint">Formatting (bold, italic, underline, lists, headings) will appear the same way inside the mobile app update popup.</div>
              </div>
              <label class="check-row">
                <input id="uv-force" type="checkbox"> Force update (hide "Later" button)
              </label>
              <div class="btn-row">
                <button class="btn" onclick="saveVersion()">Save Update Info</button>
              </div>
            </div>

            <div class="card">
              <div class="card-head">
                <div>
                  <h2>Live Release Summary</h2>
                  <p>Served publicly at <code>/app-version.json</code></p>
                </div>
              </div>
              <div class="preview-card">
                <div class="preview-label">Currently Broadcasted</div>
                <div class="preview-ver" id="pv-ver">v1.0 (Code 1)</div>
                <div><span class="pill info" id="pv-force">Optional Update</span></div>
                <div class="preview-notes rich-notes" id="pv-notes">No release notes specified.</div>
                <div class="preview-url" id="pv-url">No APK URL configured</div>
              </div>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Version History</h2>
                <p>Persisted log of every saved release version code.</p>
              </div>
            </div>
            <div id="uv-history-wrap" class="table-wrap"><div class="empty-state">Loading...</div></div>
            <div id="uv-history-pager" class="pager" hidden>
              <span class="pager-info" id="vh-pager-info">Page 1 of 1</span>
              <div class="pager-btns">
                <button class="btn ghost sm" id="vh-prev" onclick="changeVhPage(-1)">← Previous</button>
                <button class="btn ghost sm" id="vh-next" onclick="changeVhPage(1)">Next →</button>
              </div>
            </div>
          </div>
        </section>

        <!-- CHAT CONTROL VIEW -->
        <section class="view" id="view-chat">
          <div class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));margin-bottom:18px">
            <div class="kpi">
              <div class="kpi-label">Community Messages</div>
              <div class="kpi-val" id="chat-kpi-comm">–</div>
              <div class="kpi-sub">Public messages stored</div>
            </div>
            <div class="kpi">
              <div class="kpi-label">Personal DMs</div>
              <div class="kpi-val" id="chat-kpi-dm">–</div>
              <div class="kpi-sub">Private messages stored</div>
            </div>
            <div class="kpi">
              <div class="kpi-label">Chat Members</div>
              <div class="kpi-val" id="chat-kpi-members">–</div>
              <div class="kpi-sub">Registered nicknames</div>
            </div>
          </div>

          <div class="card" style="margin-bottom:18px">
            <div class="card-head">
              <div>
                <h2>Community Chat Messages</h2>
                <p>Latest public messages from <code>farm-chat-server</code>. Delete spam or clear all.</p>
              </div>
              <div class="btn-row" style="margin:0">
                <button class="btn ghost sm" onclick="loadChatOverview()">↻ Refresh</button>
                <button class="btn danger sm" onclick="clearChatCommunity()">Clear All Community</button>
                <button class="btn danger sm" onclick="clearChatDms()">Clear All DMs</button>
              </div>
            </div>
            <div id="chat-msg-wrap" class="table-wrap"><div class="empty-state">Loading chat data...</div></div>
            <div id="chat-msg-pager" class="pager" hidden>
              <span class="pager-info" id="cm-pager-info">Page 1 of 1</span>
              <div class="pager-btns">
                <button class="btn ghost sm" id="cm-prev" onclick="changeCmPage(-1)">← Previous</button>
                <button class="btn ghost sm" id="cm-next" onclick="changeCmPage(1)">Next →</button>
              </div>
            </div>
          </div>

          <div class="card" style="margin-bottom:18px">
            <div class="card-head">
              <div>
                <h2>Reported Chat Content</h2>
                <p>User-submitted reports for abusive messages or users. Mute user, delete message, or dismiss.</p>
              </div>
            </div>
            <div id="chat-rep-wrap" class="table-wrap"><div class="empty-state">No reports yet.</div></div>
          </div>

          <div class="card">
            <div class="card-head">
              <div>
                <h2>Chat Members</h2>
                <p>Mute or unmute any device from posting in Community or Personal Chat.</p>
              </div>
            </div>
            <div id="chat-mem-wrap" class="table-wrap"><div class="empty-state">Loading members...</div></div>
            <div id="chat-mem-pager" class="pager" hidden>
              <span class="pager-info" id="cu-pager-info">Page 1 of 1</span>
              <div class="pager-btns">
                <button class="btn ghost sm" id="cu-prev" onclick="changeCuPage(-1)">← Previous</button>
                <button class="btn ghost sm" id="cu-next" onclick="changeCuPage(1)">Next →</button>
              </div>
            </div>
          </div>
        </section>

        <!-- IoT Controllers View -->
        <section class="view" id="view-iot">
          <div id="iot-clients-view">
            <div class="kpi-grid">
              <div class="kpi"><div class="kpi-top"><span class="kpi-label">Licensed Clients</span><span class="kpi-ico">👥</span></div><div class="kpi-val" id="iot-k-clients">0</div><div class="kpi-sub">Registered farms</div></div>
              <div class="kpi ok"><div class="kpi-top"><span class="kpi-label">Controllers</span><span class="kpi-ico">🔌</span></div><div class="kpi-val" id="iot-k-devs">0</div><div class="kpi-sub">ESP32 units</div></div>
              <div class="kpi ok"><div class="kpi-top"><span class="kpi-label">Online Now</span><span class="kpi-ico">🟢</span></div><div class="kpi-val" id="iot-k-on">0</div><div class="kpi-sub">Reporting telemetry</div></div>
              <div class="kpi"><div class="kpi-top"><span class="kpi-label">Unassigned</span><span class="kpi-ico">📦</span></div><div class="kpi-val" id="iot-k-un">0</div><div class="kpi-sub">Office stock</div></div>
            </div>
            <div class="card">
              <div class="card-head">
                <div><h2>IoT Controllers by Client</h2><p>Click a licensed client to view or add their ESP32 controllers.</p></div>
                <div class="toolbar">
                  <input id="iot-q-search" type="search" autocomplete="off" placeholder="Search client or CRAB-..." oninput="renderIotClients()">
                </div>
              </div>
              <div id="iot-clients-wrap" class="table-wrap"><div class="empty-state">Loading IoT controllers...</div></div>
            </div>
            <div class="card" id="iot-unassigned-card" hidden>
              <div class="card-head"><div><h2>Unassigned / Office Stock</h2><p>Assign an existing controller to a licensed client or delete it.</p></div></div>
              <div id="iot-unassigned-wrap" class="table-wrap"></div>
            </div>
          </div>

          <div id="iot-detail-view" hidden>
            <div class="card">
              <div class="card-head">
                <div>
                  <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
                    <button type="button" class="btn ghost sm" onclick="closeIotClient()">← Back to Clients</button>
                    <h2 id="iot-d-title" style="margin:0">Client</h2>
                  </div>
                  <p id="iot-d-sub" style="margin-top:4px"></p>
                </div>
              </div>
              <div class="iot-add-grid">
                <div class="field" style="margin:0"><label for="iot-new-name">Box / Tank / Pipe Label</label><input id="iot-new-name" type="text" autocomplete="off" placeholder="e.g. Tank 1 / Main Pipe"></div>
                <button type="button" class="btn" onclick="createIotController()">+ Add IoT Controller</button>
              </div>
              <div id="iot-new-mods" class="mod-checks">
                <span style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase">Purpose / Sensors:</span>
                <label class="mod-chk"><input type="checkbox" value="temp" checked> 🌡️ Temp</label>
                <label class="mod-chk"><input type="checkbox" value="flow"> 🌊 Flow</label>
                <label class="mod-chk"><input type="checkbox" value="ph"> 🧪 pH</label>
                <label class="mod-chk"><input type="checkbox" value="do"> 🫧 DO</label>
                <label class="mod-chk"><input type="checkbox" value="salinity"> 🧂 Salinity</label>
                <label class="mod-chk"><input type="checkbox" value="relays"> ⚡ Relays</label>
              </div>
            </div>
            <div class="card">
              <div class="card-head"><div><h2>Controllers</h2><p>Pairing PINs, secrets, online status, and live readings.</p></div></div>
              <div id="iot-client-devs-wrap" class="table-wrap"></div>
            </div>
          </div>
        </section>

        <!-- Cloud Team Sync View -->
        <section class="view" id="view-sync">
          <div class="kpi-grid">
            <div class="kpi"><div class="kpi-top"><span class="kpi-label">Farm Groups</span><span class="kpi-ico">🌾</span></div><div class="kpi-val" id="sync-k-farms">0</div><div class="kpi-sub">Multi-phone teams</div></div>
            <div class="kpi ok"><div class="kpi-top"><span class="kpi-label">Linked Phones</span><span class="kpi-ico">📱</span></div><div class="kpi-val" id="sync-k-phones">0</div><div class="kpi-sub">Active seats</div></div>
            <div class="kpi"><div class="kpi-top"><span class="kpi-label">Cloud DB Size</span><span class="kpi-ico">💾</span></div><div class="kpi-val" id="sync-k-size">0 KB</div><div class="kpi-sub">Per-farm SQLite</div></div>
            <div class="kpi"><div class="kpi-top"><span class="kpi-label">Sync Hub</span><span class="kpi-ico">☁️</span></div><div class="kpi-val" id="sync-k-status" style="font-size:18px">Ready</div><div class="kpi-sub">sync.bmaker.in</div></div>
          </div>

          <div class="card">
            <div class="card-head"><div><h2>Create Farm Sync Group</h2><p>Creates an isolated SQLite sync workspace so multiple phones share one farm live.</p></div></div>
            <div class="sync-add-grid">
              <div class="field" style="margin:0"><label for="sync-new-client">Client Owner</label><select id="sync-new-client"></select></div>
              <div class="field" style="margin:0"><label for="sync-new-name">Farm / Sector Name</label><input id="sync-new-name" type="text" autocomplete="off" placeholder="e.g. Kochi Sector A"></div>
              <div class="field" style="margin:0"><label for="sync-new-max">Max Phones</label><input id="sync-new-max" type="number" min="1" max="50" value="4"></div>
            </div>
            <div class="btn-row" style="justify-content:flex-end;margin-top:10px">
              <button type="button" class="btn" onclick="createSyncFarm()">+ Create Farm Group</button>
            </div>
          </div>

          <div class="card">
            <div class="card-head">
              <div><h2>Active Farm Sync Groups</h2><p>Edit limits/PIN, disconnect phone seats, or delete groups and their SQLite files.</p></div>
              <div class="toolbar"><input id="sync-q-search" type="search" autocomplete="off" placeholder="Search FARM-1001, name, or CRAB-..." oninput="renderSyncFarms()"></div>
            </div>
            <div id="sync-farms-wrap"><div class="empty-state">Loading farm sync groups...</div></div>
          </div>
        </section>
      </main>
    </div>
  </div>

  <div class="modal-bg" id="renew-modal" hidden onclick="if(event.target===this)closeRenewModal()">
    <div class="modal-card">
      <div class="modal-head">
        <div>
          <h3>Set License Expiry</h3>
          <p id="rm-client-info">–</p>
        </div>
        <button type="button" class="modal-close" onclick="closeRenewModal()" aria-label="Close">✕</button>
      </div>
      <div class="field">
        <label>Expiry Date &amp; Time</label>
        <div class="dt-grid">
          <div>
            <span class="sub-lbl">Date</span>
            <input id="rm-date" type="date" onchange="updateRmPreview()">
          </div>
          <div>
            <span class="sub-lbl">Time (Hour · Min · AM/PM)</span>
            <div class="time-pick">
              <select id="rm-hour" onchange="updateRmPreview()" aria-label="Hour"></select>
              <select id="rm-min" onchange="updateRmPreview()" aria-label="Minute"></select>
              <select id="rm-ampm" onchange="updateRmPreview()" aria-label="AM or PM">
                <option value="AM">AM</option>
                <option value="PM">PM</option>
              </select>
            </div>
          </div>
        </div>
        <div class="exp-preview" id="rm-preview">Selected: –</div>
        <div class="preset-row">
          <button type="button" class="preset-btn" onclick="setRmPreset('hour')">+1 Hour</button>
          <button type="button" class="preset-btn" onclick="setRmPreset('day')">+1 Day</button>
          <button type="button" class="preset-btn" onclick="setRmPreset('week')">+1 Week</button>
          <button type="button" class="preset-btn" onclick="setRmPreset('month')">+1 Month</button>
          <button type="button" class="preset-btn" onclick="setRmPreset('year')">+1 Year</button>
        </div>
      </div>
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn ghost" onclick="closeRenewModal()">Cancel</button>
        <button type="button" class="btn" onclick="confirmRenewModal()">Save Expiry</button>
      </div>
    </div>
  </div>

  <div class="modal-bg" id="edit-client-modal" hidden onclick="if(event.target===this)closeEditClientModal()">
    <div class="modal-card" style="max-width:520px;max-height:92vh;overflow-y:auto">
      <div class="modal-head">
        <div>
          <h3>Edit Client</h3>
          <p id="em-sub">Update client name, device ID, expiry, or block status.</p>
        </div>
        <button type="button" class="modal-close" onclick="closeEditClientModal()" aria-label="Close">✕</button>
      </div>
      <div class="field">
        <label for="em-client">Client Name</label>
        <input id="em-client" type="text" autocomplete="off" placeholder="Client or farm name">
      </div>
      <div class="field">
        <label for="em-device">Device ID</label>
        <input id="em-device" type="text" autocomplete="off" placeholder="e.g. CRAB-XXXX-XXXX">
      </div>
      <div class="field">
        <label>Expiry Date &amp; Time</label>
        <div class="dt-grid">
          <div>
            <span class="sub-lbl">Date</span>
            <input id="em-date" type="date" onchange="updateEmPreview()">
          </div>
          <div>
            <span class="sub-lbl">Time (Hour · Min · AM/PM)</span>
            <div class="time-pick">
              <select id="em-hour" onchange="updateEmPreview()" aria-label="Hour"></select>
              <select id="em-min" onchange="updateEmPreview()" aria-label="Minute"></select>
              <select id="em-ampm" onchange="updateEmPreview()" aria-label="AM or PM">
                <option value="AM">AM</option>
                <option value="PM">PM</option>
              </select>
            </div>
          </div>
        </div>
        <div class="exp-preview" id="em-preview">Selected: –</div>
        <div class="preset-row">
          <button type="button" class="preset-btn" onclick="setEmPreset('hour')">+1 Hour</button>
          <button type="button" class="preset-btn" onclick="setEmPreset('day')">+1 Day</button>
          <button type="button" class="preset-btn" onclick="setEmPreset('week')">+1 Week</button>
          <button type="button" class="preset-btn" onclick="setEmPreset('month')">+1 Month</button>
          <button type="button" class="preset-btn" onclick="setEmPreset('year')">+1 Year</button>
        </div>
      </div>
      <label class="check-row">
        <input id="em-blocked" type="checkbox"> Block this device (disable app access)
      </label>
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn ghost" onclick="closeEditClientModal()">Cancel</button>
        <button type="button" class="btn" id="em-save-btn" onclick="confirmEditClientModal()">Save Changes</button>
      </div>
    </div>
  </div>

  <div class="modal-bg" id="generate-modal" hidden onclick="if(event.target===this)closeGenerateModal()">
    <div class="modal-card" style="max-width:540px;max-height:92vh;overflow-y:auto">
      <div class="modal-head">
        <div>
          <h3>Generate License</h3>
          <p>Issue a signed license code or block a client device.</p>
        </div>
        <button type="button" class="modal-close" onclick="closeGenerateModal()" aria-label="Close">✕</button>
      </div>
      <div id="gen-form-step">
        <div class="field">
          <label for="client">Client Name</label>
          <input id="client" type="text" placeholder="e.g. Kochi Crab Farm" autocomplete="off" autocorrect="off" spellcheck="false">
        </div>
        <div class="field">
          <label for="deviceId">Client Device ID</label>
          <input id="deviceId" type="text" placeholder="e.g. CRAB-8F3A-91C2" autocomplete="off" autocorrect="off" spellcheck="false">
        </div>
        <div class="field">
          <label>Expiry Date &amp; Time</label>
          <div class="dt-grid">
            <div>
              <span class="sub-lbl">Date</span>
              <input id="exp-date" type="date" onchange="updateExpiryPreview()">
            </div>
            <div>
              <span class="sub-lbl">Time (Hour · Min · AM/PM)</span>
              <div class="time-pick">
                <select id="exp-hour" onchange="updateExpiryPreview()" aria-label="Hour"></select>
                <select id="exp-min" onchange="updateExpiryPreview()" aria-label="Minute"></select>
                <select id="exp-ampm" onchange="updateExpiryPreview()" aria-label="AM or PM">
                  <option value="AM">AM</option>
                  <option value="PM">PM</option>
                </select>
              </div>
            </div>
          </div>
          <div class="exp-preview" id="exp-preview">Selected: –</div>
          <div class="preset-row">
            <button type="button" class="preset-btn" onclick="setExpiryPreset('hour')">+1 Hour</button>
            <button type="button" class="preset-btn" onclick="setExpiryPreset('day')">+1 Day</button>
            <button type="button" class="preset-btn" onclick="setExpiryPreset('week')">+1 Week</button>
            <button type="button" class="preset-btn" onclick="setExpiryPreset('month')">+1 Month</button>
            <button type="button" class="preset-btn" onclick="setExpiryPreset('year')">+1 Year</button>
          </div>
          <div class="hint">Uses your local timezone. Ignored when blocking a device.</div>
        </div>
        <div class="btn-row" style="justify-content:flex-end">
          <button type="button" class="btn ghost" onclick="closeGenerateModal()">Cancel</button>
          <button type="button" class="btn danger" onclick="gen(true)">Block Device</button>
          <button type="button" class="btn" onclick="gen(false)">Generate License</button>
        </div>
      </div>
      <div id="out-box" class="out-box" hidden>
        <div class="out-meta">
          <div><strong id="out-client">–</strong> · <code class="dev" id="out-device">–</code></div>
          <span id="out-pill" class="pill ok">Active</span>
        </div>
        <div>
          <label>License Code (WhatsApp)</label>
          <pre class="code-out" id="out-code"></pre>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn sm" onclick="copyLastCode()">Copy Code</button>
          </div>
        </div>
        <div>
          <label id="out-json-label">Remote JSON</label>
          <pre class="code-out" id="out-json"></pre>
          <div class="btn-row" style="margin-top:8px">
            <button type="button" class="btn ghost sm" onclick="copyLastJson()">Copy JSON</button>
          </div>
        </div>
        <div class="btn-row" style="justify-content:flex-end">
          <button type="button" class="btn" onclick="closeGenerateModal()">Done</button>
        </div>
      </div>
    </div>
  </div>

  <div class="modal-bg" id="edit-iot-modal" hidden onclick="if(event.target===this)closeEditIotModal()">
    <div class="modal-card">
      <div class="modal-head">
        <div><h3 id="ei-title">Edit Controller</h3><p>Reassign client, update tank label, or change sensors.</p></div>
        <button type="button" class="modal-close" onclick="closeEditIotModal()" aria-label="Close">✕</button>
      </div>
      <div class="field"><label for="ei-client">Assigned Client</label><select id="ei-client"></select></div>
      <div class="field"><label for="ei-name">Box / Tank Label</label><input id="ei-name" type="text" autocomplete="off"></div>
      <div class="field">
        <label>Purpose / Sensors</label>
        <div id="ei-mods" class="mod-checks">
          <label class="mod-chk"><input type="checkbox" value="temp"> 🌡️ Temp</label>
          <label class="mod-chk"><input type="checkbox" value="flow"> 🌊 Flow</label>
          <label class="mod-chk"><input type="checkbox" value="ph"> 🧪 pH</label>
          <label class="mod-chk"><input type="checkbox" value="do"> 🫧 DO</label>
          <label class="mod-chk"><input type="checkbox" value="salinity"> 🧂 Salinity</label>
          <label class="mod-chk"><input type="checkbox" value="relays"> ⚡ Relays</label>
        </div>
      </div>
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn ghost" onclick="closeEditIotModal()">Cancel</button>
        <button type="button" class="btn" onclick="saveEditIot()">Save Changes</button>
      </div>
    </div>
  </div>

  <div class="modal-bg" id="edit-sync-modal" hidden onclick="if(event.target===this)closeEditSyncModal()">
    <div class="modal-card">
      <div class="modal-head">
        <div><h3 id="es-title">Edit Farm Group</h3><p>Update farm name, owner, seat limit, or Join PIN.</p></div>
        <button type="button" class="modal-close" onclick="closeEditSyncModal()" aria-label="Close">✕</button>
      </div>
      <div class="field"><label for="es-client">Client Owner</label><select id="es-client"></select></div>
      <div class="field"><label for="es-name">Farm / Sector Name</label><input id="es-name" type="text" autocomplete="off"></div>
      <div class="field"><label for="es-max">Max Phones (Seats)</label><input id="es-max" type="number" min="1" max="50"></div>
      <div class="field">
        <label for="es-pin">Join PIN</label>
        <div style="display:flex;gap:8px">
          <input id="es-pin" type="text" autocomplete="off" style="flex:1">
          <button type="button" class="btn ghost sm" onclick="document.getElementById('es-pin').value=String(Math.floor(100000+Math.random()*900000))">New PIN</button>
        </div>
      </div>
      <div class="btn-row" style="justify-content:flex-end">
        <button type="button" class="btn ghost" onclick="closeEditSyncModal()">Cancel</button>
        <button type="button" class="btn" onclick="saveEditSync()">Save Changes</button>
      </div>
    </div>
  </div>

  <div id="toast"></div>

  <script>
    var clientsCache = [];
    var clPage = 1;
    var rcPage = 1;
    var TABLE_PAGE_SIZE = 5;
    var currentVersion = { versionCode: 1, versionName: '1.0', apkUrl: '', notes: '', forceUpdate: false };
    var versionHistoryCache = [];
    var vhPage = 1;
    var VH_PAGE_SIZE = 5;
    var lastResult = null;
    var toastTimer = null;

    var VIEW_META = {
      dashboard: { title: 'Dashboard', sub: 'Overview of client licenses and app releases.' },
      clients: { title: 'Clients', sub: 'Search, renew, block, or copy codes for registered devices.' },
      updates: { title: 'App Updates', sub: 'Publish APK releases and review version history.' },
      chat: { title: 'Chat Control', sub: 'Moderate community messages, mute users, or clear chat history.' },
      iot: { title: 'IoT Controllers', sub: 'Manage ESP32 farm controllers, sensors, and pairing PINs by client.' },
      sync: { title: 'Cloud Team Sync', sub: 'Link 2–10+ phones per farm using isolated per-farm SQLite groups.' }
    };

    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function toast(msg, kind) {
      var el = document.getElementById('toast');
      el.textContent = msg;
      el.className = 'show' + (kind ? ' ' + kind : '');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function() { el.className = ''; }, 2600);
    }

    function toggleSidebar(force) {
      var sb = document.getElementById('sidebar');
      var bd = document.getElementById('backdrop');
      var open = typeof force === 'boolean' ? force : !sb.classList.contains('open');
      sb.classList.toggle('open', open);
      bd.classList.toggle('open', open);
    }

    function switchView(name) {
      var btns = document.querySelectorAll('.nav-btn');
      for (var i = 0; i < btns.length; i++) {
        btns[i].classList.toggle('active', btns[i].getAttribute('data-view') === name);
      }
      var views = document.querySelectorAll('.view');
      for (var j = 0; j < views.length; j++) {
        views[j].classList.toggle('active', views[j].id === 'view-' + name);
      }
      var meta = VIEW_META[name] || VIEW_META.dashboard;
      document.getElementById('page-title').textContent = meta.title;
      document.getElementById('page-sub').textContent = meta.sub;
      toggleSidebar(false);
      if (name === 'chat') loadChatOverview();
      if (name === 'iot') loadIotPortal();
      if (name === 'sync') loadSyncPortal();
    }

    function formatExpiry(iso) {
      if (!iso) return '–';
      var d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso).slice(0, 16);
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
        pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    var renewTarget = null;

    function fillPickerOptions(hrId, minId) {
      var hrSel = document.getElementById(hrId);
      var minSel = document.getElementById(minId);
      if (!hrSel || !minSel) return;
      var hrHtml = '';
      for (var h = 1; h <= 12; h++) {
        var hv = (h < 10 ? '0' : '') + h;
        hrHtml += '<option value="' + h + '">' + hv + '</option>';
      }
      hrSel.innerHTML = hrHtml;
      var minHtml = '';
      for (var m = 0; m < 60; m++) {
        var mv = (m < 10 ? '0' : '') + m;
        minHtml += '<option value="' + m + '">' + mv + '</option>';
      }
      minSel.innerHTML = minHtml;
    }

    function initTimePickers() {
      fillPickerOptions('exp-hour', 'exp-min');
      fillPickerOptions('rm-hour', 'rm-min');
      fillPickerOptions('em-hour', 'em-min');
    }

    function readPickerDate(prefix) {
      var dateStr = document.getElementById(prefix + '-date').value;
      if (!dateStr) return null;
      var parts = dateStr.split('-');
      if (parts.length !== 3) return null;
      var hr12 = parseInt(document.getElementById(prefix + '-hour').value, 10) || 12;
      var min = parseInt(document.getElementById(prefix + '-min').value, 10) || 0;
      var ampm = document.getElementById(prefix + '-ampm').value || 'AM';
      var hr24 = hr12 % 12;
      if (ampm === 'PM') hr24 += 12;
      var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), hr24, min, 0, 0);
      return isNaN(d.getTime()) ? null : d;
    }

    function writePickerDate(prefix, d) {
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      document.getElementById(prefix + '-date').value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      var hr24 = d.getHours();
      var ampm = hr24 >= 12 ? 'PM' : 'AM';
      var hr12 = hr24 % 12;
      if (hr12 === 0) hr12 = 12;
      document.getElementById(prefix + '-hour').value = String(hr12);
      document.getElementById(prefix + '-min').value = String(d.getMinutes());
      document.getElementById(prefix + '-ampm').value = ampm;
    }

    function presetDate(kind) {
      var d = new Date();
      if (kind === 'hour') d.setHours(d.getHours() + 1);
      else if (kind === 'day') d.setDate(d.getDate() + 1);
      else if (kind === 'week') d.setDate(d.getDate() + 7);
      else if (kind === 'year') d.setFullYear(d.getFullYear() + 1);
      else d.setMonth(d.getMonth() + 1);
      return d;
    }

    function getSelectedExpiryDate() {
      return readPickerDate('exp');
    }

    function updateExpiryPreview() {
      var pv = document.getElementById('exp-preview');
      if (!pv) return;
      var d = readPickerDate('exp');
      pv.textContent = d ? 'Selected: ' + formatExpiry(d.toISOString()) : 'Selected: –';
    }

    function setExpiryPreset(kind) {
      writePickerDate('exp', presetDate(kind));
      updateExpiryPreview();
    }

    function updateRmPreview() {
      var pv = document.getElementById('rm-preview');
      if (!pv) return;
      var d = readPickerDate('rm');
      pv.textContent = d ? 'Selected: ' + formatExpiry(d.toISOString()) : 'Selected: –';
    }

    function setRmPreset(kind) {
      writePickerDate('rm', presetDate(kind));
      updateRmPreview();
    }

    function openRenewModal(deviceId) {
      var found = clientsCache.find(function(c) { return c.deviceId === deviceId; });
      if (!found) return;
      renewTarget = found;
      document.getElementById('rm-client-info').textContent = found.client + ' · ' + found.deviceId;
      var existing = !found.blocked && found.expiresAt ? new Date(found.expiresAt) : null;
      var initial = (existing && !isNaN(existing.getTime()) && existing.getTime() > Date.now()) ? existing : presetDate('month');
      writePickerDate('rm', initial);
      updateRmPreview();
      document.getElementById('renew-modal').hidden = false;
    }

    function closeRenewModal() {
      renewTarget = null;
      document.getElementById('renew-modal').hidden = true;
    }

    async function confirmRenewModal() {
      if (!renewTarget) return;
      var d = readPickerDate('rm');
      if (!d) {
        toast('Select a valid expiry date and time', 'err');
        return;
      }
      var target = renewTarget;
      var ok = await gen(false, {
        client: target.client,
        deviceId: target.deviceId,
        expiresAt: d.toISOString(),
        blocked: false
      });
      if (ok) closeRenewModal();
    }

    function openGenerateModal() {
      resetGenerateModal();
      document.getElementById('generate-modal').hidden = false;
      setTimeout(function() {
        var el = document.getElementById('client');
        if (el) el.focus();
      }, 50);
    }

    function resetGenerateModal() {
      document.getElementById('client').value = '';
      document.getElementById('deviceId').value = '';
      lastResult = null;
      document.getElementById('out-code').textContent = '';
      document.getElementById('out-json').textContent = '';
      document.getElementById('gen-form-step').hidden = false;
      document.getElementById('out-box').hidden = true;
      setExpiryPreset('month');
    }

    function closeGenerateModal() {
      document.getElementById('generate-modal').hidden = true;
    }

    function showResult(data) {
      lastResult = data;
      document.getElementById('gen-form-step').hidden = true;
      document.getElementById('out-box').hidden = false;
      document.getElementById('out-client').textContent = data.payload.c;
      document.getElementById('out-device').textContent = data.payload.d;
      var pill = document.getElementById('out-pill');
      if (data.payload.b) {
        pill.className = 'pill blk';
        pill.textContent = 'BLOCKED';
      } else {
        pill.className = 'pill ok';
        pill.textContent = 'Expires ' + formatExpiry(data.payload.e);
      }
      document.getElementById('out-code').textContent = data.code;
      document.getElementById('out-json-label').textContent = 'Remote JSON (/licenses/' + data.payload.d + '.json)';
      document.getElementById('out-json').textContent = JSON.stringify({
        deviceId: data.payload.d,
        code: data.code,
        blocked: !!data.payload.b
      }, null, 2);
      document.getElementById('generate-modal').hidden = false;
    }

    function copyText(text, label) {
      if (!navigator.clipboard) {
        toast('Clipboard unavailable', 'err');
        return;
      }
      navigator.clipboard.writeText(text).then(function() {
        toast(label || 'Copied!', 'ok');
      }).catch(function() {
        toast('Failed to copy', 'err');
      });
    }

    function copyLastCode() {
      if (lastResult) copyText(lastResult.code, 'License code copied!');
    }

    function copyLastJson() {
      if (!lastResult) return;
      copyText(JSON.stringify({
        deviceId: lastResult.payload.d,
        code: lastResult.code,
        blocked: !!lastResult.payload.b
      }, null, 2), 'Remote JSON copied!');
    }

    function copyClientCode(deviceId) {
      var found = clientsCache.find(function(c) { return c.deviceId === deviceId; });
      if (found && found.code) copyText(found.code, 'Code copied for ' + found.client);
    }

    function renewClient(deviceId) {
      openRenewModal(deviceId);
    }

    var editClientOrigId = null;

    function updateEmPreview() {
      var pv = document.getElementById('em-preview');
      if (!pv) return;
      var d = readPickerDate('em');
      pv.textContent = d ? 'Selected: ' + formatExpiry(d.toISOString()) : 'Selected: –';
    }

    function setEmPreset(kind) {
      writePickerDate('em', presetDate(kind));
      updateEmPreview();
    }

    function editClient(deviceId) {
      var found = clientsCache.find(function(c) { return c.deviceId === deviceId; });
      if (!found) return;
      editClientOrigId = found.deviceId;
      document.getElementById('em-sub').textContent = 'Editing ' + found.deviceId;
      document.getElementById('em-client').value = found.client || '';
      document.getElementById('em-device').value = found.deviceId || '';
      document.getElementById('em-blocked').checked = !!found.blocked;
      var existing = found.expiresAt ? new Date(found.expiresAt) : null;
      var initial = (existing && !isNaN(existing.getTime())) ? existing : presetDate('month');
      writePickerDate('em', initial);
      updateEmPreview();
      document.getElementById('edit-client-modal').hidden = false;
      setTimeout(function() {
        var el = document.getElementById('em-client');
        if (el) el.focus();
      }, 50);
    }

    function closeEditClientModal() {
      editClientOrigId = null;
      document.getElementById('edit-client-modal').hidden = true;
    }

    async function confirmEditClientModal() {
      if (!editClientOrigId) return;
      var clientName = document.getElementById('em-client').value.trim();
      var deviceId = document.getElementById('em-device').value.trim().toUpperCase();
      var blocked = !!document.getElementById('em-blocked').checked;
      var d = readPickerDate('em');
      if (!clientName || !deviceId) {
        toast('Enter both client name and device ID', 'err');
        return;
      }
      if (!blocked && !d) {
        toast('Select a valid expiry date and time', 'err');
        return;
      }
      var btn = document.getElementById('em-save-btn');
      if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
      try {
        var res = await fetch('/api/clients/' + encodeURIComponent(editClientOrigId), {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client: clientName,
            deviceId: deviceId,
            expiresAt: d ? d.toISOString() : '',
            blocked: blocked
          })
        });
        var data = await res.json();
        if (!res.ok) {
          toast('Error: ' + (data.error || 'Update failed'), 'err');
          return;
        }
        closeEditClientModal();
        toast('Client updated: ' + clientName, 'ok');
        loadClients();
      } catch (e) {
        toast('Network error updating client', 'err');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
      }
    }

    function blockClient(deviceId) {
      var found = clientsCache.find(function(c) { return c.deviceId === deviceId; });
      if (!found) return;
      gen(true, { client: found.client, deviceId: found.deviceId, months: 0, blocked: true });
    }

    async function gen(blocked, override) {
      var body;
      if (override) {
        body = override;
      } else {
        var expIso = '';
        if (!blocked) {
          var parsedExp = getSelectedExpiryDate();
          if (!parsedExp) {
            toast('Select a valid expiry date and time', 'err');
            return;
          }
          expIso = parsedExp.toISOString();
        }
        body = {
          client: document.getElementById('client').value.trim(),
          deviceId: document.getElementById('deviceId').value.trim(),
          expiresAt: expIso,
          blocked: !!blocked
        };
      }
      if (!body.client || !body.deviceId) {
        toast('Enter both client name and device ID', 'err');
        return;
      }
      try {
        var res = await fetch('/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        var data = await res.json();
        if (!res.ok) {
          toast('Error: ' + (data.error || 'Request failed'), 'err');
          return false;
        }
        if (blocked) {
          closeGenerateModal();
        } else {
          showResult(data);
        }
        toast(blocked ? 'Device blocked: ' + data.payload.d : 'License generated for ' + data.payload.c, 'ok');
        loadClients();
        return true;
      } catch (e) {
        toast('Network error', 'err');
        return false;
      }
    }

    async function deleteClient(deviceId) {
      var found = clientsCache.find(function(c) { return c.deviceId === deviceId; });
      if (!found) return;
      if (!confirm('Delete client "' + found.client + '" (' + found.deviceId + ')?')) return;
      try {
        var res = await fetch('/api/clients/' + encodeURIComponent(deviceId), { method: 'DELETE' });
        if (!res.ok) {
          toast('Failed to delete client', 'err');
          return;
        }
        var data = await res.json();
        clientsCache = data.clients || [];
        renderDashboard();
        renderClients();
        toast('Deleted client: ' + found.deviceId, 'ok');
      } catch (e) {
        toast('Network error deleting client', 'err');
      }
    }

    function formatClientVersionCell(c) {
      var hasVer = !!(c.appVersion || c.appVersionCode);
      var seenHtml = c.lastSeenAt
        ? '<div class="ver-meta">Seen ' + esc(formatExpiry(c.lastSeenAt)) + '</div>'
        : '';
      if (!hasVer) {
        return '<span class="pill muted">Pre-1.5.4 / Unknown</span>' + seenHtml;
      }
      var verName = c.appVersion ? ('v' + String(c.appVersion).replace(/^v/i, '')) : 'v?';
      var vCode = parseInt(c.appVersionCode, 10) || 0;
      var latestCode = parseInt(currentVersion && currentVersion.versionCode, 10) || 0;
      var lbl = verName + (vCode ? ' (' + vCode + ')' : '');
      var cls = 'info';
      if (latestCode > 0 && vCode >= latestCode) {
        cls = 'ok';
      } else if (latestCode > 0 && vCode > 0 && vCode < latestCode) {
        cls = 'warn';
        lbl += ' · Outdated';
      }
      return '<span class="pill ' + cls + '">' + esc(lbl) + '</span>' + seenHtml;
    }

    function buildClientRow(c) {
      var badge = c.blocked
        ? '<span class="pill blk">BLOCKED</span>'
        : '<span class="pill ok">Active · ' + esc(formatExpiry(c.expiresAt)) + '</span>';
      var verCell = formatClientVersionCell(c);
      var idArg = JSON.stringify(c.deviceId).replace(/"/g, '&quot;');
      return '<tr>' +
        '<td><strong>' + esc(c.client) + '</strong></td>' +
        '<td><code class="dev">' + esc(c.deviceId) + '</code></td>' +
        '<td>' + verCell + '</td>' +
        '<td>' + badge + '</td>' +
        '<td><div class="actions-cell">' +
          '<button class="btn sm ghost" onclick="editClient(' + idArg + ')">Edit</button>' +
          '<button class="btn sm" onclick="renewClient(' + idArg + ')">Set Expiry</button>' +
          '<button class="btn sm danger" onclick="blockClient(' + idArg + ')">Block</button>' +
          '<button class="btn sm ghost" onclick="copyClientCode(' + idArg + ')">Copy Code</button>' +
          '<button class="btn sm ghost" style="color:#dc2626;border-color:#fecaca" onclick="deleteClient(' + idArg + ')">Delete</button>' +
        '</div></td></tr>';
    }

    function renderClients() {
      var wrap = document.getElementById('clients-wrap');
      var pager = document.getElementById('clients-pager');
      var q = (document.getElementById('client-search').value || '').toLowerCase().trim();
      var filter = document.getElementById('client-filter').value || 'all';
      var list = clientsCache.filter(function(c) {
        if (filter === 'active' && c.blocked) return false;
        if (filter === 'blocked' && !c.blocked) return false;
        if (q) {
          var hay = ((c.client || '') + ' ' + (c.deviceId || '') + ' ' + (c.appVersion || '')).toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">' + (clientsCache.length ? 'No matching clients found.' : 'No clients saved yet.') + '</div>';
        pager.hidden = true;
        return;
      }
      var totalPages = Math.max(1, Math.ceil(list.length / TABLE_PAGE_SIZE));
      if (clPage > totalPages) clPage = totalPages;
      if (clPage < 1) clPage = 1;
      var start = (clPage - 1) * TABLE_PAGE_SIZE;
      var slice = list.slice(start, start + TABLE_PAGE_SIZE);
      wrap.innerHTML = '<table><thead><tr><th>Client</th><th>Device ID</th><th>App Version</th><th>Status / Expiry</th><th>Actions</th></tr></thead><tbody>' +
        slice.map(buildClientRow).join('') + '</tbody></table>';
      pager.hidden = false;
      document.getElementById('cl-pager-info').textContent = 'Page ' + clPage + ' of ' + totalPages + ' · ' + list.length + ' total';
      document.getElementById('cl-prev').disabled = clPage <= 1;
      document.getElementById('cl-next').disabled = clPage >= totalPages;
    }

    function changeClPage(delta) {
      clPage += delta;
      renderClients();
    }

    function renderDashboard() {
      var total = clientsCache.length;
      var blocked = clientsCache.filter(function(c) { return !!c.blocked; }).length;
      var active = total - blocked;
      document.getElementById('kpi-total').textContent = total;
      document.getElementById('kpi-active').textContent = active;
      document.getElementById('kpi-blocked').textContent = blocked;
      document.getElementById('nav-clients-count').textContent = total;

      var recentWrap = document.getElementById('recent-clients-wrap');
      var pager = document.getElementById('recent-clients-pager');
      if (!clientsCache.length) {
        recentWrap.innerHTML = '<div class="empty-state">No clients saved yet. Generate your first license to get started.</div>';
        pager.hidden = true;
        return;
      }
      var totalPages = Math.max(1, Math.ceil(clientsCache.length / TABLE_PAGE_SIZE));
      if (rcPage > totalPages) rcPage = totalPages;
      if (rcPage < 1) rcPage = 1;
      var start = (rcPage - 1) * TABLE_PAGE_SIZE;
      var slice = clientsCache.slice(start, start + TABLE_PAGE_SIZE);
      recentWrap.innerHTML = '<table><thead><tr><th>Client</th><th>Device ID</th><th>App Version</th><th>Status / Expiry</th><th>Actions</th></tr></thead><tbody>' +
        slice.map(buildClientRow).join('') + '</tbody></table>';
      pager.hidden = false;
      document.getElementById('rc-pager-info').textContent = 'Page ' + rcPage + ' of ' + totalPages + ' · ' + clientsCache.length + ' total';
      document.getElementById('rc-prev').disabled = rcPage <= 1;
      document.getElementById('rc-next').disabled = rcPage >= totalPages;
    }

    function changeRcPage(delta) {
      rcPage += delta;
      renderDashboard();
    }

    function sanitizeClientHtml(input) {
      var tpl = document.createElement('template');
      tpl.innerHTML = String(input || '');
      var allowed = { B:1, STRONG:1, I:1, EM:1, U:1, BR:1, P:1, DIV:1, UL:1, OL:1, LI:1, H3:1, H4:1, SPAN:1 };
      function clean(node) {
        var kids = Array.prototype.slice.call(node.childNodes);
        for (var i = 0; i < kids.length; i++) {
          var ch = kids[i];
          if (ch.nodeType === 1) {
            if (!allowed[ch.tagName]) {
              if (ch.tagName === 'SCRIPT' || ch.tagName === 'STYLE') {
                node.removeChild(ch);
              } else {
                while (ch.firstChild) node.insertBefore(ch.firstChild, ch);
                node.removeChild(ch);
              }
            } else {
              while (ch.attributes.length > 0) ch.removeAttribute(ch.attributes[0].name);
              clean(ch);
            }
          }
        }
      }
      clean(tpl.content);
      return tpl.innerHTML.trim();
    }

    function rteCmd(cmd) {
      var ed = document.getElementById('uv-notes-editor');
      if (!ed) return;
      ed.focus();
      document.execCommand(cmd, false, null);
      livePreviewNotes();
    }

    function rteBlock(tag) {
      var ed = document.getElementById('uv-notes-editor');
      if (!ed) return;
      ed.focus();
      document.execCommand('formatBlock', false, tag);
      livePreviewNotes();
    }

    function livePreviewNotes() {
      var ed = document.getElementById('uv-notes-editor');
      var pv = document.getElementById('pv-notes');
      if (!ed || !pv) return;
      var html = sanitizeClientHtml(ed.innerHTML);
      pv.innerHTML = html || 'No release notes specified.';
    }

    function renderVersionPreview(v) {
      var code = v.versionCode || 1;
      var name = v.versionName || '1.0';
      document.getElementById('kpi-ver').textContent = 'v' + name;
      document.getElementById('kpi-ver-sub').textContent = 'Version code ' + code;
      document.getElementById('pv-ver').textContent = 'v' + name + ' (Code ' + code + ')';
      var forcePill = document.getElementById('pv-force');
      forcePill.className = 'pill ' + (v.forceUpdate ? 'warn' : 'info');
      forcePill.textContent = v.forceUpdate ? 'Force Update' : 'Optional Update';
      var notesHtml = sanitizeClientHtml(v.notes || '');
      document.getElementById('pv-notes').innerHTML = notesHtml || 'No release notes specified.';
      document.getElementById('pv-url').textContent = v.apkUrl || 'No APK URL configured';
      if (clientsCache && clientsCache.length) {
        renderDashboard();
        renderClients();
      }
    }

    async function loadClients() {
      try {
        var res = await fetch('/api/clients');
        clientsCache = await res.json();
        renderDashboard();
        renderClients();
      } catch (e) {
        toast('Failed to load clients', 'err');
      }
    }

    var DEFAULT_APK_URL = 'https://license.bmaker.in/downloads/app.apk';

    function formatBytes(b) {
      if (!b || b <= 0) return '0 B';
      var mb = b / (1024 * 1024);
      return mb >= 1 ? mb.toFixed(2) + ' MB' : Math.round(b / 1024) + ' KB';
    }

    async function loadApkInfo() {
      var el = document.getElementById('uv-apk-info');
      if (!el) return;
      try {
        var res = await fetch('/api/apk-info');
        var info = await res.json();
        if (info && info.exists) {
          el.innerHTML = 'Uploaded: <strong>' + esc(info.filename) + '</strong> · ' + formatBytes(info.size) + ' · ' + esc((info.updatedAt || '').slice(0, 10));
        } else {
          el.textContent = 'No APK uploaded yet. Choose an .apk file above and click Upload APK.';
        }
      } catch (e) {
        el.textContent = 'Could not check uploaded APK.';
      }
    }

    function uploadApk() {
      var input = document.getElementById('uv-apk-file');
      var file = input && input.files ? input.files[0] : null;
      if (!file) {
        toast('Choose an .apk file first', 'err');
        return;
      }
      if (!/\.apk$/i.test(file.name)) {
        toast('Please select a valid .apk file', 'err');
        return;
      }
      var btn = document.getElementById('uv-upload-btn');
      var wrap = document.getElementById('uv-prog-wrap');
      var bar = document.getElementById('uv-prog-bar');
      var infoEl = document.getElementById('uv-apk-info');

      btn.disabled = true;
      btn.textContent = 'Uploading...';
      wrap.hidden = false;
      bar.style.width = '0%';
      infoEl.textContent = 'Uploading ' + file.name + ' (' + formatBytes(file.size) + ')...';

      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload-apk', true);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = function(ev) {
        if (ev.lengthComputable) {
          var pct = Math.round((ev.loaded / ev.total) * 100);
          bar.style.width = pct + '%';
          infoEl.textContent = 'Uploading... ' + pct + '%';
        }
      };
      xhr.onload = function() {
        btn.disabled = false;
        btn.textContent = '↑ Upload APK';
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            var data = JSON.parse(xhr.responseText);
            document.getElementById('uv-url').value = data.url || DEFAULT_APK_URL;
            input.value = '';
            bar.style.width = '100%';
            toast(data.archivedAs ? ('APK uploaded! Previous archived as ' + data.archivedAs) : 'APK uploaded as app.apk!', 'ok');
            loadApkInfo();
          } catch (e) {
            toast('Upload succeeded', 'ok');
            loadApkInfo();
          }
        } else {
          var errMsg = 'Upload failed (' + xhr.status + ')';
          try { errMsg = JSON.parse(xhr.responseText).error || errMsg; } catch (e) {}
          infoEl.textContent = errMsg;
          toast(errMsg, 'err');
        }
      };
      xhr.onerror = function() {
        btn.disabled = false;
        btn.textContent = '↑ Upload APK';
        infoEl.textContent = 'Network error during upload.';
        toast('Network error during upload', 'err');
      };
      xhr.send(file);
    }

    async function loadVersion() {
      try {
        var res = await fetch('/api/app-version');
        var v = await res.json();
        currentVersion = v;
        document.getElementById('uv-code').value = v.versionCode || 1;
        document.getElementById('uv-name').value = v.versionName || '1.0';
        document.getElementById('uv-url').value = v.apkUrl || DEFAULT_APK_URL;
        var ed = document.getElementById('uv-notes-editor');
        if (ed) ed.innerHTML = sanitizeClientHtml(v.notes || '');
        document.getElementById('uv-force').checked = !!v.forceUpdate;
        renderVersionPreview(v);
        loadApkInfo();
      } catch (e) {
        toast('Failed to load version info', 'err');
      }
    }

    function renderVersionHistory() {
      var wrap = document.getElementById('uv-history-wrap');
      var pager = document.getElementById('uv-history-pager');
      var list = versionHistoryCache;
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">No version history yet.</div>';
        pager.hidden = true;
        return;
      }
      var totalPages = Math.max(1, Math.ceil(list.length / VH_PAGE_SIZE));
      if (vhPage > totalPages) vhPage = totalPages;
      if (vhPage < 1) vhPage = 1;
      var start = (vhPage - 1) * VH_PAGE_SIZE;
      var slice = list.slice(start, start + VH_PAGE_SIZE);

      wrap.innerHTML = '<table><thead><tr><th>Code</th><th>Version</th><th>Notes</th><th>Type</th><th>Updated</th><th>Action</th></tr></thead><tbody>' +
        slice.map(function(v, i) {
          var globalIdx = start + i;
          return '<tr>' +
            '<td><strong>' + esc(v.versionCode) + '</strong>' + (globalIdx === 0 ? ' <span class="pill ok">Current</span>' : '') + '</td>' +
            '<td>v' + esc(v.versionName || '–') + '</td>' +
            '<td><div class="rich-notes" style="max-width:300px">' + (sanitizeClientHtml(v.notes || '') || '–') + '</div></td>' +
            '<td>' + (v.forceUpdate ? '<span class="pill warn">Force</span>' : '<span class="pill info">Optional</span>') + '</td>' +
            '<td>' + esc((v.updatedAt || '').slice(0, 10)) + '</td>' +
            '<td><button class="btn sm danger" onclick="deleteVersionHistory(' + globalIdx + ')">Delete</button></td>' +
          '</tr>';
        }).join('') + '</tbody></table>';

      pager.hidden = false;
      document.getElementById('vh-pager-info').textContent = 'Page ' + vhPage + ' of ' + totalPages + ' · ' + list.length + ' total';
      document.getElementById('vh-prev').disabled = vhPage <= 1;
      document.getElementById('vh-next').disabled = vhPage >= totalPages;
    }

    function changeVhPage(delta) {
      vhPage += delta;
      renderVersionHistory();
    }

    async function deleteVersionHistory(idx) {
      var item = versionHistoryCache[idx];
      if (!item) return;
      if (!confirm('Delete version v' + (item.versionName || '') + ' (Code ' + item.versionCode + ') from history?')) return;
      try {
        var res = await fetch('/api/app-version/history/' + idx, { method: 'DELETE' });
        if (!res.ok) {
          toast('Failed to delete history entry', 'err');
          return;
        }
        var data = await res.json();
        versionHistoryCache = data.history || [];
        renderVersionHistory();
        toast('History entry deleted', 'ok');
      } catch (e) {
        toast('Network error deleting entry', 'err');
      }
    }

    async function loadVersionHistory() {
      try {
        var res = await fetch('/api/app-version/history');
        versionHistoryCache = await res.json();
        renderVersionHistory();
      } catch (e) {
        document.getElementById('uv-history-wrap').innerHTML = '<div class="empty-state">Failed to load version history.</div>';
        document.getElementById('uv-history-pager').hidden = true;
      }
    }

    async function saveVersion() {
      try {
        var res = await fetch('/api/app-version', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            versionCode: document.getElementById('uv-code').value,
            versionName: document.getElementById('uv-name').value,
            apkUrl: document.getElementById('uv-url').value,
            notes: sanitizeClientHtml((document.getElementById('uv-notes-editor') || {}).innerHTML || ''),
            forceUpdate: document.getElementById('uv-force').checked
          })
        });
        if (!res.ok) {
          toast('Error saving update info', 'err');
          return;
        }
        var saved = await res.json();
        currentVersion = saved;
        renderVersionPreview(saved);
        loadVersionHistory();
        toast('Update v' + saved.versionName + ' (code ' + saved.versionCode + ') saved!', 'ok');
      } catch (e) {
        toast('Network error saving update info', 'err');
      }
    }

    async function logout() {
      try {
        await fetch('/api/logout', { method: 'POST' });
      } catch (e) {}
      location.href = '/login';
    }

    function refreshAll() {
      loadClients();
      loadVersion();
      loadVersionHistory();
      if (document.getElementById('view-chat').classList.contains('active')) loadChatOverview();
      if (document.getElementById('view-iot').classList.contains('active')) loadIotPortal();
      if (document.getElementById('view-sync').classList.contains('active')) loadSyncPortal();
      toast('Refreshed', 'ok');
    }

    var chatOverviewCache = { community: [], members: [], reports: [] };
    var cmPage = 1;
    var cuPage = 1;
    var CHAT_PAGE_SIZE = 5;

    async function loadChatOverview() {
      var msgWrap = document.getElementById('chat-msg-wrap');
      var memWrap = document.getElementById('chat-mem-wrap');
      try {
        var res = await fetch('/api/chat-admin/overview');
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Chat server unreachable');
        chatOverviewCache = data;
        document.getElementById('chat-kpi-comm').textContent = data.stats ? data.stats.community : 0;
        document.getElementById('chat-kpi-dm').textContent = data.stats ? data.stats.dm : 0;
        document.getElementById('chat-kpi-members').textContent = data.stats ? data.stats.members : 0;
        renderChatMessages();
        renderChatReports();
        renderChatMembers();
      } catch (e) {
        if (msgWrap) msgWrap.innerHTML = '<div class="empty-state">' + esc(e.message || 'Could not reach chat server') + '</div>';
        if (memWrap) memWrap.innerHTML = '<div class="empty-state">–</div>';
        document.getElementById('chat-msg-pager').hidden = true;
        document.getElementById('chat-mem-pager').hidden = true;
      }
    }

    function changeCmPage(delta) {
      cmPage += delta;
      renderChatMessages();
    }

    function changeCuPage(delta) {
      cuPage += delta;
      renderChatMembers();
    }

    function renderChatMessages() {
      var wrap = document.getElementById('chat-msg-wrap');
      var pager = document.getElementById('chat-msg-pager');
      var list = chatOverviewCache.community || [];
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">No community messages yet.</div>';
        pager.hidden = true;
        return;
      }
      var totalPages = Math.max(1, Math.ceil(list.length / CHAT_PAGE_SIZE));
      if (cmPage > totalPages) cmPage = totalPages;
      if (cmPage < 1) cmPage = 1;
      var start = (cmPage - 1) * CHAT_PAGE_SIZE;
      var pageRows = list.slice(start, start + CHAT_PAGE_SIZE);

      var rows = pageRows.map(function(m) {
        return '<tr>' +
          '<td><strong>' + esc(m.authorName || m.deviceId) + '</strong><br><span class="mono" style="font-size:11px;color:var(--muted)">' + esc(m.deviceId) + '</span></td>' +
          '<td><span class="pill info">' + esc(m.topic || 'General') + '</span></td>' +
          '<td><div style="max-width:340px;white-space:normal;overflow-wrap:anywhere;word-break:break-word">' + esc(m.text) + '</div></td>' +
          '<td>' + esc(formatExpiry(m.createdAt)) + '</td>' +
          '<td><button class="btn danger sm" onclick="deleteChatMsg(' + Number(m.id) + ')">Delete</button></td>' +
        '</tr>';
      }).join('');
      wrap.innerHTML = '<table><thead><tr><th>Author</th><th>Topic</th><th>Message</th><th>Sent</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table>';
      pager.hidden = false;
      document.getElementById('cm-pager-info').textContent = 'Page ' + cmPage + ' of ' + totalPages + ' · ' + list.length + ' messages';
      document.getElementById('cm-prev').disabled = cmPage <= 1;
      document.getElementById('cm-next').disabled = cmPage >= totalPages;
    }

    function renderChatReports() {
      var wrap = document.getElementById('chat-rep-wrap');
      if (!wrap) return;
      var list = chatOverviewCache.reports || [];
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">No reports yet.</div>';
        return;
      }
      var rows = list.slice(0, 50).map(function(r) {
        var tgtArg = JSON.stringify(String(r.targetDeviceId || ''));
        return '<tr>' +
          '<td><strong>' + esc(r.targetName || r.targetDeviceId) + '</strong><br><span class="mono" style="font-size:11px;color:var(--muted)">' + esc(r.targetDeviceId) + '</span></td>' +
          '<td><span class="pill blk">' + esc(r.reason || 'Report') + '</span></td>' +
          '<td><div style="max-width:260px;white-space:normal;overflow-wrap:anywhere">' + esc(r.messageText || '–') + '</div></td>' +
          '<td class="mono" style="font-size:11px">' + esc(r.reporterDeviceId || '') + '</td>' +
          '<td><div style="display:flex;gap:6px;flex-wrap:wrap">' +
            (r.targetDeviceId ? '<button class="btn danger sm" onclick="toggleMuteMember(' + tgtArg + ', true)">Mute</button>' : '') +
            '<button class="btn ghost sm" onclick="dismissChatReport(' + Number(r.id) + ')">Dismiss</button>' +
          '</div></td>' +
        '</tr>';
      }).join('');
      wrap.innerHTML = '<table><thead><tr><th>Reported User</th><th>Reason</th><th>Message</th><th>Reporter</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }

    async function dismissChatReport(id) {
      try {
        var res = await fetch('/api/chat-admin/reports/' + id, { method: 'DELETE' });
        if (!res.ok) throw new Error('Dismiss failed');
        toast('Report dismissed', 'ok');
        loadChatOverview();
      } catch (e) {
        toast(e.message || 'Failed', 'err');
      }
    }

    function renderChatMembers() {
      var wrap = document.getElementById('chat-mem-wrap');
      var pager = document.getElementById('chat-mem-pager');
      var list = chatOverviewCache.members || [];
      if (!list.length) {
        wrap.innerHTML = '<div class="empty-state">No chat members yet.</div>';
        pager.hidden = true;
        return;
      }
      var totalPages = Math.max(1, Math.ceil(list.length / CHAT_PAGE_SIZE));
      if (cuPage > totalPages) cuPage = totalPages;
      if (cuPage < 1) cuPage = 1;
      var start = (cuPage - 1) * CHAT_PAGE_SIZE;
      var pageRows = list.slice(start, start + CHAT_PAGE_SIZE);

      var rows = pageRows.map(function(m) {
        var isMuted = !!m.muted;
        var pill = isMuted ? '<span class="pill bad">Muted</span>' : '<span class="pill ok">Active</span>';
        var btn = isMuted
          ? '<button class="btn ghost sm" data-id="' + esc(m.deviceId) + '" onclick="toggleMuteMember(this.dataset.id, false)">Unmute</button>'
          : '<button class="btn danger sm" data-id="' + esc(m.deviceId) + '" onclick="toggleMuteMember(this.dataset.id, true)">Mute</button>';
        return '<tr>' +
          '<td><strong>' + esc(m.displayName || m.deviceId) + '</strong></td>' +
          '<td class="mono">' + esc(m.deviceId) + '</td>' +
          '<td>' + esc(formatExpiry(m.lastSeenAt)) + '</td>' +
          '<td>' + pill + '</td>' +
          '<td>' + btn + '</td>' +
        '</tr>';
      }).join('');
      wrap.innerHTML = '<table><thead><tr><th>Nickname</th><th>Device ID</th><th>Last Seen</th><th>Status</th><th>Action</th></tr></thead><tbody>' + rows + '</tbody></table>';
      pager.hidden = false;
      document.getElementById('cu-pager-info').textContent = 'Page ' + cuPage + ' of ' + totalPages + ' · ' + list.length + ' members';
      document.getElementById('cu-prev').disabled = cuPage <= 1;
      document.getElementById('cu-next').disabled = cuPage >= totalPages;
    }

    async function deleteChatMsg(id) {
      if (!confirm('Delete this community message?')) return;
      try {
        var res = await fetch('/api/chat-admin/community/' + id, { method: 'DELETE' });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Delete failed');
        toast('Message deleted', 'ok');
        loadChatOverview();
      } catch (e) {
        toast(e.message || 'Delete failed', 'err');
      }
    }

    async function clearChatCommunity() {
      if (!confirm('Clear ALL Community Chat messages? This cannot be undone.')) return;
      try {
        var res = await fetch('/api/chat-admin/community/clear', { method: 'DELETE' });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Clear failed');
        toast('Cleared ' + (data.cleared || 0) + ' community messages', 'ok');
        loadChatOverview();
      } catch (e) {
        toast(e.message || 'Clear failed', 'err');
      }
    }

    async function clearChatDms() {
      if (!confirm('Clear ALL Personal Chat DMs? This cannot be undone.')) return;
      try {
        var res = await fetch('/api/chat-admin/dm/clear', { method: 'DELETE' });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Clear failed');
        toast('Cleared ' + (data.cleared || 0) + ' personal DMs', 'ok');
        loadChatOverview();
      } catch (e) {
        toast(e.message || 'Clear failed', 'err');
      }
    }

    async function toggleMuteMember(deviceId, mute) {
      try {
        var res = await fetch('/api/chat-admin/mute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: deviceId, muted: !!mute })
        });
        var data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Action failed');
        toast((mute ? 'Muted ' : 'Unmuted ') + deviceId, 'ok');
        loadChatOverview();
      } catch (e) {
        toast(e.message || 'Action failed', 'err');
      }
    }

    // ---------- Unified IoT Controllers & Cloud Team Sync Views ----------
    var iotDevsCache = [];
    var iotSelectedClientId = '';
    var iotEditingId = '';
    var syncFarmsCache = [];
    var syncEditingId = '';

    function getCheckedPortalMods(sel) {
      return Array.prototype.slice.call(document.querySelectorAll(sel + ' input[type=checkbox]:checked')).map(function(cb) { return cb.value; });
    }
    function copyPortalSecret(txt) {
      if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function() { toast('Copied secret to clipboard', 'ok'); });
    }
    function clientStatusFromRec(c) {
      if (c.blocked) return 'Blocked';
      if (c.expiresAt && Date.parse(c.expiresAt) < Date.now()) return 'Expired';
      return 'Active';
    }
    function mapIotControllersToClients() {
      var byDev = {};
      var byName = {};
      var groups = clientsCache.map(function(c) {
        var did = String(c.deviceId || '').toUpperCase();
        var item = Object.assign({}, c, { deviceId: did, controllers: [], onlineCount: 0 });
        byDev[did] = item;
        var nm = String(c.client || '').trim().toLowerCase();
        if (nm && !byName[nm]) byName[nm] = item;
        return item;
      });
      var unassigned = [];
      iotDevsCache.forEach(function(d) {
        var t = null;
        var aId = String(d.assignedDeviceId || '').trim().toUpperCase();
        if (aId && byDev[aId]) t = byDev[aId];
        if (!t && Array.isArray(d.pairedClients)) {
          for (var i = 0; i < d.pairedClients.length; i++) {
            var pid = String(d.pairedClients[i] || '').toUpperCase();
            if (byDev[pid]) { t = byDev[pid]; break; }
          }
        }
        if (!t && d.clientName) {
          var nk = String(d.clientName).trim().toLowerCase();
          if (byName[nk]) t = byName[nk];
        }
        if (t) {
          t.controllers.push(d);
          if (d.online) t.onlineCount++;
        } else {
          unassigned.push(d);
        }
      });
      return { groups: groups, unassigned: unassigned };
    }
    function buildIotDeviceRowsHtml(list) {
      if (!list.length) return '<tr><td colspan="6" style="color:var(--muted)">No IoT controllers assigned yet.</td></tr>';
      return list.map(function(x) {
        var t = x.telemetry || {};
        var readings = [];
        if (t.temp != null) readings.push('Temp: ' + t.temp + ' °C');
        if (t.flow_lph != null) readings.push('Flow: ' + t.flow_lph + ' L/h');
        if (t.ph != null) readings.push('pH: ' + t.ph);
        var idArg = JSON.stringify(x.iotId).replace(/"/g, '&quot;');
        var secArg = JSON.stringify(x.deviceSecret).replace(/"/g, '&quot;');
        return '<tr>' +
          '<td><strong>' + esc(x.iotId) + '</strong><br><span style="color:var(--muted);font-size:12px">' + esc(x.name) + '</span></td>' +
          '<td><span class="pill ok">' + esc(x.roleLabel || 'General') + '</span></td>' +
          '<td><code>' + esc(x.pairPin) + '</code> <button type="button" class="btn ghost sm" onclick="copyPortalSecret(' + secArg + ')">Copy Secret</button></td>' +
          '<td><span class="pill ' + (x.online ? 'ok' : 'off') + '">' + (x.online ? 'Online' : 'Offline') + '</span></td>' +
          '<td>' + (readings.length ? esc(readings.join(' · ')) : '<span style="color:var(--muted)">No data</span>') + '</td>' +
          '<td><div style="display:flex;gap:6px"><button type="button" class="btn ghost sm" onclick="openEditIotModal(' + idArg + ')">Edit</button><button type="button" class="btn danger sm" onclick="delIotDev(' + idArg + ')">Delete</button></div></td>' +
        '</tr>';
      }).join('');
    }
    function renderIotClients() {
      var mapped = mapIotControllersToClients();
      var q = (document.getElementById('iot-q-search') ? document.getElementById('iot-q-search').value : '').toLowerCase().trim();
      var onTot = iotDevsCache.filter(function(d) { return d.online; }).length;
      document.getElementById('iot-k-clients').textContent = clientsCache.length;
      document.getElementById('iot-k-devs').textContent = iotDevsCache.length;
      document.getElementById('iot-k-on').textContent = onTot;
      document.getElementById('iot-k-un').textContent = mapped.unassigned.length;

      var listView = document.getElementById('iot-clients-view');
      var detView = document.getElementById('iot-detail-view');
      if (iotSelectedClientId) {
        var grp = mapped.groups.find(function(g) { return g.deviceId === iotSelectedClientId; });
        if (!grp) { iotSelectedClientId = ''; }
        else {
          listView.hidden = true;
          detView.hidden = false;
          document.getElementById('iot-d-title').textContent = (grp.client || grp.deviceId) + ' (' + grp.deviceId + ')';
          document.getElementById('iot-d-sub').textContent = 'License: ' + clientStatusFromRec(grp) + ' · ' + grp.controllers.length + ' controllers (' + grp.onlineCount + ' online)';
          document.getElementById('iot-client-devs-wrap').innerHTML = '<table><thead><tr><th>Controller</th><th>Purpose</th><th>PIN &amp; Secret</th><th>Status</th><th>Live Readings</th><th>Actions</th></tr></thead><tbody>' + buildIotDeviceRowsHtml(grp.controllers) + '</tbody></table>';
          return;
        }
      }
      detView.hidden = true;
      listView.hidden = false;

      var filtered = mapped.groups.filter(function(g) {
        if (!q) return true;
        return ([g.client, g.deviceId].concat(g.controllers.map(function(c) { return c.iotId + ' ' + c.name; })).join(' ').toLowerCase()).indexOf(q) >= 0;
      });
      var wrap = document.getElementById('iot-clients-wrap');
      if (!filtered.length) {
        wrap.innerHTML = '<div class="empty-state">No licensed clients match.</div>';
      } else {
        wrap.innerHTML = '<table><thead><tr><th>Client</th><th>Device ID</th><th>License</th><th>IoT Controllers</th><th>Actions</th></tr></thead><tbody>' +
          filtered.map(function(g) {
            var st = clientStatusFromRec(g);
            var cls = st === 'Active' ? 'ok' : (st === 'Blocked' ? 'blk' : 'exp');
            var didArg = JSON.stringify(g.deviceId).replace(/"/g, '&quot;');
            return '<tr>' +
              '<td><strong>' + esc(g.client || g.deviceId) + '</strong></td>' +
              '<td><code class="dev">' + esc(g.deviceId) + '</code></td>' +
              '<td><span class="pill ' + cls + '">' + st + '</span></td>' +
              '<td>' + g.controllers.length + ' (' + g.onlineCount + ' online)</td>' +
              '<td><button type="button" class="btn sm" onclick="openIotClient(' + didArg + ')">Manage IoT &rarr;</button></td>' +
            '</tr>';
          }).join('') +
        '</tbody></table>';
      }

      var unCard = document.getElementById('iot-unassigned-card');
      if (mapped.unassigned.length) {
        unCard.hidden = false;
        document.getElementById('iot-unassigned-wrap').innerHTML = '<table><thead><tr><th>Controller</th><th>Purpose</th><th>PIN &amp; Secret</th><th>Status</th><th>Live Readings</th><th>Actions</th></tr></thead><tbody>' + buildIotDeviceRowsHtml(mapped.unassigned) + '</tbody></table>';
      } else {
        unCard.hidden = true;
      }
    }
    function openIotClient(did) { iotSelectedClientId = String(did || '').toUpperCase(); renderIotClients(); }
    function closeIotClient() { iotSelectedClientId = ''; renderIotClients(); }
    async function loadIotPortal() {
      try {
        var r = await fetch('/api/iot-admin/devices');
        var d = await r.json();
        if (!r.ok) throw new Error(d.error || 'IoT server error');
        iotDevsCache = d.devices || [];
        renderIotClients();
      } catch (e) {
        document.getElementById('iot-clients-wrap').innerHTML = '<div class="empty-state">' + esc(e.message || 'Could not reach IoT server') + '</div>';
      }
    }
    async function createIotController() {
      var grp = clientsCache.find(function(c) { return String(c.deviceId || '').toUpperCase() === iotSelectedClientId; });
      if (!grp) return;
      var name = (document.getElementById('iot-new-name').value || '').trim();
      var mods = getCheckedPortalMods('#iot-new-mods');
      try {
        var r = await fetch('/api/iot-admin/devices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientName: grp.client, assignedDeviceId: grp.deviceId, name: name, modules: mods })
        });
        if (!r.ok) throw new Error('Create failed');
        document.getElementById('iot-new-name').value = '';
        toast('IoT controller created', 'ok');
        await loadIotPortal();
      } catch (e) { toast(e.message || 'Error', 'err'); }
    }
    function openEditIotModal(iotId) {
      var x = iotDevsCache.find(function(d) { return d.iotId === iotId; });
      if (!x) return;
      iotEditingId = iotId;
      document.getElementById('ei-title').textContent = 'Edit ' + iotId;
      var sel = document.getElementById('ei-client');
      var opts = '<option value="">-- Unassigned --</option>';
      clientsCache.forEach(function(c) { opts += '<option value="' + esc(c.deviceId) + '">' + esc(c.client) + ' (' + esc(c.deviceId) + ')</option>'; });
      sel.innerHTML = opts;
      sel.value = x.assignedDeviceId || '';
      document.getElementById('ei-name').value = x.name || '';
      var mods = x.modules || [];
      document.querySelectorAll('#ei-mods input[type=checkbox]').forEach(function(cb) { cb.checked = mods.indexOf(cb.value) >= 0; });
      document.getElementById('edit-iot-modal').hidden = false;
    }
    function closeEditIotModal() { document.getElementById('edit-iot-modal').hidden = true; }
    async function saveEditIot() {
      if (!iotEditingId) return;
      var did = document.getElementById('ei-client').value;
      var cli = clientsCache.find(function(c) { return String(c.deviceId || '').toUpperCase() === did; });
      await fetch('/api/iot-admin/devices/' + encodeURIComponent(iotEditingId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientName: cli ? cli.client : '',
          assignedDeviceId: cli ? cli.deviceId : '',
          name: document.getElementById('ei-name').value.trim(),
          modules: getCheckedPortalMods('#ei-mods')
        })
      });
      closeEditIotModal();
      toast('Controller updated', 'ok');
      await loadIotPortal();
    }
    async function delIotDev(iotId) {
      if (!confirm('Delete controller ' + iotId + '?')) return;
      await fetch('/api/iot-admin/devices/' + encodeURIComponent(iotId), { method: 'DELETE' });
      toast('Deleted ' + iotId, 'ok');
      await loadIotPortal();
    }

    function fmtSyncBytes(b) { if (!b) return '0 KB'; if (b < 1048576) return Math.max(1, Math.round(b / 1024)) + ' KB'; return (b / 1048576).toFixed(1) + ' MB'; }
    function populateSyncClientSelect(elId, selectedVal) {
      var sel = document.getElementById(elId);
      if (!sel) return;
      var opts = '<option value="">-- Optional / Any Licensed Client --</option>';
      clientsCache.forEach(function(c) { opts += '<option value="' + esc(c.deviceId) + '">' + esc(c.client) + ' (' + esc(c.deviceId) + ')</option>'; });
      sel.innerHTML = opts;
      if (selectedVal !== undefined) sel.value = selectedVal;
    }
    function renderSyncFarms() {
      var q = (document.getElementById('sync-q-search') ? document.getElementById('sync-q-search').value : '').toLowerCase().trim();
      var phonesTot = 0, bytesTot = 0;
      syncFarmsCache.forEach(function(f) { phonesTot += f.deviceCount || 0; bytesTot += f.dbSizeBytes || 0; });
      document.getElementById('sync-k-farms').textContent = syncFarmsCache.length;
      document.getElementById('sync-k-phones').textContent = phonesTot;
      document.getElementById('sync-k-size').textContent = fmtSyncBytes(bytesTot);

      var filtered = syncFarmsCache.filter(function(f) {
        if (!q) return true;
        return ([f.farmId, f.name, f.clientName, f.assignedDeviceId].concat((f.devices || []).map(function(d) { return d.deviceId + ' ' + d.label; })).join(' ').toLowerCase()).indexOf(q) >= 0;
      });
      var wrap = document.getElementById('sync-farms-wrap');
      if (!filtered.length) {
        wrap.innerHTML = '<div class="empty-state">No Farm Sync Groups created yet.</div>';
        return;
      }
      wrap.innerHTML = filtered.map(function(f) {
        var fidArg = JSON.stringify(f.farmId).replace(/"/g, '&quot;');
        var rows = (f.devices || []).length ? (f.devices || []).map(function(d) {
          var didArg = JSON.stringify(d.deviceId).replace(/"/g, '&quot;');
          return '<tr><td><code>' + esc(d.deviceId) + '</code></td><td><strong>' + esc(d.label || 'Phone') + '</strong></td><td>' + (d.lastSyncAt ? esc(d.lastSyncAt.slice(0, 19).replace('T', ' ')) : 'Never') + ' (seq ' + (d.lastSeq || 0) + ')</td><td><button type="button" class="btn danger sm" onclick="removeSyncSeat(' + fidArg + ',' + didArg + ')">Remove Seat</button></td></tr>';
        }).join('') : '<tr><td colspan="4" style="color:var(--muted)">No phones connected yet. Use Farm ID <strong>' + esc(f.farmId) + '</strong> &amp; PIN <code>' + esc(f.joinPin) + '</code> in mobile Settings &rarr; Cloud Team Sync.</td></tr>';
        return '<div class="card" style="margin-bottom:12px;border:1px solid var(--border)">' +
          '<div class="card-head"><div><strong>🌾 ' + esc(f.farmId) + ' · ' + esc(f.name) + '</strong> <span class="pill ok">' + f.deviceCount + '/' + f.maxDevices + ' Phones</span> <span class="pill off">' + fmtSyncBytes(f.dbSizeBytes) + ' SQLite</span><div style="font-size:12px;color:var(--muted);margin-top:4px">' + (f.clientName ? ('Owner: ' + esc(f.clientName) + ' · ') : '') + 'Join PIN: <code>' + esc(f.joinPin) + '</code></div></div>' +
          '<div class="btn-row"><button type="button" class="btn ghost sm" onclick="openEditSyncModal(' + fidArg + ')">Edit</button><button type="button" class="btn danger sm" onclick="deleteSyncFarm(' + fidArg + ')">Delete Group</button></div></div>' +
          '<div class="table-wrap"><table><thead><tr><th>Phone Device ID</th><th>Label</th><th>Last Sync</th><th>Actions</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
      }).join('');
    }
    async function loadSyncPortal() {
      populateSyncClientSelect('sync-new-client', document.getElementById('sync-new-client').value);
      try {
        var r = await fetch('/api/sync-admin/farms');
        var d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Sync server error');
        syncFarmsCache = d.farms || [];
        document.getElementById('sync-k-status').textContent = 'Online';
        renderSyncFarms();
      } catch (e) {
        document.getElementById('sync-k-status').textContent = 'Offline';
        document.getElementById('sync-farms-wrap').innerHTML = '<div class="empty-state">' + esc(e.message || 'Could not reach Cloud Sync server') + '</div>';
      }
    }
    async function createSyncFarm() {
      var did = document.getElementById('sync-new-client').value;
      var cli = clientsCache.find(function(c) { return String(c.deviceId || '').toUpperCase() === did; });
      var name = (document.getElementById('sync-new-name').value || '').trim();
      var maxDevices = Math.max(1, Math.min(50, parseInt(document.getElementById('sync-new-max').value, 10) || 4));
      var r = await fetch('/api/sync-admin/farms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name || (cli ? cli.client + ' Cloud' : 'Crab Farm Sector'), maxDevices: maxDevices, clientName: cli ? cli.client : '', assignedDeviceId: cli ? cli.deviceId : '' })
      });
      if (r.ok) {
        document.getElementById('sync-new-name').value = '';
        toast('Farm Sync Group created', 'ok');
        await loadSyncPortal();
      }
    }
    function openEditSyncModal(farmId) {
      var f = syncFarmsCache.find(function(x) { return x.farmId === farmId; });
      if (!f) return;
      syncEditingId = farmId;
      document.getElementById('es-title').textContent = 'Edit ' + farmId;
      populateSyncClientSelect('es-client', f.assignedDeviceId || '');
      document.getElementById('es-name').value = f.name || '';
      document.getElementById('es-max').value = f.maxDevices || 4;
      document.getElementById('es-pin').value = f.joinPin || '';
      document.getElementById('edit-sync-modal').hidden = false;
    }
    function closeEditSyncModal() { document.getElementById('edit-sync-modal').hidden = true; }
    async function saveEditSync() {
      if (!syncEditingId) return;
      var did = document.getElementById('es-client').value;
      var cli = clientsCache.find(function(c) { return String(c.deviceId || '').toUpperCase() === did; });
      await fetch('/api/sync-admin/farms/' + encodeURIComponent(syncEditingId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('es-name').value.trim(),
          maxDevices: Math.max(1, Math.min(50, parseInt(document.getElementById('es-max').value, 10) || 4)),
          joinPin: document.getElementById('es-pin').value.trim(),
          clientName: cli ? cli.client : '',
          assignedDeviceId: cli ? cli.deviceId : ''
        })
      });
      closeEditSyncModal();
      toast('Farm group updated', 'ok');
      await loadSyncPortal();
    }
    async function removeSyncSeat(farmId, devId) {
      if (!confirm('Disconnect ' + devId + ' from ' + farmId + '?')) return;
      await fetch('/api/sync-admin/farms/' + encodeURIComponent(farmId) + '/devices/' + encodeURIComponent(devId), { method: 'DELETE' });
      toast('Seat removed', 'ok');
      await loadSyncPortal();
    }
    async function deleteSyncFarm(farmId) {
      if (!confirm('Delete ' + farmId + ' and permanently delete its SQLite database?')) return;
      await fetch('/api/sync-admin/farms/' + encodeURIComponent(farmId), { method: 'DELETE' });
      toast('Deleted ' + farmId + ' and its SQLite DB', 'ok');
      await loadSyncPortal();
    }

    document.getElementById('host-label').textContent = location.host || '127.0.0.1:4545';
    initTimePickers();
    setExpiryPreset('month');
    loadClients();
    loadVersion();
    loadVersionHistory();
  </script>
</body>
</html>`;

const PRIVACY_POLICY_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Privacy Policy — Crab Farm (com.crabfarm.offline)</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      background: #f1f5f9;
      color: #0f172a;
      line-height: 1.6;
      padding: 28px 16px 56px;
    }
    .wrap {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 32px 28px;
      box-shadow: 0 8px 30px rgba(15, 23, 42, 0.06);
    }
    .badge {
      display: inline-block;
      background: #e0f2fe;
      color: #0369a1;
      font-weight: 700;
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 999px;
      margin-bottom: 10px;
    }
    h1 { margin: 0 0 6px; font-size: 26px; color: #0b1f3a; }
    .meta { color: #64748b; font-size: 13.5px; margin: 0 0 24px; }
    h2 { font-size: 18px; color: #0b1f3a; margin: 24px 0 8px; border-top: 1px solid #e2e8f0; padding-top: 18px; }
    p, li { font-size: 14.5px; color: #334155; }
    ul { padding-left: 20px; margin: 8px 0; }
    li { margin-bottom: 6px; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 6px; font-size: 13px; color: #0f172a; }
    a { color: #0284c7; }
    @media (max-width: 600px) { .wrap { padding: 22px 18px; } }
  </style>
</head>
<body>
  <main class="wrap">
    <span class="badge">Official Privacy Policy</span>
    <h1>Privacy Policy — Crab Farm</h1>
    <p class="meta">Package ID: <code>com.crabfarm.offline</code> · Developer: <strong>bMaker</strong> · Effective Date: 31 December 2026</p>

    <p>Crab Farm is an offline-first vertical and RAS mud crab farming operations application built by bMaker for authorized aquaculture farm organizations. This policy explains what information is stored locally on your device, what optional features transmit data to our servers, and how we protect it.</p>

    <h2>1. Local-First Device Storage</h2>
    <p>By default, farm operational records—including crab boxes, batch numbers, stocking dates, weights, moults, mortality logs, harvests, deliveries, and parameter presets—are stored locally in your device's SQLite database and app storage. You can export or restore local backups as JSON files at any time without creating an account.</p>

    <h2>2. Data Processed When Using Connected Features</h2>
    <p>Crab Farm transmits limited data over encrypted HTTPS connections only for workspace activation and optional connected features hosted on our own infrastructure (<code>bmaker.in</code>):</p>
    <ul>
      <li><strong>Device Identifier (<code>CRAB-XXXX-XXXX</code>):</strong> A random app-generated device ID used to verify your organization access key (<code>license.bmaker.in</code>), enforce Cloud Sync farm seat limits (<code>sync.bmaker.in</code>), pair farm IoT probes/controllers (<code>iot.bmaker.in</code>), and route chat messages (<code>chat.bmaker.in</code>).</li>
      <li><strong>Names (Optional):</strong> If you use Community or Personal Chat, your chosen display name is shown alongside your messages. If you enable Cloud Team Sync, your chosen device label and supplier/buyer party names entered in farm logs are synced with your authorized farm group.</li>
      <li><strong>In-App Chat Messages &amp; Moderation Reports (Optional):</strong> Community forum posts, 1-to-1 direct messages, and abuse/content reports you choose to send are transmitted to <code>chat.bmaker.in</code> so farm members can communicate and moderators can review reported content.</li>
      <li><strong>Harvest Documents, Photos &amp; Farm Notes (Optional):</strong> If you attach receipt files or images to harvest records or add notes inside boxes/harvests and explicitly connect Cloud Team Sync, those attachments (up to 128 KB per synced file) and notes are synced via <code>sync.bmaker.in</code> to other devices joined to the same Farm ID and PIN.</li>
    </ul>

    <h2>3. How Information Is Used</h2>
    <ul>
      <li>Strictly to operate core app features, verify organization workspace access, synchronize farm records across authorized team devices, pair IoT water-quality equipment, and enforce chat moderation/safety rules.</li>
      <li><strong>No Advertising or Data Sales:</strong> Crab Farm contains no third-party ad networks, does not collect the Android Advertising ID (<code>AD_ID</code>), does not use third-party analytics/crash trackers, and never sells or shares user data with third-party data brokers or marketers.</li>
    </ul>

    <h2>4. Data Security &amp; Encryption</h2>
    <p>All network requests between the Crab Farm mobile app and <code>*.bmaker.in</code> servers are encrypted in transit over HTTPS/TLS, and cleartext HTTP traffic is disabled at the Android network configuration level.</p>

    <h2>5. Target Audience (18+)</h2>
    <p>Crab Farm is designed for adult commercial aquaculture operators, farm managers, and staff aged 18 and over. It is not directed to minors.</p>

    <h2>6. Your Controls, Retention &amp; Data Deletion Requests</h2>
    <ul>
      <li><strong>In-App Controls:</strong> You can disconnect from Cloud Team Sync at any time in <em>Settings</em>, block or report chat users directly inside the <em>Chat</em> tab, and delete local farm records or uninstall the app to remove on-device data.</li>
      <li><strong>Server Data &amp; Support Inquiries:</strong> To request removal of synced Farm Group data, chat profile/messages, or organization activation records—or for any privacy questions—contact us by email at <a href="mailto:badusha235@gmail.com">badusha235@gmail.com</a> with your Device ID (<code>CRAB-XXXX-XXXX</code>) or Farm ID.</li>
    </ul>
  </main>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  // PUBLIC favicon so browser tab icon loads before & after login
  if (req.method === 'GET' && (urlPath === '/favicon.svg' || urlPath === '/favicon.ico')) {
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=86400'
    });
    return res.end(FAVICON_SVG);
  }

  // PUBLIC endpoint for mobile apps: GET /licenses/<DEVICE_ID>.json
  const licMatch = urlPath.match(/^\/licenses\/([A-Za-z0-9_-]+)\.json$/);
  if (req.method === 'GET' && licMatch) {
    const deviceId = licMatch[1].toUpperCase();
    const rec = loadClients().find(c => (c.deviceId || '').toUpperCase() === deviceId);
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (!rec) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'License not found for ' + deviceId }));
    }
    try {
      const reqUrl = new URL(req.url, 'http://localhost');
      recordClientPing(deviceId, reqUrl.searchParams.get('v'), reqUrl.searchParams.get('vc'));
    } catch (e) {}
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    return res.end(JSON.stringify({
      deviceId: rec.deviceId,
      code: rec.code,
      blocked: !!rec.blocked
    }, null, 2));
  }

  // PUBLIC endpoint for mobile apps: GET /app-version.json
  if (req.method === 'GET' && urlPath === '/app-version.json') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store'
    });
    return res.end(JSON.stringify(loadAppVersion(), null, 2));
  }

  // PUBLIC endpoint for direct APK downloads: GET /downloads/<file>.apk
  const dlMatch = urlPath.match(/^\/downloads\/([A-Za-z0-9._-]+\.apk)$/);
  if (req.method === 'GET' && dlMatch) {
    const filePath = path.join(DOWNLOADS_DIR, path.basename(dlMatch[1]));
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'APK file not found' }));
    }
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': stat.size,
      'Content-Disposition': 'attachment; filename="' + path.basename(dlMatch[1]) + '"',
      'Cache-Control': 'no-store'
    });
    return fs.createReadStream(filePath).pipe(res);
  }

  // Auth pages & session endpoints (public)
  if (req.method === 'GET' && urlPath === '/login') {
    if (isAuthenticated(req)) {
      res.writeHead(302, { Location: '/' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(LOGIN_HTML);
  }
  if (req.method === 'POST' && urlPath === '/api/login') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const creds = JSON.parse(body || '{}');
        if (safeEq(String(creds.username || '').trim(), ADMIN_USER) && safeEq(creds.password || '', ADMIN_PASS)) {
          const token = createSession();
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': SESSION_COOKIE + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000)
          });
          return res.end(JSON.stringify({ ok: true }));
        }
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid username or password' }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid request' }));
      }
    });
    return;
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

  // PUBLIC Privacy Policy page for Google Play Store & users
  if ((req.method === 'GET' || req.method === 'HEAD') && (
    urlPath === '/privacy' || urlPath === '/privacy/' ||
    urlPath === '/privacy-policy' || urlPath === '/privacy-policy/'
  )) {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(PRIVACY_POLICY_HTML);
  }

  // Protected admin routes
  if (!requireAdminAuth(req, res, urlPath)) return;

  if (req.method === 'GET' && urlPath === '/api/apk-info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(getApkInfo()));
  }
  if (req.method === 'POST' && urlPath === '/api/upload-apk') {
    const tmpPath = path.join(DOWNLOADS_DIR, DEFAULT_APK_FILENAME + '.tmp');
    const finalPath = path.join(DOWNLOADS_DIR, DEFAULT_APK_FILENAME);
    let total = 0;
    let aborted = false;
    const out = fs.createWriteStream(tmpPath);

    req.on('data', chunk => {
      if (aborted) return;
      total += chunk.length;
      if (total > MAX_APK_BYTES) {
        aborted = true;
        out.destroy();
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'APK exceeds 100 MB limit' }));
        return;
      }
      out.write(chunk);
    });
    req.on('error', () => {
      if (aborted) return;
      aborted = true;
      out.destroy();
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Upload stream error' }));
    });
    req.on('end', () => {
      if (aborted) return;
      out.end(() => {
        if (total === 0) {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e) {}
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Empty APK file' }));
        }
        try {
          let archivedAs = null;
          if (fs.existsSync(finalPath)) {
            if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
            const prevVerRaw = String(loadAppVersion().versionName || 'prev').trim();
            const safeVer = prevVerRaw.replace(/[^A-Za-z0-9._-]+/g, '_') || 'prev';
            let archiveName = 'apk_' + safeVer + '.apk';
            let archivePath = path.join(ARCHIVE_DIR, archiveName);
            if (fs.existsSync(archivePath)) {
              archiveName = 'apk_' + safeVer + '_' + Date.now() + '.apk';
              archivePath = path.join(ARCHIVE_DIR, archiveName);
            }
            fs.renameSync(finalPath, archivePath);
            archivedAs = archiveName;
          }
          fs.renameSync(tmpPath, finalPath);
          const info = getApkInfo();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(Object.assign({ ok: true, archivedAs }, info)));
        } catch (e) {
          try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (e2) {}
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Failed to save APK: ' + e.message }));
        }
      });
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/api/app-version') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(loadAppVersion()));
  }
  if (req.method === 'GET' && urlPath === '/api/app-version/history') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(loadVersionHistory()));
  }
  const vhDelMatch = urlPath.match(/^\/api\/app-version\/history\/(\d+)$/);
  if (req.method === 'DELETE' && vhDelMatch) {
    const idx = parseInt(vhDelMatch[1], 10);
    const updated = deleteVersionHistoryEntry(idx);
    if (!updated) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'History entry not found' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, history: updated }));
  }
  if (req.method === 'POST' && urlPath === '/api/app-version') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const saved = saveAppVersion(JSON.parse(body || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(saved));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (req.method === 'GET' && urlPath === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(HTML);
  }
  if (req.method === 'GET' && urlPath === '/api/clients') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(loadClients()));
  }
  const clientMatch = urlPath.match(/^\/api\/clients\/([A-Za-z0-9_-]+)$/);
  if (req.method === 'PUT' && clientMatch) {
    const oldId = clientMatch[1].toUpperCase();
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const list = loadClients();
        const prevRec = list.find(c => (c.deviceId || '').toUpperCase() === oldId);
        if (!prevRec) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Client not found' }));
        }
        const parsed = JSON.parse(body || '{}');
        const result = createLicense(parsed);
        const newId = (result.deviceId || '').toUpperCase();
        if (newId !== oldId) {
          const cleaned = list.filter(c => (c.deviceId || '').toUpperCase() !== oldId);
          fs.writeFileSync(CLIENTS_FILE, JSON.stringify(cleaned, null, 2), 'utf8');
        }
        saveClientRecord(result, {
          appVersion: prevRec.appVersion,
          appVersionCode: prevRec.appVersionCode,
          lastSeenAt: prevRec.lastSeenAt
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result, clients: loadClients() }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
  if (req.method === 'DELETE' && clientMatch) {
    const targetId = clientMatch[1].toUpperCase();
    const list = loadClients();
    const next = list.filter(c => (c.deviceId || '').toUpperCase() !== targetId);
    if (next.length === list.length) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Client not found' }));
    }
    fs.writeFileSync(CLIENTS_FILE, JSON.stringify(next, null, 2), 'utf8');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, clients: next }));
  }
  if (req.method === 'POST' && urlPath === '/api/generate') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      try {
        const result = createLicense(JSON.parse(body || '{}'));
        saveClientRecord(result);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  function proxyAdminBackend(req, res, serverBase, targetPath, user, pass, label) {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      const targetUrl = new URL(serverBase + targetPath);
      const client = targetUrl.protocol === 'https:' ? https : http;
      const authHeader = 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
      const headers = { Authorization: authHeader };
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      const proxyReq = client.request({
        hostname: targetUrl.hostname,
        port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
        path: targetUrl.pathname + targetUrl.search,
        method: req.method,
        headers,
        timeout: 5000
      }, proxyRes => {
        let out = '';
        proxyRes.on('data', c => out += c);
        proxyRes.on('end', () => {
          res.writeHead(proxyRes.statusCode || 502, { 'Content-Type': 'application/json' });
          res.end(out || '{}');
        });
      });
      proxyReq.on('error', () => {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: label + ' unreachable at ' + serverBase }));
      });
      proxyReq.on('timeout', () => {
        proxyReq.destroy();
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: label + ' timeout' }));
      });
      if (body) proxyReq.write(body);
      proxyReq.end();
    });
  }

  // Proxy Chat Control, IoT Controllers & Cloud Sync admin calls
  if (urlPath.startsWith('/api/chat-admin/')) {
    return proxyAdminBackend(req, res, CHAT_SERVER_BASE, '/api/admin/' + urlPath.slice('/api/chat-admin/'.length), CHAT_ADMIN_USER, CHAT_ADMIN_PASS, 'Chat server');
  }
  if (urlPath.startsWith('/api/iot-admin/')) {
    return proxyAdminBackend(req, res, IOT_SERVER_BASE, '/api/admin/' + urlPath.slice('/api/iot-admin/'.length), IOT_ADMIN_USER, IOT_ADMIN_PASS, 'IoT server');
  }
  if (urlPath.startsWith('/api/sync-admin/')) {
    return proxyAdminBackend(req, res, SYNC_SERVER_BASE, '/api/admin/' + urlPath.slice('/api/sync-admin/'.length), SYNC_ADMIN_USER, SYNC_ADMIN_PASS, 'Sync server');
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log('License Server running at http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT);
  console.log('Public endpoint: GET /licenses/<DEVICE_ID>.json');
});
