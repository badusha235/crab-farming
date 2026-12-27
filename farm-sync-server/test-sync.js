const http = require('http');
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function makeLicenseCode(clientName, deviceId) {
  const payload = {
    v: 1,
    c: clientName,
    d: deviceId,
    i: new Date().toISOString(),
    e: new Date(Date.now() + 30 * 86400000).toISOString(),
    b: false
  };
  return 'CRAB1-' + b64url(payload) + '.fakesig';
}

async function run() {
  const tmpData = path.join(__dirname, 'data_test_tmp');
  fs.rmSync(tmpData, { recursive: true, force: true });

  // 1. Mock license server
  const clients = [
    { client: 'Big Kochi Farm', deviceId: 'CRAB-AAA1-0001', blocked: false, code: makeLicenseCode('Big Kochi Farm', 'CRAB-AAA1-0001') },
    { client: 'Big Kochi Farm', deviceId: 'CRAB-AAA2-0002', blocked: false, code: makeLicenseCode('Big Kochi Farm', 'CRAB-AAA2-0002') },
    { client: 'Big Kochi Farm', deviceId: 'CRAB-AAA3-0003', blocked: false, code: makeLicenseCode('Big Kochi Farm', 'CRAB-AAA3-0003') },
    { client: 'Big Kochi Farm', deviceId: 'CRAB-AAA4-0004', blocked: false, code: makeLicenseCode('Big Kochi Farm', 'CRAB-AAA4-0004') },
    { client: 'Extra Phone', deviceId: 'CRAB-AAA5-0005', blocked: false, code: makeLicenseCode('Extra Phone', 'CRAB-AAA5-0005') }
  ];

  const licServer = http.createServer((req, res) => {
    const p = (req.url || '/').split('?')[0];
    if (p === '/api/clients') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(clients));
    }
    const m = p.match(/^\/licenses\/([A-Z0-9-]+)\.json$/);
    if (m) {
      const rec = clients.find(c => c.deviceId === m[1]);
      res.writeHead(rec ? 200 : 404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(rec || { error: 'Not found' }));
    }
    res.writeHead(404); res.end();
  });

  await new Promise(resolve => licServer.listen(4589, '127.0.0.1', resolve));

  // Spawn farm-sync-server with isolated PORT=4579 & temp SYNC_DATA_DIR
  const dataDir = tmpData;

  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: Object.assign({}, process.env, {
      PORT: '4579',
      HOST: '127.0.0.1',
      SYNC_DATA_DIR: dataDir,
      LICENSE_BASE: 'http://127.0.0.1:4589',
      ADMIN_USER: 'admin',
      ADMIN_PASS: 'testpass'
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Server start timeout')), 5000);
      srv.stdout.on('data', d => {
        if (String(d).includes('listening on')) { clearTimeout(t); resolve(); }
      });
      srv.stderr.on('data', d => console.error('ERR:', String(d)));
    });

    const base = 'http://127.0.0.1:4579';
    const authHdr = { 'Authorization': 'Basic ' + Buffer.from('admin:testpass').toString('base64'), 'Content-Type': 'application/json' };

    // Verify health & favicon & login
    const [rH, rFav, rLog] = await Promise.all([
      fetch(base + '/health'),
      fetch(base + '/favicon.svg'),
      fetch(base + '/login')
    ]);
    assert.strictEqual(rH.status, 200);
    assert.strictEqual(rFav.status, 200);
    assert.strictEqual(rLog.status, 200);

    // Admin creates FARM-1001 (maxDevices = 4)
    const rCreate = await fetch(base + '/api/admin/farms', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ name: 'Big Kochi Farm Sector A', maxDevices: 4, clientName: 'Big Kochi Farm', assignedDeviceId: 'CRAB-AAA1-0001' })
    });
    const dCreate = await rCreate.json();
    assert.strictEqual(rCreate.status, 200);
    const farm = dCreate.farm;
    assert.strictEqual(farm.farmId, 'FARM-1001');

    // Phone 1 joins & seeds Box 10
    const rJ1 = await fetch(base + '/api/sync/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'CRAB-AAA1-0001', farmId: 'FARM-1001', joinPin: farm.joinPin, label: 'Phone 1 Owner' })
    });
    const dJ1 = await rJ1.json();
    assert.strictEqual(rJ1.status, 200);
    assert.strictEqual(dJ1.needsSeed, true);

    const rSeed = await fetch(base + '/api/sync/seed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'CRAB-AAA1-0001',
        farmId: 'FARM-1001',
        ops: [
          { opId: 'p1-seed-1', entity: 'settings', recId: '1', deleted: false, data: { box_count: 500 }, updatedAt: '2026-12-27T10:00:00.000Z' },
          { opId: 'p1-seed-2', entity: 'box', recId: '10', deleted: false, data: { box: { box_no: 10, batch_no: 'B-10', status: 'growing', initial_weight_g: 250 } }, updatedAt: '2026-12-27T10:00:00.000Z' }
        ]
      })
    });
    const dSeed = await rSeed.json();
    assert.strictEqual(rSeed.status, 200);
    assert.strictEqual(dSeed.alreadySeeded, false);

    // Phones 2, 3, 4 join
    for (const [did, lbl] of [['CRAB-AAA2-0002', 'Phone 2'], ['CRAB-AAA3-0003', 'Phone 3'], ['CRAB-AAA4-0004', 'Phone 4']]) {
      const rJ = await fetch(base + '/api/sync/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: did, farmId: 'FARM-1001', joinPin: farm.joinPin, label: lbl })
      });
      const dJ = await rJ.json();
      assert.strictEqual(rJ.status, 200);
      assert.strictEqual(dJ.needsSeed, false);
    }

    // Phone 5 rejected cleanly (4-phone seat limit)
    const rJ5 = await fetch(base + '/api/sync/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'CRAB-AAA5-0005', farmId: 'FARM-1001', joinPin: farm.joinPin, label: 'Phone 5' })
    });
    assert.strictEqual(rJ5.status, 403);

    // Phone 2 pushes Box 20; Phone 3 pushes Dead Log; Phone 4 pulls snapshot + incremental
    const rSnap4 = await fetch(base + '/api/sync/snapshot?deviceId=CRAB-AAA4-0004&farmId=FARM-1001');
    const dSnap4 = await rSnap4.json();
    assert.strictEqual(dSnap4.records.length, 2);
    const seqBefore = dSnap4.latestSeq;

    await fetch(base + '/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'CRAB-AAA2-0002',
        farmId: 'FARM-1001',
        label: 'Phone 2',
        ops: [{ opId: 'p2-op-1', entity: 'box', recId: '20', deleted: false, data: { box: { box_no: 20, batch_no: 'B-20', status: 'growing', initial_weight_g: 310 } }, updatedAt: '2026-12-27T10:02:00.000Z' }]
      })
    });

    await fetch(base + '/api/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'CRAB-AAA3-0003',
        farmId: 'FARM-1001',
        label: 'Phone 3',
        ops: [{ opId: 'p3-op-1', entity: 'dead_log', recId: '301000000001', deleted: false, data: { id: 301000000001, box_no: 15, weight_g: 220, dead_date: '2026-12-27' }, updatedAt: '2026-12-27T10:03:00.000Z' }]
      })
    });

    const rPull4 = await fetch(base + '/api/sync/pull?deviceId=CRAB-AAA4-0004&farmId=FARM-1001&since=' + seqBefore);
    const dPull4 = await rPull4.json();
    assert.strictEqual(dPull4.changes.length, 2);
    const sqliteFile = path.join(dataDir, 'farms', 'FARM-1001.sqlite');
    assert.ok(fs.existsSync(sqliteFile));

    // Edit Farm Group (increase seats 4 -> 6, rename, new PIN)
    const rEdit = await fetch(base + '/api/admin/farms/FARM-1001', {
      method: 'PUT',
      headers: authHdr,
      body: JSON.stringify({ name: 'Big Kochi Updated', maxDevices: 6, joinPin: '998877' })
    });
    const dEdit = await rEdit.json();
    assert.strictEqual(rEdit.status, 200);
    assert.strictEqual(dEdit.farm.name, 'Big Kochi Updated');
    assert.strictEqual(dEdit.farm.maxDevices, 6);
    assert.strictEqual(dEdit.farm.joinPin, '998877');

    // Delete Farm Group -> removes registry entry AND .sqlite files from disk
    const rDel = await fetch(base + '/api/admin/farms/FARM-1001', { method: 'DELETE', headers: authHdr });
    assert.strictEqual(rDel.status, 200);
    assert.strictEqual(fs.existsSync(sqliteFile), false);

    console.log('ALL SYNC TESTS PASSED (4 phones synced, 5th seat blocked, edit & delete SQLite verified)');
  } finally {
    srv.kill();
    licServer.close();
    await new Promise(r => setTimeout(r, 300));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

run().catch(e => { console.error(e); process.exit(1); });
