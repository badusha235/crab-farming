// Virtual ESP32 simulator for testing farm-iot-server & the mobile app without physical hardware.
// Usage: node sim-esp32.js [IOT-1001] [http://127.0.0.1:4560]

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const iotId = (process.argv[2] || process.env.IOT_ID || 'IOT-1001').toUpperCase();
const serverBase = String(process.argv[3] || process.env.IOT_SERVER || 'http://127.0.0.1:4560').replace(/\/+$/, '');
let deviceKey = process.env.IOT_KEY || '';

if (!deviceKey) {
  try {
    const dbPath = path.join(__dirname, 'data', 'iot.json');
    const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    if (db.devices && db.devices[iotId]) {
      deviceKey = db.devices[iotId].deviceSecret;
    }
  } catch (e) {}
}

if (!deviceKey) {
  console.error('Missing IOT_KEY. Run server.js once first or pass IOT_KEY=...');
  process.exit(1);
}

let temp = 28.4;
let flow = 1440;
const actuators = {
  flow: { on: true, level: 'Medium' },
  clean: { running: false, pct: 0 },
  air: { on: true, mode: 'Standard' },
  level: { level: 'Medium' }
};

function postJson(urlStr, payload) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const body = JSON.stringify(payload);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-IOT-ID': iotId,
        'X-IOT-KEY': deviceKey
      }
    }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data || '{}') });
        } catch (e) {
          resolve({ status: res.statusCode, data: {} });
        }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function applyCommand(cmd) {
  console.log('[SIM ESP32] Received command #' + cmd.id + ':', cmd.target, cmd.payload);
  const p = cmd.payload || {};
  if (cmd.target === 'flow') {
    if (typeof p.on === 'boolean') actuators.flow.on = p.on;
    if (p.level) actuators.flow.level = p.level;
  } else if (cmd.target === 'air') {
    if (typeof p.on === 'boolean') actuators.air.on = p.on;
    if (p.mode) actuators.air.mode = p.mode;
  } else if (cmd.target === 'level' && p.level) {
    actuators.level.level = p.level;
  } else if (cmd.target === 'clean') {
    actuators.clean.running = (p.action === 'start');
    actuators.clean.pct = actuators.clean.running ? 25 : 0;
  }
  await postJson(serverBase + '/api/device/ack', {
    commandId: cmd.id,
    status: 'applied',
    actuators
  });
}

async function tick() {
  temp = Number(Math.max(25.5, Math.min(31.5, temp + (Math.random() - 0.5) * 0.4)).toFixed(2));
  flow = actuators.flow.on
    ? Math.round(Math.max(900, Math.min(2100, flow + (Math.random() - 0.5) * 45)))
    : 0;

  try {
    const res = await postJson(serverBase + '/api/device/telemetry', {
      sensorName: 'Tank 1 (ESP32 Sim)',
      temp,
      flow_lph: flow,
      ph: null,
      do: null,
      salinity: null,
      nh3: null,
      actuators
    });
    console.log('[SIM ' + iotId + '] Sent -> Temp:', temp + '°C, Flow:', flow + ' L/h | HTTP', res.status);
    const cmds = (res.data && res.data.commands) || [];
    for (const c of cmds) {
      await applyCommand(c);
    }
  } catch (e) {
    console.error('[SIM ERROR]', e.message);
  }
}

console.log('Starting Virtual ESP32:', iotId, '->', serverBase);
tick();
setInterval(tick, 5000);
