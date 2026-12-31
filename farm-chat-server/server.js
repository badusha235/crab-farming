const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT, 10) || 4550;
const HOST = process.env.HOST || '0.0.0.0';
const LICENSE_BASE = String(process.env.LICENSE_BASE || 'https://license.bmaker.in').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'chat.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const ALLOWED_TOPICS = new Set(['Medicine & Health', 'Water Quality', 'Feeding', 'General']);
const MAX_MSG_LEN = 500;
const MAX_NICK_LEN = 24;
const MIN_NICK_LEN = 2;
const MAX_COMMUNITY_KEEP = 1000;
const MAX_DM_KEEP = 2000;
const MAX_REPORTS_KEEP = 500;
const RATE_LIMIT_MS = 2000;
const LICENSE_CACHE_MS = 60 * 1000;

const rateLimitMap = new Map();     // deviceId -> lastPostMs
const licenseCacheMap = new Map();  // deviceId -> { ok, checkedAt, reason }

function createEmptyDb() {
  return {
    seq: { community: 1, dm: 1, report: 1 },
    members: {},   // deviceId -> { deviceId, displayName, lastSeenAt, muted }
    community: [], // [{ id, deviceId, authorName, topic, text, createdAt }]
    dm: [],        // [{ id, fromDeviceId, toDeviceId, fromName, text, createdAt }]
    reports: []    // [{ id, reporterDeviceId, targetDeviceId, targetName, messageId, messageType, messageText, reason, createdAt }]
  };
}

let db = loadDb();

function loadDb() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return Object.assign(createEmptyDb(), parsed);
      }
    }
  } catch (e) {}
  return createEmptyDb();
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const tmp = DATA_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    } catch (e) {
      console.error('Failed to save chat.json:', e.message);
    }
  }, 250);
}

function cleanDeviceId(raw) {
  const s = String(raw || '').trim().toUpperCase();
  return /^CRAB-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(s) ? s : '';
}

function cleanText(raw, maxLen) {
  return String(raw || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, maxLen || MAX_MSG_LEN);
}

function cleanNickname(raw) {
  const s = cleanText(raw, MAX_NICK_LEN).replace(/\s+/g, ' ').trim();
  if (s.length < MIN_NICK_LEN) return '';
  return s;
}

function isNicknameTaken(nick, myDeviceId) {
  const lower = String(nick || '').trim().toLowerCase();
  if (!lower) return false;
  return Object.values(db.members).some(m =>
    m.deviceId !== myDeviceId &&
    String(m.displayName || '').trim().toLowerCase() === lower
  );
}

function safeEq(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAdmin(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const user = sep >= 0 ? decoded.slice(0, sep) : '';
    const pass = sep >= 0 ? decoded.slice(sep + 1) : '';
    return safeEq(user, ADMIN_USER) && safeEq(pass, ADMIN_PASS);
  }
  return false;
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let body = '';
    const limit = maxBytes || 16 * 1024;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      body += chunk;
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); }
      catch (e) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function checkRateLimit(deviceId) {
  const now = Date.now();
  const prev = rateLimitMap.get(deviceId) || 0;
  if (now - prev < RATE_LIMIT_MS) return false;
  rateLimitMap.set(deviceId, now);
  return true;
}

function fetchLicenseStatus(deviceId) {
  return new Promise(resolve => {
    const cached = licenseCacheMap.get(deviceId);
    if (cached && Date.now() - cached.checkedAt < LICENSE_CACHE_MS) {
      return resolve(cached);
    }
    const url = LICENSE_BASE + '/licenses/' + encodeURIComponent(deviceId) + '.json?t=' + Date.now();
    const client = url.startsWith('https://') ? https : http;
    const req = client.get(url, { timeout: 4000 }, resp => {
      let data = '';
      resp.on('data', c => { data += c; });
      resp.on('end', () => {
        if (resp.statusCode !== 200) {
          const out = { ok: false, checkedAt: Date.now(), reason: 'Active license required to send messages' };
          licenseCacheMap.set(deviceId, out);
          return resolve(out);
        }
        try {
          const parsed = JSON.parse(data);
          if (parsed && parsed.blocked) {
            const out = { ok: false, checkedAt: Date.now(), reason: 'This device is blocked' };
            licenseCacheMap.set(deviceId, out);
            return resolve(out);
          }
          const out = { ok: true, checkedAt: Date.now() };
          licenseCacheMap.set(deviceId, out);
          return resolve(out);
        } catch (e) {
          return resolve({ ok: false, checkedAt: Date.now(), reason: 'License verification failed' });
        }
      });
    });
    req.on('error', () => resolve({ ok: false, checkedAt: Date.now(), reason: 'Could not verify license' }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, checkedAt: Date.now(), reason: 'License check timeout' }); });
  });
}

function touchMember(deviceId, displayName) {
  const existing = db.members[deviceId] || { deviceId, displayName: deviceId, lastSeenAt: null, muted: false };
  const cleanName = cleanText(displayName, 40);
  if (cleanName) existing.displayName = cleanName;
  existing.lastSeenAt = new Date().toISOString();
  db.members[deviceId] = existing;
  scheduleSave();
  return existing;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization'
    });
    return res.end();
  }

  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
  const urlPath = parsedUrl.pathname;

  // Healthcheck
  if (req.method === 'GET' && urlPath === '/health') {
    return sendJson(res, 200, { ok: true, time: new Date().toISOString(), community: db.community.length, dm: db.dm.length });
  }

  // Register/update display name & presence
  if (req.method === 'POST' && urlPath === '/api/chat/profile') {
    try {
      const body = await readJsonBody(req);
      const deviceId = cleanDeviceId(body.deviceId);
      const nick = cleanNickname(body.displayName);
      if (!deviceId) return sendJson(res, 400, { error: 'Valid Device ID required' });
      if (!nick) return sendJson(res, 400, { error: 'Please enter a nickname (2–24 characters)' });
      if (isNicknameTaken(nick, deviceId)) return sendJson(res, 409, { error: 'This nickname is already taken. Please choose another.' });
      const member = touchMember(deviceId, nick);
      return sendJson(res, 200, { member });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // Directory of active farm members (for Personal Chat)
  if (req.method === 'GET' && urlPath === '/api/chat/members') {
    const me = cleanDeviceId(parsedUrl.searchParams.get('me'));
    if (me) touchMember(me);
    const list = Object.values(db.members)
      .filter(m => m.deviceId !== me)
      .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')))
      .slice(0, 100)
      .map(m => ({
        deviceId: m.deviceId,
        displayName: m.displayName || m.deviceId,
        lastSeenAt: m.lastSeenAt
      }));
    return sendJson(res, 200, { members: list });
  }

  // Lightweight unread count summary for badges & WhatsApp-style jump
  if (req.method === 'GET' && urlPath === '/api/chat/unread') {
    const me = cleanDeviceId(parsedUrl.searchParams.get('me'));
    const commAfter = parseInt(parsedUrl.searchParams.get('commAfter') || '0', 10) || 0;
    let dmAfterMap = {};
    try {
      const rawDm = parsedUrl.searchParams.get('dmAfter');
      if (rawDm) dmAfterMap = JSON.parse(rawDm) || {};
    } catch (e) {}

    let commUnread = 0;
    let latestCommId = 0;
    for (let i = 0; i < db.community.length; i++) {
      const m = db.community[i];
      if (m.id > latestCommId) latestCommId = m.id;
      if (m.id > commAfter && (!me || m.deviceId !== me)) commUnread++;
    }

    const peerMap = {};
    let dmUnreadTotal = 0;
    if (me) {
      for (let i = 0; i < db.dm.length; i++) {
        const m = db.dm[i];
        if (m.toDeviceId !== me) continue;
        const peer = m.fromDeviceId;
        const seenId = parseInt(dmAfterMap[peer] || '0', 10) || 0;
        let rec = peerMap[peer];
        if (!rec) {
          const mem = db.members[peer];
          rec = {
            deviceId: peer,
            name: (mem && mem.displayName) || m.fromName || peer,
            count: 0,
            latestId: 0,
            latestAt: m.createdAt
          };
          peerMap[peer] = rec;
        }
        if (m.id > rec.latestId) {
          rec.latestId = m.id;
          rec.latestAt = m.createdAt;
        }
        if (m.id > seenId) {
          rec.count++;
          dmUnreadTotal++;
        }
      }
    }

    const dmByPeer = Object.values(peerMap)
      .filter(p => p.count > 0)
      .sort((a, b) => b.latestId - a.latestId);

    return sendJson(res, 200, { commUnread, latestCommId, dmUnreadTotal, dmByPeer });
  }

  // Community Chat: GET
  if (req.method === 'GET' && urlPath === '/api/chat/community') {
    const topic = String(parsedUrl.searchParams.get('topic') || 'All').trim();
    const afterId = parseInt(parsedUrl.searchParams.get('after') || '0', 10) || 0;
    const msgs = db.community
      .filter(m => m.id > afterId && (topic === 'All' || m.topic === topic))
      .slice(-100);
    return sendJson(res, 200, { messages: msgs });
  }

  // Community Chat: POST
  if (req.method === 'POST' && urlPath === '/api/chat/community') {
    try {
      const body = await readJsonBody(req);
      const deviceId = cleanDeviceId(body.deviceId);
      const text = cleanText(body.text, MAX_MSG_LEN);
      const topic = ALLOWED_TOPICS.has(body.topic) ? body.topic : 'General';
      if (!deviceId) return sendJson(res, 400, { error: 'Valid Device ID required' });
      if (!text) return sendJson(res, 400, { error: 'Message cannot be empty' });

      const existing = db.members[deviceId];
      if (existing && existing.muted) return sendJson(res, 403, { error: 'You are muted from chat' });
      const nick = cleanNickname(body.authorName) || cleanNickname(existing && existing.displayName);
      if (!nick) return sendJson(res, 400, { error: 'Please set a nickname before chatting' });
      if (isNicknameTaken(nick, deviceId)) return sendJson(res, 409, { error: 'This nickname is already taken. Please choose another.' });
      if (!checkRateLimit(deviceId)) return sendJson(res, 429, { error: 'Please wait a moment before sending again' });

      const lic = await fetchLicenseStatus(deviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason });

      const member = touchMember(deviceId, nick);
      const msg = {
        id: db.seq.community++,
        deviceId,
        authorName: member.displayName || deviceId,
        topic,
        text,
        createdAt: new Date().toISOString()
      };
      db.community.push(msg);
      if (db.community.length > MAX_COMMUNITY_KEEP) {
        db.community = db.community.slice(-MAX_COMMUNITY_KEEP);
      }
      scheduleSave();
      return sendJson(res, 201, { message: msg });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // Direct Messages: GET
  if (req.method === 'GET' && urlPath === '/api/chat/dm') {
    const me = cleanDeviceId(parsedUrl.searchParams.get('me'));
    const peer = cleanDeviceId(parsedUrl.searchParams.get('peer'));
    const afterId = parseInt(parsedUrl.searchParams.get('after') || '0', 10) || 0;
    if (!me || !peer) return sendJson(res, 400, { error: 'Valid me and peer Device IDs required' });
    const msgs = db.dm.filter(m =>
      m.id > afterId &&
      ((m.fromDeviceId === me && m.toDeviceId === peer) || (m.fromDeviceId === peer && m.toDeviceId === me))
    ).slice(-100);
    return sendJson(res, 200, { messages: msgs });
  }

  // Direct Messages: POST
  if (req.method === 'POST' && urlPath === '/api/chat/dm') {
    try {
      const body = await readJsonBody(req);
      const fromDeviceId = cleanDeviceId(body.fromDeviceId);
      const toDeviceId = cleanDeviceId(body.toDeviceId);
      const text = cleanText(body.text, MAX_MSG_LEN);
      if (!fromDeviceId || !toDeviceId) return sendJson(res, 400, { error: 'Valid sender and recipient Device IDs required' });
      if (fromDeviceId === toDeviceId) return sendJson(res, 400, { error: 'Cannot message yourself' });
      if (!text) return sendJson(res, 400, { error: 'Message cannot be empty' });

      const existing = db.members[fromDeviceId];
      if (existing && existing.muted) return sendJson(res, 403, { error: 'You are muted from chat' });
      const nick = cleanNickname(body.fromName) || cleanNickname(existing && existing.displayName);
      if (!nick) return sendJson(res, 400, { error: 'Please set a nickname before chatting' });
      if (isNicknameTaken(nick, fromDeviceId)) return sendJson(res, 409, { error: 'This nickname is already taken. Please choose another.' });
      if (!checkRateLimit(fromDeviceId)) return sendJson(res, 429, { error: 'Please wait a moment before sending again' });

      const lic = await fetchLicenseStatus(fromDeviceId);
      if (!lic.ok) return sendJson(res, 403, { error: lic.reason });

      const member = touchMember(fromDeviceId, nick);
      const msg = {
        id: db.seq.dm++,
        fromDeviceId,
        toDeviceId,
        fromName: member.displayName || fromDeviceId,
        text,
        createdAt: new Date().toISOString()
      };
      db.dm.push(msg);
      if (db.dm.length > MAX_DM_KEEP) {
        db.dm = db.dm.slice(-MAX_DM_KEEP);
      }
      scheduleSave();
      return sendJson(res, 201, { message: msg });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // Report user or objectionable chat message (UGC compliance)
  if (req.method === 'POST' && urlPath === '/api/chat/report') {
    try {
      const body = await readJsonBody(req);
      const reporterDeviceId = cleanDeviceId(body.deviceId) || cleanText(body.deviceId, 32) || 'UNKNOWN';
      const targetDeviceId = cleanDeviceId(body.targetDeviceId) || cleanText(body.targetDeviceId, 32);
      const targetName = cleanText(body.targetName, 40) || targetDeviceId || 'User';
      const messageType = body.messageType === 'dm' ? 'dm' : 'community';
      const messageId = parseInt(body.messageId, 10) || null;
      const messageText = cleanText(body.messageText, MAX_MSG_LEN);
      const reason = cleanText(body.reason, 200) || 'Inappropriate content';
      if (!targetDeviceId && !messageText) {
        return sendJson(res, 400, { error: 'Target user or message is required' });
      }
      if (!Array.isArray(db.reports)) db.reports = [];
      if (!db.seq.report) db.seq.report = db.reports.length + 1;
      const rep = {
        id: db.seq.report++,
        reporterDeviceId,
        targetDeviceId,
        targetName,
        messageId,
        messageType,
        messageText,
        reason,
        createdAt: new Date().toISOString()
      };
      db.reports.push(rep);
      if (db.reports.length > MAX_REPORTS_KEEP) {
        db.reports = db.reports.slice(-MAX_REPORTS_KEEP);
      }
      scheduleSave();
      return sendJson(res, 201, { ok: true, report: rep });
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
  }

  // Admin moderation endpoints (Basic Auth via ADMIN_USER / ADMIN_PASS)
  if (urlPath.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return sendJson(res, 401, { error: 'Admin authentication required' });

    if (req.method === 'GET' && urlPath === '/api/admin/overview') {
      const members = Object.values(db.members)
        .slice()
        .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
      const community = db.community.slice().reverse().slice(0, 200);
      const reports = (db.reports || []).slice().reverse().slice(0, 100);
      return sendJson(res, 200, {
        stats: {
          community: db.community.length,
          dm: db.dm.length,
          members: members.length,
          reports: (db.reports || []).length
        },
        members,
        community,
        reports
      });
    }

    const delRepMatch = urlPath.match(/^\/api\/admin\/reports\/(\d+)$/);
    if (req.method === 'DELETE' && delRepMatch) {
      const rid = parseInt(delRepMatch[1], 10);
      db.reports = (db.reports || []).filter(r => r.id !== rid);
      scheduleSave();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'DELETE' && urlPath === '/api/admin/community/clear') {
      const cleared = db.community.length;
      db.community = [];
      scheduleSave();
      return sendJson(res, 200, { ok: true, cleared });
    }

    if (req.method === 'DELETE' && urlPath === '/api/admin/dm/clear') {
      const cleared = db.dm.length;
      db.dm = [];
      scheduleSave();
      return sendJson(res, 200, { ok: true, cleared });
    }

    const delMatch = urlPath.match(/^\/api\/admin\/community\/(\d+)$/);
    if (req.method === 'DELETE' && delMatch) {
      const id = parseInt(delMatch[1], 10);
      const before = db.community.length;
      db.community = db.community.filter(m => m.id !== id);
      if (db.community.length === before) return sendJson(res, 404, { error: 'Message not found' });
      scheduleSave();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && urlPath === '/api/admin/mute') {
      try {
        const body = await readJsonBody(req);
        const deviceId = cleanDeviceId(body.deviceId);
        if (!deviceId) return sendJson(res, 400, { error: 'Valid Device ID required' });
        const m = touchMember(deviceId);
        m.muted = !!body.muted;
        scheduleSave();
        return sendJson(res, 200, { ok: true, member: m });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('Farm Chat Server running at http://' + (HOST === '0.0.0.0' ? '127.0.0.1' : HOST) + ':' + PORT);
  console.log('License check base: ' + LICENSE_BASE);
});
