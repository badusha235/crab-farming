// Standalone Offline Repository for Crab Box Register
// Replaces all server API calls with on-device SQLite (@capacitor-community/sqlite) + Filesystem (@capacitor/filesystem)
// and automatic localStorage fallback when previewed in a desktop browser.
(function (window) {
  'use strict';

  var DB_STORAGE_KEY = 'crab_offline_store_v1';
  var SQLITE_DB_NAME = 'crab_offline';
  var SYNC_CFG_KEY = 'crab_cloud_sync_v1';
  var SYNC_OUTBOX_KEY = 'crab_sync_outbox_v1';
  var SYNC_PREFIX_KEY = 'crab_sync_node_prefix_v1';
  var syncMutationListeners = [];
  var opCounter = 0;

  var DEFAULT_SPECIES = [
    'Mud crab (Scylla serrata)',
    'Orange mud crab (Scylla olivacea)',
    'Green mud crab',
    'Other'
  ];

  function createEmptyStore() {
    return {
      seq: {
        species: 5,
        deliveries: 1,
        inventory_crabs: 1,
        box_weights: 1,
        box_moults: 1,
        box_moves: 1,
        harvests: 1,
        harvest_items: 1,
        harvest_files: 1,
        monitor_readings: 1,
        dead_logs: 1
      },
      settings: {
        id: 1,
        app_title: 'Crab Box Register',
        farm_name: 'Vertical Crab Farm',
        logo_url: '',
        box_count: 40,
        box_format: '',
        box_format_mode: 'same_prefix',
        box_group_size: 50,
        temp_min: 26,
        temp_max: 32,
        ph_min: 7.5,
        ph_max: 8.5
      },
      species: DEFAULT_SPECIES.map(function (name, idx) { return { id: idx + 1, name: name }; }),
      batch_numbers_in_use: {},
      deliveries: [],
      inventory_crabs: [],
      boxes: {},
      box_weights: [],
      box_moults: [],
      box_moves: [],
      harvests: [],
      harvest_items: [],
      harvest_files: [],
      monitor_readings: [],
      dead_logs: []
    };
  }

  // Native SQLite bridge (CapacitorSQLite) with localStorage fallback
  var sqlitePlugin = null;
  var sqliteReady = false;
  var store = null;

  async function initNativeSqlite() {
    try {
      var cap = window.Capacitor;
      if (!cap || !cap.Plugins || !cap.Plugins.CapacitorSQLite) return false;
      sqlitePlugin = cap.Plugins.CapacitorSQLite;
      await sqlitePlugin.createConnection({
        database: SQLITE_DB_NAME,
        version: 1,
        encrypted: false,
        mode: 'no-encryption',
        readonly: false
      });
      await sqlitePlugin.open({ database: SQLITE_DB_NAME, readonly: false });
      await sqlitePlugin.execute({
        database: SQLITE_DB_NAME,
        statements: 'CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY, json TEXT NOT NULL, updated_at TEXT NOT NULL);'
      });
      var res = await sqlitePlugin.query({
        database: SQLITE_DB_NAME,
        statement: 'SELECT json FROM app_state WHERE id = 1;',
        values: []
      });
      if (res && res.values && res.values.length && res.values[0].json) {
        store = JSON.parse(res.values[0].json);
      }
      sqliteReady = true;
      return true;
    } catch (e) {
      sqliteReady = false;
      return false;
    }
  }

  function loadStoreSync() {
    if (store) return store;
    try {
      var raw = localStorage.getItem(DB_STORAGE_KEY);
      if (raw) {
        store = JSON.parse(raw);
      }
    } catch (e) {}
    if (!store) {
      store = createEmptyStore();
      persistStore();
    }
    return store;
  }

  function persistStore() {
    if (!store) return;
    var json = JSON.stringify(store);
    try {
      localStorage.setItem(DB_STORAGE_KEY, json);
    } catch (e) {}
    if (sqliteReady && sqlitePlugin) {
      sqlitePlugin.run({
        database: SQLITE_DB_NAME,
        statement: 'INSERT OR REPLACE INTO app_state (id, json, updated_at) VALUES (1, ?, ?);',
        values: [json, new Date().toISOString()]
      }).catch(function () {});
    }
  }

  function getSyncNodePrefix() {
    try {
      var existing = parseInt(localStorage.getItem(SYNC_PREFIX_KEY) || '', 10);
      if (existing >= 100 && existing <= 999) return existing;
      var devId = localStorage.getItem('crab_offline_device_id_v1') || '';
      var hash = 0;
      for (var i = 0; i < devId.length; i++) hash = ((hash * 31) + devId.charCodeAt(i)) % 900;
      var prefix = 100 + ((hash + Math.floor(Math.random() * 900)) % 900);
      localStorage.setItem(SYNC_PREFIX_KEY, String(prefix));
      return prefix;
    } catch (e) {
      return 100 + Math.floor(Math.random() * 900);
    }
  }

  function nextSyncId(s, seqKey) {
    if (!s.seq) s.seq = {};
    var cur = parseInt(s.seq[seqKey], 10) || 1;
    var prefix = getSyncNodePrefix();
    var minBase = prefix * 1000000000;
    var nextVal = cur >= minBase ? (cur + 1) : (minBase + cur);
    s.seq[seqKey] = nextVal;
    return nextVal;
  }

  function getSyncCfg() {
    try {
      var raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && p.farmId) ? p : null;
    } catch (e) { return null; }
  }

  function loadOutbox() {
    try {
      var raw = localStorage.getItem(SYNC_OUTBOX_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function saveOutbox(list) {
    try { localStorage.setItem(SYNC_OUTBOX_KEY, JSON.stringify(list || [])); } catch (e) {}
  }

  function queueSyncOp(entity, recId, deleted, dataObj) {
    var cfg = getSyncCfg();
    if (!cfg) return;
    var key = String(recId);
    var outbox = loadOutbox();
    var op = {
      opId: getSyncNodePrefix() + '-' + Date.now() + '-' + (++opCounter),
      entity: entity,
      recId: key,
      deleted: !!deleted,
      data: dataObj && typeof dataObj === 'object' ? JSON.parse(JSON.stringify(dataObj)) : {},
      updatedAt: new Date().toISOString()
    };
    var idx = outbox.findIndex(function (x) { return x.entity === entity && x.recId === key; });
    if (idx >= 0) outbox[idx] = op;
    else outbox.push(op);
    saveOutbox(outbox);
    syncMutationListeners.forEach(function (fn) {
      try { fn(outbox.length); } catch (e) {}
    });
  }

  function packBoxEntity(s, boxNo) {
    var b = s.boxes[boxNo];
    if (!b) return null;
    return {
      box: b,
      weights: (s.box_weights || []).filter(function (w) { return w.box_no === boxNo; }),
      moults: (s.box_moults || []).filter(function (m) { return m.box_no === boxNo; }),
      moves: (s.box_moves || []).filter(function (mv) { return mv.box_no === boxNo; })
    };
  }

  function packHarvestEntity(s, hid) {
    var h = (s.harvests || []).find(function (x) { return x.id === hid; });
    if (!h) return null;
    return {
      harvest: h,
      items: (s.harvest_items || []).filter(function (i) { return i.harvest_id === hid; }),
      files: (s.harvest_files || []).filter(function (f) { return f.harvest_id === hid; }).map(function (f) {
        return {
          id: f.id,
          harvest_id: f.harvest_id,
          file_name: f.file_name,
          file_url: (f.file_url && f.file_url.length <= 131072) ? f.file_url : '',
          size_bytes: f.size_bytes || 0
        };
      })
    };
  }

  function rebuildBatchNumbersMap(s) {
    var map = {};
    (s.inventory_crabs || []).forEach(function (c) {
      if (c && c.status === 'stock' && c.batch_no) map[String(c.batch_no).toLowerCase()] = true;
    });
    Object.keys(s.boxes || {}).forEach(function (k) {
      var b = s.boxes[k];
      if (b && b.batch_no) map[String(b.batch_no).toLowerCase()] = true;
    });
    s.batch_numbers_in_use = map;
  }

  function mergePartyHistoryLists(localArr, remoteArr) {
    var byKey = {};
    function ingest(arr) {
      if (!Array.isArray(arr)) return;
      arr.forEach(function (raw) {
        var clean = normPartyName(raw);
        if (!clean) return;
        var k = clean.toLowerCase();
        var prev = byKey[k];
        if (!prev) {
          byKey[k] = clean;
        } else {
          var prevUpper = prev !== prev.toLowerCase();
          var curUpper = clean !== clean.toLowerCase();
          if (!prevUpper && curUpper) byKey[k] = clean;
        }
      });
    }
    ingest(remoteArr);
    ingest(localArr);
    return Object.keys(byKey).map(function (k) { return byKey[k]; }).slice(0, 100);
  }

  function applyEntityToStore(s, entity, recId, deleted, data) {
    if (entity === 'settings') {
      if (!deleted && data && typeof data === 'object') {
        var mergedSellers = mergePartyHistoryLists(s.settings && s.settings.seller_history, data.seller_history);
        var mergedBuyers = mergePartyHistoryLists(s.settings && s.settings.buyer_history, data.buyer_history);
        s.settings = Object.assign({}, s.settings, data, {
          id: 1,
          seller_history: mergedSellers,
          buyer_history: mergedBuyers
        });
      }
      return;
    }
    if (entity === 'species') {
      var sid = parseInt(recId, 10);
      s.species = (s.species || []).filter(function (x) { return x.id !== sid; });
      if (!deleted && data && data.name) s.species.push(data);
      return;
    }
    if (entity === 'delivery') {
      var did = parseInt(recId, 10);
      s.deliveries = (s.deliveries || []).filter(function (x) { return x.id !== did; });
      if (!deleted && data && data.id) s.deliveries.push(data);
      return;
    }
    if (entity === 'crab') {
      var cid = parseInt(recId, 10);
      s.inventory_crabs = (s.inventory_crabs || []).filter(function (x) { return x.id !== cid; });
      if (!deleted && data && data.id) s.inventory_crabs.push(data);
      return;
    }
    if (entity === 'box') {
      var boxNo = parseInt(recId, 10);
      delete s.boxes[boxNo];
      s.box_weights = (s.box_weights || []).filter(function (w) { return w.box_no !== boxNo; });
      s.box_moults = (s.box_moults || []).filter(function (m) { return m.box_no !== boxNo; });
      s.box_moves = (s.box_moves || []).filter(function (mv) { return mv.box_no !== boxNo; });
      if (!deleted && data && data.box) {
        s.boxes[boxNo] = data.box;
        if (Array.isArray(data.weights)) s.box_weights = s.box_weights.concat(data.weights);
        if (Array.isArray(data.moults)) s.box_moults = s.box_moults.concat(data.moults);
        if (Array.isArray(data.moves)) s.box_moves = s.box_moves.concat(data.moves);
      }
      return;
    }
    if (entity === 'dead_log') {
      var dlid = parseInt(recId, 10);
      if (!Array.isArray(s.dead_logs)) s.dead_logs = [];
      s.dead_logs = s.dead_logs.filter(function (x) { return x.id !== dlid; });
      if (!deleted && data && data.id) s.dead_logs.push(data);
      return;
    }
    if (entity === 'harvest') {
      var hid = parseInt(recId, 10);
      s.harvests = (s.harvests || []).filter(function (x) { return x.id !== hid; });
      s.harvest_items = (s.harvest_items || []).filter(function (i) { return i.harvest_id !== hid; });
      s.harvest_files = (s.harvest_files || []).filter(function (f) { return f.harvest_id !== hid; });
      if (!deleted && data && data.harvest) {
        s.harvests.push(data.harvest);
        if (Array.isArray(data.items)) s.harvest_items = s.harvest_items.concat(data.items);
        if (Array.isArray(data.files)) s.harvest_files = s.harvest_files.concat(data.files);
      }
    }
  }

  var initPromise = (async function () {
    await initNativeSqlite();
    loadStoreSync();
    if (sqliteReady) persistStore();
  })();

  function cleanPhone(phone) {
    if (!phone) return '';
    var str = String(phone).replace(/\D/g, '');
    if (str.length === 12 && str.indexOf('91') === 0) str = str.slice(2);
    else if (str.length === 11 && str.indexOf('0') === 0) str = str.slice(1);
    return str;
  }

  function getUsedBatchMap(excludeCrabId, excludeBoxNo) {
    var s = loadStoreSync();
    var map = {};
    (s.inventory_crabs || []).forEach(function (c) {
      if (c.status === 'stock' && c.id !== excludeCrabId && c.batch_no) {
        map[String(c.batch_no).toLowerCase()] = 'Inventory';
      }
    });
    Object.keys(s.boxes || {}).forEach(function (k) {
      var b = s.boxes[k];
      if (b && b.box_no !== excludeBoxNo && b.batch_no) {
        map[String(b.batch_no).toLowerCase()] = 'Box ' + b.box_no;
      }
    });
    return map;
  }

  function assembleBox(b) {
    if (!b) return null;
    var s = loadStoreSync();
    var weights = (s.box_weights || []).filter(function (w) { return w.box_no === b.box_no; })
      .sort(function (a, c) { return (a.weighed_on || '').localeCompare(c.weighed_on || ''); });
    var moults = (s.box_moults || []).filter(function (m) { return m.box_no === b.box_no; })
      .map(function (m) { return m.moulted_on; });
    var moves = (s.box_moves || []).filter(function (mv) { return mv.box_no === b.box_no; });
    return Object.assign({}, b, { weights: weights, moults: moults, moves: moves });
  }

  function assembleHarvest(h) {
    var s = loadStoreSync();
    var items = (s.harvest_items || []).filter(function (i) { return i.harvest_id === h.id; });
    var files = (s.harvest_files || []).filter(function (f) { return f.harvest_id === h.id; });
    return Object.assign({}, h, { items: items, files: files });
  }

  function normPartyName(raw) {
    return String(raw || '').trim().replace(/\s+/g, ' ');
  }

  function resolveAndSavePartyName(s, historyKey, records, fieldName, rawName) {
    var clean = normPartyName(rawName);
    if (!clean) return '';
    var lower = clean.toLowerCase();
    if (!s.settings || typeof s.settings !== 'object') s.settings = {};
    var hist = Array.isArray(s.settings[historyKey]) ? s.settings[historyKey].slice() : [];

    var matched = '';
    for (var i = 0; i < hist.length; i++) {
      var hClean = normPartyName(hist[i]);
      if (hClean && hClean.toLowerCase() === lower) { matched = hClean; break; }
    }
    if (!matched && Array.isArray(records)) {
      for (var j = 0; j < records.length; j++) {
        var rClean = normPartyName(records[j] && records[j][fieldName]);
        if (rClean && rClean.toLowerCase() === lower) { matched = rClean; break; }
      }
    }

    // Keep existing canonical casing unless existing was all-lowercase and new input has uppercase
    var chosen = clean;
    if (matched) {
      var matchedHasUpper = matched !== matched.toLowerCase();
      var cleanHasUpper = clean !== clean.toLowerCase();
      chosen = (!matchedHasUpper && cleanHasUpper) ? clean : matched;
    }

    var nextHist = [chosen];
    hist.forEach(function (entry) {
      var ec = normPartyName(entry);
      if (ec && ec.toLowerCase() !== lower) nextHist.push(ec);
    });
    s.settings[historyKey] = nextHist.slice(0, 100);
    if (!matched) {
      queueSyncOp('settings', '1', false, s.settings);
    }
    return chosen;
  }

  function readFileAsBase64(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function (ev) { resolve(String(ev.target.result || '')); };
      r.onerror = function () { reject(new Error('Could not read file')); };
      r.readAsDataURL(file);
    });
  }

  var Api = {
    mode: 'synced',
    listeners: [],

    ready: function () { return initPromise; },

    getServerUrl: function () { return ''; },
    setServerUrl: function () {},
    resolveUrl: function (relPath) { return relPath; },

    onStatusChange: function (fn) { this.listeners.push(fn); },
    notifyStatus: function (status, info) {
      this.mode = status || 'synced';
      this.listeners.forEach(function (fn) { fn(this.mode, info || 'offline-sqlite'); }.bind(this));
    },

    checkConnection: async function () {
      await initPromise;
      this.notifyStatus('synced', sqliteReady ? 'device-sqlite' : 'device-local');
      return true;
    },

    // Settings & Species
    getSettings: async function () {
      await initPromise;
      return Object.assign({}, loadStoreSync().settings);
    },

    updateSettings: async function (patch) {
      await initPromise;
      var s = loadStoreSync();
      var cur = s.settings;
      s.settings = {
        id: 1,
        app_title: patch.app_title !== undefined ? (String(patch.app_title).trim() || 'Crab Box Register') : cur.app_title,
        farm_name: patch.farm_name !== undefined ? String(patch.farm_name).trim() : cur.farm_name,
        logo_url: patch.logo_url !== undefined ? String(patch.logo_url || '') : (cur.logo_url || ''),
        box_count: patch.box_count !== undefined ? Math.max(1, Math.min(1000, parseInt(patch.box_count, 10) || 40)) : cur.box_count,
        box_format: patch.box_format !== undefined ? String(patch.box_format || '').trim().slice(0, 10) : (cur.box_format || ''),
        box_format_mode: patch.box_format_mode !== undefined ? (patch.box_format_mode === 'per_group' ? 'per_group' : 'same_prefix') : (cur.box_format_mode || 'same_prefix'),
        box_group_size: patch.box_group_size !== undefined ? Math.max(1, Math.min(500, parseInt(patch.box_group_size, 10) || 50)) : (cur.box_group_size || 50),
        temp_min: patch.temp_min !== undefined ? patch.temp_min : cur.temp_min,
        temp_max: patch.temp_max !== undefined ? patch.temp_max : cur.temp_max,
        ph_min: patch.ph_min !== undefined ? patch.ph_min : cur.ph_min,
        ph_max: patch.ph_max !== undefined ? patch.ph_max : cur.ph_max
      };
      persistStore();
      queueSyncOp('settings', '1', false, s.settings);
      return Object.assign({}, s.settings);
    },

    getSpecies: async function () {
      await initPromise;
      return loadStoreSync().species.slice();
    },

    addSpecies: async function (name) {
      await initPromise;
      var s = loadStoreSync();
      var clean = String(name || '').trim();
      if (!clean) throw new Error('Species name is required');
      var existing = s.species.find(function (sp) { return sp.name.toLowerCase() === clean.toLowerCase(); });
      if (existing) return existing;
      var sp = { id: nextSyncId(s, 'species'), name: clean };
      s.species.push(sp);
      persistStore();
      queueSyncOp('species', sp.id, false, sp);
      return sp;
    },

    // Inventory
    getInventory: async function (filter) {
      await initPromise;
      var s = loadStoreSync();
      var delMap = {};
      (s.deliveries || []).forEach(function (d) { delMap[d.id] = d; });
      var list = (s.inventory_crabs || []).map(function (c) {
        var d = delMap[c.delivery_id];
        return Object.assign({}, c, {
          seller: d ? d.seller : '',
          date: d ? d.received_date : ''
        });
      });
      if (filter === 'stock' || filter === 'moved') {
        list = list.filter(function (c) { return c.status === filter; });
      }
      return list.sort(function (a, b) { return b.id - a.id; });
    },

    getDeliveries: async function () {
      await initPromise;
      var s = loadStoreSync();
      return (s.deliveries || []).map(function (d) {
        var crabs = (s.inventory_crabs || []).filter(function (c) { return c.delivery_id === d.id; });
        var totalWeightG = 0, totalCost = 0, inStock = 0, moved = 0;
        crabs.forEach(function (c) {
          totalWeightG += (c.weight_g || 0);
          if (typeof c.price === 'number') totalCost += c.price;
          if (c.status === 'stock') inStock++; else moved++;
        });
        return Object.assign({}, d, {
          crab_count: crabs.length,
          total_weight_g: totalWeightG,
          total_cost: totalCost,
          in_stock: inStock,
          moved: moved
        });
      }).sort(function (a, b) { return (b.received_date || '').localeCompare(a.received_date || '') || (b.id - a.id); });
    },

    removeDelivery: async function (id) {
      await initPromise;
      var s = loadStoreSync();
      var delId = parseInt(id, 10);
      var idx = s.deliveries.findIndex(function (d) { return d.id === delId; });
      if (idx === -1) throw new Error('Delivery not found');
      var removedCrabIds = [];
      s.inventory_crabs = s.inventory_crabs.filter(function (c) {
        if (c.delivery_id === delId) {
          removedCrabIds.push(c.id);
          if (c.status === 'stock' && c.batch_no) {
            delete s.batch_numbers_in_use[c.batch_no.toLowerCase()];
          }
          return false;
        }
        return true;
      });
      s.deliveries.splice(idx, 1);
      persistStore();
      queueSyncOp('delivery', delId, true, { id: delId });
      removedCrabIds.forEach(function (cid) { queueSyncOp('crab', cid, true, { id: cid }); });
      return { success: true };
    },

    getUsedBatches: async function (excludeCrab, excludeBox) {
      await initPromise;
      return getUsedBatchMap(excludeCrab ? parseInt(excludeCrab, 10) : null, excludeBox ? parseInt(excludeBox, 10) : null);
    },

    receiveCrabs: async function (seller, receivedDate, species, crabs) {
      await initPromise;
      var s = loadStoreSync();
      var sName = resolveAndSavePartyName(s, 'seller_history', s.deliveries, 'seller', seller);
      if (!sName) throw new Error('Seller name is required');
      if (!receivedDate) throw new Error('Received date is required');
      if (!Array.isArray(crabs) || !crabs.length) throw new Error('At least one crab is required');

      var usedMap = getUsedBatchMap(null, null);
      var seen = {};
      crabs.forEach(function (c, i) {
        var bn = String(c.batch_no || '').trim();
        var k = bn.toLowerCase();
        if (!bn) throw new Error('Batch number is required for crab ' + (i + 1));
        if (seen[k]) throw new Error('Duplicate batch number ' + bn + ' in delivery');
        if (usedMap[k]) throw new Error('Batch number ' + bn + ' is already used in ' + usedMap[k]);
        seen[k] = 1;
        var wg = parseInt(c.weight_g, 10);
        if (isNaN(wg) || wg <= 0 || wg > 10000000) throw new Error('Valid weight (<= 10,000 kg) is required for crab ' + (i + 1));
        if (c.price !== null && c.price !== undefined && c.price !== '') {
          var pr = parseFloat(c.price);
          if (isNaN(pr) || pr < 0) throw new Error('Price cannot be negative for crab ' + (i + 1));
          if (pr > 100000000) throw new Error('Price is too large for crab ' + (i + 1));
        }
      });

      var del = {
        id: nextSyncId(s, 'deliveries'),
        seller: sName,
        received_date: receivedDate,
        created_by: null,
        created_at: new Date().toISOString()
      };
      s.deliveries.push(del);

      var createdCrabs = crabs.map(function (c) {
        var bn = String(c.batch_no).trim();
        var expDays = (c.expected_days !== null && c.expected_days !== undefined && c.expected_days !== '')
          ? Math.max(1, parseInt(c.expected_days, 10) || 0) : null;
        var row = {
          id: nextSyncId(s, 'inventory_crabs'),
          delivery_id: del.id,
          batch_no: bn,
          species: c.species || species || DEFAULT_SPECIES[0],
          sex: c.sex === 'M' || c.sex === 'F' ? c.sex : null,
          weight_g: parseInt(c.weight_g, 10),
          price: c.price !== null && c.price !== undefined && c.price !== '' ? parseFloat(c.price) : null,
          expected_days: expDays,
          status: 'stock',
          moved_to_box: null,
          moved_date: null,
          notes: c.notes ? String(c.notes).trim() : ''
        };
        s.inventory_crabs.push(row);
        s.batch_numbers_in_use[bn.toLowerCase()] = true;
        return row;
      });

      persistStore();
      queueSyncOp('delivery', del.id, false, del);
      createdCrabs.forEach(function (row) { queueSyncOp('crab', row.id, false, row); });
      var totalWeightG = 0, totalCost = 0;
      createdCrabs.forEach(function (row) {
        totalWeightG += (row.weight_g || 0);
        if (typeof row.price === 'number') totalCost += row.price;
      });
      return {
        delivery: Object.assign({}, del, {
          crab_count: createdCrabs.length,
          total_weight_g: totalWeightG,
          total_cost: totalCost,
          in_stock: createdCrabs.length,
          moved: 0
        }),
        crabs: createdCrabs.map(function (row) {
          return Object.assign({}, row, { seller: del.seller, date: del.received_date });
        })
      };
    },

    updateInventoryCrab: async function (id, patch) {
      await initPromise;
      var s = loadStoreSync();
      var cid = parseInt(id, 10);
      var crab = s.inventory_crabs.find(function (c) { return c.id === cid; });
      if (!crab) throw new Error('Crab not found');

      if (patch.batch_no !== undefined) {
        var bn = String(patch.batch_no).trim();
        if (!bn) throw new Error('Batch number is required');
        var used = getUsedBatchMap(cid, null);
        if (used[bn.toLowerCase()]) throw new Error('Batch number ' + bn + ' is already used in ' + used[bn.toLowerCase()]);
        delete s.batch_numbers_in_use[crab.batch_no.toLowerCase()];
        crab.batch_no = bn;
        s.batch_numbers_in_use[bn.toLowerCase()] = true;
      }
      if (patch.weight_g !== undefined) {
        var wg = parseInt(patch.weight_g, 10);
        if (isNaN(wg) || wg <= 0 || wg > 10000000) throw new Error('Weight must be positive and <= 10,000 kg');
        crab.weight_g = wg;
      }
      if (patch.price !== undefined) {
        if (patch.price !== null && patch.price !== '') {
          var pVal = parseFloat(patch.price);
          if (isNaN(pVal) || pVal < 0) throw new Error('Price cannot be negative');
          if (pVal > 100000000) throw new Error('Price cannot exceed ₹10,00,00,000');
          crab.price = pVal;
        } else {
          crab.price = null;
        }
      }
      if (patch.sex !== undefined) crab.sex = (patch.sex === 'M' || patch.sex === 'F') ? patch.sex : null;
      if (patch.species !== undefined) crab.species = patch.species;
      if (patch.notes !== undefined) crab.notes = String(patch.notes || '').trim();

      persistStore();
      queueSyncOp('crab', crab.id, false, crab);
      var del = (s.deliveries || []).find(function (d) { return d.id === crab.delivery_id; });
      return Object.assign({}, crab, {
        seller: del ? del.seller : '',
        date: del ? del.received_date : ''
      });
    },

    removeInventoryCrab: async function (id) {
      await initPromise;
      var s = loadStoreSync();
      var cid = parseInt(id, 10);
      var idx = s.inventory_crabs.findIndex(function (c) { return c.id === cid; });
      if (idx === -1) throw new Error('Crab not found');
      var crab = s.inventory_crabs[idx];
      if (crab.status === 'stock' && crab.batch_no) {
        delete s.batch_numbers_in_use[crab.batch_no.toLowerCase()];
      }
      s.inventory_crabs.splice(idx, 1);
      persistStore();
      queueSyncOp('crab', cid, true, { id: cid });
      return { success: true };
    },

    moveToBoxes: async function (stockDate, assignments) {
      await initPromise;
      var s = loadStoreSync();
      if (!stockDate) throw new Error('Stocking date is required');
      if (!Array.isArray(assignments) || !assignments.length) throw new Error('No assignments provided');

      var moved = [];
      assignments.forEach(function (a) {
        var crab = s.inventory_crabs.find(function (c) { return c.id === a.crab_id; });
        if (!crab) throw new Error('Crab #' + a.crab_id + ' not found');
        if (crab.status === 'moved') throw new Error('Crab ' + crab.batch_no + ' is already moved');
        var boxNo = parseInt(a.box_no, 10);
        if (isNaN(boxNo) || boxNo < 1 || boxNo > 1000) throw new Error('Invalid box number ' + a.box_no);
        if (s.boxes[boxNo]) throw new Error('Box ' + boxNo + ' is already occupied');

        var del = s.deliveries.find(function (d) { return d.id === crab.delivery_id; });
        var sourceLabel = del ? (del.seller + ' · ' + del.received_date) : 'Stocked';
        var expDays = (a.expected_days !== undefined && a.expected_days !== null && a.expected_days !== '')
          ? Math.max(1, parseInt(a.expected_days, 10) || 0)
          : (crab.expected_days || null);

        s.boxes[boxNo] = {
          box_no: boxNo,
          status: 'growing',
          size: null,
          species: crab.species || DEFAULT_SPECIES[0],
          sex: crab.sex || null,
          batch_no: crab.batch_no,
          cost: crab.price !== undefined ? crab.price : null,
          source: sourceLabel,
          stock_date: stockDate,
          initial_weight_g: crab.weight_g,
          expected_days: expDays,
          end_date: null,
          notes: crab.notes || '',
          updated_at: new Date().toISOString()
        };

        crab.status = 'moved';
        crab.moved_to_box = boxNo;
        crab.moved_date = stockDate;
        moved.push({ box_no: boxNo, status: 'growing', batch_no: crab.batch_no, crab_id: crab.id });
      });

      persistStore();
      moved.forEach(function (mv) {
        var movedCrab = s.inventory_crabs.find(function (c) { return c.id === mv.crab_id; });
        if (movedCrab) queueSyncOp('crab', movedCrab.id, false, movedCrab);
        var packed = packBoxEntity(s, mv.box_no);
        if (packed) queueSyncOp('box', mv.box_no, false, packed);
      });
      return { success: true, moved: moved };
    },

    // Boxes
    getBoxes: async function () {
      await initPromise;
      var s = loadStoreSync();
      return Object.keys(s.boxes || {}).map(function (k) {
        return assembleBox(s.boxes[k]);
      }).sort(function (a, b) { return a.box_no - b.box_no; });
    },

    getBox: async function (num) {
      await initPromise;
      var s = loadStoreSync();
      var b = s.boxes[parseInt(num, 10)];
      if (!b) throw new Error('Box ' + num + ' is empty');
      return assembleBox(b);
    },

    saveBox: async function (num, data) {
      await initPromise;
      var s = loadStoreSync();
      var boxNo = parseInt(num, 10);
      if (isNaN(boxNo) || boxNo < 1 || boxNo > 1000) throw new Error('Box number must be 1 to 1000');

      var existing = s.boxes[boxNo];
      var status = data.status || (existing ? existing.status : 'growing');

      var w0 = data.initial_weight_g !== undefined ? parseInt(data.initial_weight_g, 10) : (existing ? existing.initial_weight_g : NaN);
      if (isNaN(w0) || w0 <= 0) throw new Error('Initial weight must be positive');

      var bn = data.batch_no !== undefined ? (data.batch_no ? String(data.batch_no).trim() : null) : (existing ? existing.batch_no : null);
      if (bn) {
        var used = getUsedBatchMap(null, boxNo);
        if (used[bn.toLowerCase()]) throw new Error('Batch number ' + bn + ' is already used in ' + used[bn.toLowerCase()]);
        if (existing && existing.batch_no && existing.batch_no !== bn) {
          delete s.batch_numbers_in_use[existing.batch_no.toLowerCase()];
        }
        s.batch_numbers_in_use[bn.toLowerCase()] = true;
      }

      var ended = status === 'harvest' || status === 'dead';
      var expDays = data.expected_days !== undefined
        ? (data.expected_days !== null && data.expected_days !== '' ? Math.max(1, parseInt(data.expected_days, 10) || 0) : null)
        : (existing && existing.expected_days !== undefined ? existing.expected_days : null);

      s.boxes[boxNo] = {
        box_no: boxNo,
        status: status,
        size: data.size !== undefined ? (data.size || null) : (existing ? existing.size : null),
        species: data.species !== undefined ? data.species : (existing ? existing.species : DEFAULT_SPECIES[0]),
        sex: data.sex !== undefined ? (data.sex || null) : (existing ? existing.sex : null),
        batch_no: bn,
        cost: data.cost !== undefined ? (data.cost !== null && data.cost !== '' ? parseFloat(data.cost) : null) : (existing ? existing.cost : null),
        source: data.source !== undefined ? String(data.source || '').trim() : (existing ? existing.source : ''),
        stock_date: data.stock_date !== undefined ? data.stock_date : (existing ? existing.stock_date : new Date().toISOString().slice(0, 10)),
        initial_weight_g: w0,
        expected_days: expDays,
        end_date: ended ? (data.end_date || (existing && existing.end_date ? existing.end_date : new Date().toISOString().slice(0, 10))) : null,
        notes: data.notes !== undefined ? String(data.notes || '').trim() : (existing ? existing.notes : ''),
        updated_at: new Date().toISOString()
      };

      if (Array.isArray(data.weights)) {
        s.box_weights = s.box_weights.filter(function (w) { return w.box_no !== boxNo; });
        data.weights.forEach(function (w) {
          if (w.weighed_on && w.weight_g) {
            s.box_weights.push({
              id: nextSyncId(s, 'box_weights'),
              box_no: boxNo,
              weighed_on: w.weighed_on,
              weight_g: parseInt(w.weight_g, 10)
            });
          }
        });
      }

      if (Array.isArray(data.moults)) {
        s.box_moults = s.box_moults.filter(function (m) { return m.box_no !== boxNo; });
        data.moults.forEach(function (mDate) {
          if (mDate) {
            s.box_moults.push({ id: nextSyncId(s, 'box_moults'), box_no: boxNo, moulted_on: mDate });
          }
        });
      }

      // Permanent mortality history: record dead crabs so emptying/reusing a box keeps chart history
      if (!Array.isArray(s.dead_logs)) s.dead_logs = [];
      if (!s.seq.dead_logs) s.seq.dead_logs = s.dead_logs.length + 1;
      var savedBox = s.boxes[boxNo];
      var addedDeadLog = null;
      var removedDeadIds = [];
      if (status === 'dead') {
        var boxWs = (s.box_weights || []).filter(function (w) { return w.box_no === boxNo; })
          .sort(function (a, b) { return String(a.weighed_on).localeCompare(String(b.weighed_on)); });
        var lastWg = boxWs.length ? Number(boxWs[boxWs.length - 1].weight_g) : savedBox.initial_weight_g;
        var alreadyLogged = s.dead_logs.some(function (dl) {
          return dl.box_no === boxNo && dl.dead_date === savedBox.end_date && (dl.batch_no || '') === (savedBox.batch_no || '') && !dl.cleared;
        });
        if (!alreadyLogged) {
          addedDeadLog = {
            id: nextSyncId(s, 'dead_logs'),
            box_no: boxNo,
            batch_no: savedBox.batch_no || null,
            species: savedBox.species || DEFAULT_SPECIES[0],
            weight_g: lastWg || savedBox.initial_weight_g,
            cost: savedBox.cost !== null ? Number(savedBox.cost) : null,
            stock_date: savedBox.stock_date || null,
            dead_date: savedBox.end_date || new Date().toISOString().slice(0, 10),
            notes: savedBox.notes || '',
            cleared: false,
            created_at: new Date().toISOString()
          };
          s.dead_logs.push(addedDeadLog);
        }
      } else if (existing && existing.status === 'dead') {
        // Box revived from dead -> remove un-cleared log for that dead status
        s.dead_logs = s.dead_logs.filter(function (dl) {
          if (dl.box_no === boxNo && dl.dead_date === existing.end_date && !dl.cleared) {
            removedDeadIds.push(dl.id);
            return false;
          }
          return true;
        });
      }

      persistStore();
      var packedSave = packBoxEntity(s, boxNo);
      if (packedSave) queueSyncOp('box', boxNo, false, packedSave);
      if (addedDeadLog) queueSyncOp('dead_log', addedDeadLog.id, false, addedDeadLog);
      removedDeadIds.forEach(function (did) { queueSyncOp('dead_log', did, true, { id: did }); });
      return assembleBox(s.boxes[boxNo]);
    },

    deleteBox: async function (num) {
      await initPromise;
      var s = loadStoreSync();
      var boxNo = parseInt(num, 10);
      var b = s.boxes[boxNo];
      if (!Array.isArray(s.dead_logs)) s.dead_logs = [];
      if (!s.seq.dead_logs) s.seq.dead_logs = s.dead_logs.length + 1;
      var changedDeadLog = null;
      if (b && b.status === 'dead') {
        var boxWs = (s.box_weights || []).filter(function (w) { return w.box_no === boxNo; })
          .sort(function (a, b2) { return String(a.weighed_on).localeCompare(String(b2.weighed_on)); });
        var lastWg = boxWs.length ? Number(boxWs[boxWs.length - 1].weight_g) : b.initial_weight_g;
        var matched = s.dead_logs.find(function (dl) {
          return dl.box_no === boxNo && dl.dead_date === b.end_date && (dl.batch_no || '') === (b.batch_no || '') && !dl.cleared;
        });
        if (matched) {
          matched.cleared = true;
          changedDeadLog = matched;
        } else {
          changedDeadLog = {
            id: nextSyncId(s, 'dead_logs'),
            box_no: boxNo,
            batch_no: b.batch_no || null,
            species: b.species || DEFAULT_SPECIES[0],
            weight_g: lastWg || b.initial_weight_g,
            cost: b.cost !== null ? Number(b.cost) : null,
            stock_date: b.stock_date || null,
            dead_date: b.end_date || new Date().toISOString().slice(0, 10),
            notes: b.notes || '',
            cleared: true,
            created_at: new Date().toISOString()
          };
          s.dead_logs.push(changedDeadLog);
        }
      }
      if (b && b.batch_no) {
        delete s.batch_numbers_in_use[b.batch_no.toLowerCase()];
      }
      delete s.boxes[boxNo];
      s.box_weights = s.box_weights.filter(function (w) { return w.box_no !== boxNo; });
      s.box_moults = s.box_moults.filter(function (m) { return m.box_no !== boxNo; });
      s.box_moves = s.box_moves.filter(function (mv) { return mv.box_no !== boxNo; });
      persistStore();
      queueSyncOp('box', boxNo, true, { box_no: boxNo });
      if (changedDeadLog) queueSyncOp('dead_log', changedDeadLog.id, false, changedDeadLog);
      return { success: true };
    },

    getDeadLogs: async function () {
      await initPromise;
      var s = loadStoreSync();
      var logs = (s.dead_logs || []).slice();
      Object.keys(s.boxes || {}).forEach(function (k) {
        var b = s.boxes[k];
        if (!b || b.status !== 'dead') return;
        var exists = logs.some(function (dl) {
          return dl.box_no === b.box_no && dl.dead_date === b.end_date && (dl.batch_no || '') === (b.batch_no || '') && !dl.cleared;
        });
        if (!exists) {
          var boxWs = (s.box_weights || []).filter(function (w) { return w.box_no === b.box_no; })
            .sort(function (a, b2) { return String(a.weighed_on).localeCompare(String(b2.weighed_on)); });
          logs.push({
            id: 0,
            box_no: b.box_no,
            batch_no: b.batch_no || null,
            species: b.species || DEFAULT_SPECIES[0],
            weight_g: boxWs.length ? Number(boxWs[boxWs.length - 1].weight_g) : b.initial_weight_g,
            cost: b.cost !== null ? Number(b.cost) : null,
            stock_date: b.stock_date || null,
            dead_date: b.end_date || (b.updated_at ? String(b.updated_at).slice(0, 10) : ''),
            notes: b.notes || '',
            cleared: false
          });
        }
      });
      return logs.sort(function (a, b) {
        return String(b.dead_date || '').localeCompare(String(a.dead_date || '')) || (b.id - a.id);
      });
    },

    moveBox: async function (fromNum, toNum) {
      await initPromise;
      var s = loadStoreSync();
      var from = parseInt(fromNum, 10);
      var to = parseInt(toNum, 10);
      if (isNaN(to) || to < 1 || to > 1000) throw new Error('Target box must be 1 to 1000');
      var src = s.boxes[from];
      if (!src) throw new Error('Source box ' + from + ' is empty');
      if (s.boxes[to]) throw new Error('Box ' + to + ' is already occupied');

      s.boxes[to] = Object.assign({}, src, { box_no: to, updated_at: new Date().toISOString() });
      delete s.boxes[from];

      s.box_weights.forEach(function (w) { if (w.box_no === from) w.box_no = to; });
      s.box_moults.forEach(function (m) { if (m.box_no === from) m.box_no = to; });
      s.box_moves.forEach(function (mv) { if (mv.box_no === from) mv.box_no = to; });
      s.box_moves.push({
        id: nextSyncId(s, 'box_moves'),
        box_no: to,
        from_box: from,
        to_box: to,
        moved_on: new Date().toISOString().slice(0, 10)
      });

      var updatedCrabs = [];
      if (src.batch_no) {
        s.inventory_crabs.forEach(function (c) {
          if (c.batch_no === src.batch_no && c.status === 'moved') {
            c.moved_to_box = to;
            updatedCrabs.push(c);
          }
        });
      }

      persistStore();
      queueSyncOp('box', from, true, { box_no: from });
      var packedDest = packBoxEntity(s, to);
      if (packedDest) queueSyncOp('box', to, false, packedDest);
      updatedCrabs.forEach(function (c) { queueSyncOp('crab', c.id, false, c); });
      return assembleBox(s.boxes[to]);
    },

    // Harvests
    getHarvests: async function () {
      await initPromise;
      var s = loadStoreSync();
      return (s.harvests || []).map(assembleHarvest)
        .sort(function (a, b) { return (b.harvest_date || '').localeCompare(a.harvest_date || '') || (b.id - a.id); });
    },

    createHarvest: async function (data, selectedEntries) {
      await initPromise;
      var s = loadStoreSync();
      if (!data.harvest_date) throw new Error('Harvest date is required');
      if (!Array.isArray(selectedEntries) || !selectedEntries.length) {
        throw new Error('At least one box in Harvest status must be selected');
      }

      function shortSizeLabel(sz) {
        var map = {
          'Jumbo / XXL': 'XXL',
          'Extra Large (XL)': 'XL',
          'Big / Large (L)': 'L',
          'Medium (M)': 'M',
          'Local / Small (GL)': 'GL'
        };
        return map[sz] || sz || 'Ungraded';
      }

      function summarizeItemsSize(items, fallbackSize) {
        if (!items || !items.length) return fallbackSize || 'Mixed';
        var counts = {};
        items.forEach(function (it) {
          var sz = it.size || fallbackSize || 'Ungraded';
          counts[sz] = (counts[sz] || 0) + 1;
        });
        var keys = Object.keys(counts);
        if (keys.length === 1) return keys[0];
        return keys.map(function (k) { return counts[k] + ' ' + shortSizeLabel(k); }).join(', ');
      }

      function parseOptMoney(v) {
        if (v === null || v === undefined || v === '') return null;
        var n = parseFloat(v);
        if (isNaN(n) || n < 0) throw new Error('Price cannot be negative');
        return Number(n.toFixed(2));
      }

      function cleanSizePricing(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var out = {};
        var hasAny = false;
        Object.keys(raw).forEach(function (k) {
          var row = raw[k];
          if (!row) return;
          var wg = Math.max(0, parseInt(row.weight_g, 10) || 0);
          var tp = parseOptMoney(row.total_price);
          out[k] = { weight_g: wg, total_price: tp };
          hasAny = true;
        });
        return hasAny ? out : null;
      }

      var entries = selectedEntries.map(function (entry) {
        if (typeof entry === 'number' || typeof entry === 'string') {
          return { box_no: parseInt(entry, 10), size: data.size || null, outcome: 'accepted' };
        }
        return {
          box_no: parseInt(entry.box_no, 10),
          size: entry.size || data.size || null,
          outcome: entry.outcome || (entry.rejected ? 'rejected' : 'accepted')
        };
      });

      var loadedEntries = entries.map(function (en) {
        var b = s.boxes[en.box_no];
        if (!b) throw new Error('Box ' + en.box_no + ' is empty');
        if (b.status !== 'harvest') throw new Error('Box ' + en.box_no + ' is not in Harvest status');
        return { entry: en, box: assembleBox(b) };
      });

      var returnedEntries = loadedEntries.filter(function (x) { return x.entry.outcome === 'returned'; });
      var harvestEntries = loadedEntries.filter(function (x) { return x.entry.outcome !== 'returned'; });

      returnedEntries.forEach(function (x) {
        var b = s.boxes[x.box.box_no];
        if (!b) return;
        b.status = 'growing';
        b.end_date = null;
        if (x.entry.size) b.size = x.entry.size;
        b.updated_at = new Date().toISOString();
      });

      if (!harvestEntries.length) {
        persistStore();
        returnedEntries.forEach(function (x) {
          var packedRet = packBoxEntity(s, x.box.box_no);
          if (packedRet) queueSyncOp('box', x.box.box_no, false, packedRet);
        });
        return {
          returned_only: true,
          returned_boxes: returnedEntries.map(function (x) { return x.box.box_no; })
        };
      }

      var totalWeightG = parseInt(data.total_weight_g, 10);
      if (isNaN(totalWeightG) || totalWeightG <= 0) throw new Error('Total weight must be positive');

      var rejCount = data.rejected_count ? Math.max(0, parseInt(data.rejected_count, 10) || 0) : 0;
      if (rejCount > harvestEntries.length) throw new Error('Rejected crabs cannot exceed harvested crabs');
      var rejWeightG = data.rejected_weight_g ? Math.max(0, parseInt(data.rejected_weight_g, 10) || 0) : 0;
      if (rejWeightG > totalWeightG) throw new Error('Rejected weight cannot exceed total weight');

      var sizePricing = cleanSizePricing(data.size_pricing);
      var acceptedTotalPrice = null;
      if (sizePricing) {
        var anySizePrice = false;
        var sumSizePrice = 0;
        Object.keys(sizePricing).forEach(function (k) {
          if (sizePricing[k].total_price !== null) {
            anySizePrice = true;
            sumSizePrice += sizePricing[k].total_price;
          }
        });
        acceptedTotalPrice = anySizePrice ? Number(sumSizePrice.toFixed(2)) : null;
      } else if (data.accepted_total_price !== undefined) {
        acceptedTotalPrice = parseOptMoney(data.accepted_total_price);
      } else if (data.total_price !== undefined) {
        acceptedTotalPrice = parseOptMoney(data.total_price);
      }
      var rejTotalPrice = parseOptMoney(data.rejected_total_price);
      var totalPrice = (acceptedTotalPrice !== null || rejTotalPrice !== null)
        ? Number(((acceptedTotalPrice || 0) + (rejTotalPrice || 0)).toFixed(2))
        : null;
      var netWeightG = Math.max(0, totalWeightG - rejWeightG);
      var legacyPricePerKg = parseOptMoney(data.price_per_kg);
      var derivedPricePerKg = (acceptedTotalPrice !== null && netWeightG > 0)
        ? Number((acceptedTotalPrice / (netWeightG / 1000)).toFixed(2))
        : legacyPricePerKg;

      var harvestId = nextSyncId(s, 'harvests');
      var createdItems = [];
      harvestEntries.forEach(function (x) {
        var b = x.box;
        var ws = b.weights || [];
        var finalW = ws.length ? ws[ws.length - 1].weight_g : b.initial_weight_g;
        var itemObj = {
          id: nextSyncId(s, 'harvest_items'),
          harvest_id: harvestId,
          box_no: b.box_no,
          batch_no: b.batch_no || null,
          size: x.entry.size || b.size || data.size || null,
          species: b.species,
          sex: b.sex,
          stock_date: b.stock_date,
          initial_weight_g: b.initial_weight_g,
          final_weight_g: finalW,
          moult_count: b.moults ? b.moults.length : 0,
          cost: b.cost !== null ? Number(b.cost) : null,
          outcome: x.entry.outcome === 'rejected' ? 'rejected' : 'accepted',
          rejected: x.entry.outcome === 'rejected'
        };
        createdItems.push(itemObj);
        s.harvest_items.push(itemObj);

        if (b.batch_no) delete s.batch_numbers_in_use[b.batch_no.toLowerCase()];
        delete s.boxes[b.box_no];
        s.box_weights = s.box_weights.filter(function (w) { return w.box_no !== b.box_no; });
        s.box_moults = s.box_moults.filter(function (m) { return m.box_no !== b.box_no; });
        s.box_moves = s.box_moves.filter(function (mv) { return mv.box_no !== b.box_no; });
      });

      var harvest = {
        id: harvestId,
        harvest_date: data.harvest_date,
        size: data.size || summarizeItemsSize(createdItems, data.size),
        total_weight_g: totalWeightG,
        rejected_count: rejCount,
        rejected_weight_g: rejWeightG,
        rejected_size: String(data.rejected_size || '').trim(),
        rejection_reason: String(data.rejection_reason || '').trim(),
        size_pricing: sizePricing,
        accepted_total_price: acceptedTotalPrice,
        rejected_total_price: rejTotalPrice,
        total_price: totalPrice,
        price_per_kg: derivedPricePerKg,
        returned_count: returnedEntries.length,
        returned_boxes: returnedEntries.map(function (x) { return x.box.box_no; }),
        buyer: resolveAndSavePartyName(s, 'buyer_history', s.harvests, 'buyer', data.buyer),
        notes: String(data.notes || '').trim(),
        created_at: new Date().toISOString()
      };
      s.harvests.push(harvest);

      persistStore();
      var packedHarv = packHarvestEntity(s, harvestId);
      if (packedHarv) queueSyncOp('harvest', harvestId, false, packedHarv);
      harvestEntries.forEach(function (x) { queueSyncOp('box', x.box.box_no, true, { box_no: x.box.box_no }); });
      returnedEntries.forEach(function (x) {
        var packedRet = packBoxEntity(s, x.box.box_no);
        if (packedRet) queueSyncOp('box', x.box.box_no, false, packedRet);
      });
      return assembleHarvest(harvest);
    },

    updateHarvest: async function (id, patch) {
      await initPromise;
      var s = loadStoreSync();
      var hid = parseInt(id, 10);
      var h = s.harvests.find(function (x) { return x.id === hid; });
      if (!h) throw new Error('Harvest record not found');

      function shortSizeLabelU(sz) {
        var map = {
          'Jumbo / XXL': 'XXL',
          'Extra Large (XL)': 'XL',
          'Big / Large (L)': 'L',
          'Medium (M)': 'M',
          'Local / Small (GL)': 'GL'
        };
        return map[sz] || sz || 'Ungraded';
      }

      function summarizeItemsSizeU(items, fallbackSize) {
        if (!items || !items.length) return fallbackSize || 'Mixed';
        var counts = {};
        items.forEach(function (it) {
          var sz = it.size || fallbackSize || 'Ungraded';
          counts[sz] = (counts[sz] || 0) + 1;
        });
        var keys = Object.keys(counts);
        if (keys.length === 1) return keys[0];
        return keys.map(function (k) { return counts[k] + ' ' + shortSizeLabelU(k); }).join(', ');
      }

      function parseOptMoneyU(v) {
        if (v === null || v === undefined || v === '') return null;
        var n = parseFloat(v);
        if (isNaN(n) || n < 0) throw new Error('Price cannot be negative');
        return Number(n.toFixed(2));
      }

      function cleanSizePricingU(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var out = {};
        var hasAny = false;
        Object.keys(raw).forEach(function (k) {
          var row = raw[k];
          if (!row) return;
          var wg = Math.max(0, parseInt(row.weight_g, 10) || 0);
          var tp = parseOptMoneyU(row.total_price);
          out[k] = { weight_g: wg, total_price: tp };
          hasAny = true;
        });
        return hasAny ? out : null;
      }

      var curItems = (s.harvest_items || []).filter(function (i) { return i.harvest_id === hid; });
      var returnedBoxNums = [];
      var itemsToReturn = [];

      if (Array.isArray(patch.items)) {
        var seenBoxes = {};
        patch.items.forEach(function (pIt) {
          var item = curItems.find(function (x) {
            return (pIt.id && x.id === pIt.id) || (pIt.box_no && x.box_no === parseInt(pIt.box_no, 10));
          });
          if (!item) return;
          if (pIt.outcome === 'returned') {
            var targetBox = parseInt(pIt.return_box_no || item.box_no, 10);
            if (isNaN(targetBox) || targetBox < 1 || targetBox > 1000) {
              throw new Error('Choose a valid empty box number to return crab from Box ' + item.box_no);
            }
            if (s.boxes[targetBox]) {
              throw new Error('Box ' + targetBox + ' is already occupied. Pick an empty box.');
            }
            if (seenBoxes[targetBox]) {
              throw new Error('Two returned crabs cannot go into the same Box ' + targetBox);
            }
            seenBoxes[targetBox] = true;
            itemsToReturn.push({ item: item, targetBox: targetBox, size: pIt.size || item.size });
          }
        });

        // Apply kept items updates
        patch.items.forEach(function (pIt) {
          if (pIt.outcome === 'returned') return;
          var item = curItems.find(function (x) {
            return (pIt.id && x.id === pIt.id) || (pIt.box_no && x.box_no === parseInt(pIt.box_no, 10));
          });
          if (!item) return;
          if (pIt.size !== undefined) item.size = pIt.size || item.size;
          if (pIt.outcome !== undefined) {
            item.outcome = pIt.outcome === 'rejected' ? 'rejected' : 'accepted';
            item.rejected = item.outcome === 'rejected';
          }
        });

        // Restore returned crabs into growing boxes
        var usedBatch = getUsedBatchMap(null, null);
        itemsToReturn.forEach(function (ret) {
          var it = ret.item;
          var bn = it.batch_no || null;
          if (bn && usedBatch[bn.toLowerCase()]) bn = null;
          if (bn) {
            usedBatch[bn.toLowerCase()] = 'Box ' + ret.targetBox;
            s.batch_numbers_in_use[bn.toLowerCase()] = true;
          }
          var initW = parseInt(it.initial_weight_g || it.final_weight_g, 10) || 100;
          var finalW = parseInt(it.final_weight_g, 10) || initW;
          var stockDate = it.stock_date || h.harvest_date || new Date().toISOString().slice(0, 10);
          s.boxes[ret.targetBox] = {
            box_no: ret.targetBox,
            status: 'growing',
            size: ret.size || null,
            species: it.species || DEFAULT_SPECIES[0],
            sex: it.sex || null,
            batch_no: bn,
            cost: (it.cost !== null && it.cost !== undefined) ? Number(it.cost) : null,
            source: '',
            stock_date: stockDate,
            initial_weight_g: initW,
            expected_days: null,
            end_date: null,
            notes: 'Returned from harvest (' + (h.harvest_date || '') + ')',
            updated_at: new Date().toISOString()
          };
          s.box_weights = (s.box_weights || []).filter(function (w) { return w.box_no !== ret.targetBox; });
          if (finalW > 0 && finalW !== initW) {
            s.box_weights.push({
              id: nextSyncId(s, 'box_weights'),
              box_no: ret.targetBox,
              weighed_on: h.harvest_date || new Date().toISOString().slice(0, 10),
              weight_g: finalW
            });
          }
          s.harvest_items = s.harvest_items.filter(function (x) { return x.id !== it.id; });
          returnedBoxNums.push(ret.targetBox);
        });
      }

      var remainingItems = (s.harvest_items || []).filter(function (i) { return i.harvest_id === hid; });
      if (Array.isArray(patch.items) && remainingItems.length === 0) {
        s.harvests = s.harvests.filter(function (x) { return x.id !== hid; });
        s.harvest_files = (s.harvest_files || []).filter(function (f) { return f.harvest_id !== hid; });
        persistStore();
        queueSyncOp('harvest', hid, true, { id: hid });
        returnedBoxNums.forEach(function (bno) {
          var packedRet = packBoxEntity(s, bno);
          if (packedRet) queueSyncOp('box', bno, false, packedRet);
        });
        return { deleted: true, returned_only: true, returned_boxes: returnedBoxNums };
      }

      if (patch.harvest_date) h.harvest_date = patch.harvest_date;
      if (patch.total_weight_g !== undefined) {
        var tw = parseInt(patch.total_weight_g, 10);
        if (isNaN(tw) || tw <= 0) throw new Error('Total weight must be positive');
        h.total_weight_g = tw;
      }
      if (patch.rejected_count !== undefined) {
        h.rejected_count = Math.max(0, parseInt(patch.rejected_count, 10) || 0);
      }
      if (remainingItems.length > 0 && h.rejected_count > remainingItems.length) {
        throw new Error('Rejected crabs cannot exceed harvested crabs');
      }
      if (patch.rejected_weight_g !== undefined) {
        h.rejected_weight_g = Math.max(0, parseInt(patch.rejected_weight_g, 10) || 0);
      }
      if ((h.rejected_weight_g || 0) > (h.total_weight_g || 0)) {
        throw new Error('Rejected weight cannot exceed total weight');
      }
      if (patch.rejected_size !== undefined) h.rejected_size = String(patch.rejected_size || '').trim();
      if (patch.rejection_reason !== undefined) h.rejection_reason = String(patch.rejection_reason || '').trim();

      if (patch.size !== undefined) {
        h.size = patch.size || summarizeItemsSizeU(remainingItems, h.size);
      } else if (Array.isArray(patch.items)) {
        h.size = summarizeItemsSizeU(remainingItems, h.size);
      }

      if (patch.size_pricing !== undefined) {
        h.size_pricing = cleanSizePricingU(patch.size_pricing);
      }
      if (patch.rejected_total_price !== undefined) {
        h.rejected_total_price = parseOptMoneyU(patch.rejected_total_price);
      }

      var hasExplicitPricing = patch.size_pricing !== undefined || patch.accepted_total_price !== undefined || patch.total_price !== undefined || patch.rejected_total_price !== undefined;
      if (hasExplicitPricing || patch.total_weight_g !== undefined || patch.rejected_weight_g !== undefined) {
        if (h.size_pricing) {
          var anySp = false;
          var sumSp = 0;
          Object.keys(h.size_pricing).forEach(function (k) {
            if (h.size_pricing[k] && h.size_pricing[k].total_price !== null && h.size_pricing[k].total_price !== undefined) {
              anySp = true;
              sumSp += Number(h.size_pricing[k].total_price) || 0;
            }
          });
          h.accepted_total_price = anySp ? Number(sumSp.toFixed(2)) : null;
        } else if (patch.accepted_total_price !== undefined) {
          h.accepted_total_price = parseOptMoneyU(patch.accepted_total_price);
        } else if (patch.total_price !== undefined) {
          h.accepted_total_price = parseOptMoneyU(patch.total_price);
        }

        if (h.accepted_total_price !== undefined || h.rejected_total_price !== undefined) {
          if (h.accepted_total_price !== null && h.accepted_total_price !== undefined || (h.rejected_total_price !== null && h.rejected_total_price !== undefined)) {
            h.total_price = Number(((Number(h.accepted_total_price) || 0) + (Number(h.rejected_total_price) || 0)).toFixed(2));
          } else {
            h.total_price = null;
          }
        }
        var netUpdG = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
        if (h.accepted_total_price !== null && h.accepted_total_price !== undefined && netUpdG > 0) {
          h.price_per_kg = Number((h.accepted_total_price / (netUpdG / 1000)).toFixed(2));
        } else if (patch.price_per_kg !== undefined) {
          h.price_per_kg = parseOptMoneyU(patch.price_per_kg);
        } else if (h.size_pricing && h.accepted_total_price === null) {
          h.price_per_kg = null;
        }
      } else if (patch.price_per_kg !== undefined) {
        h.price_per_kg = parseOptMoneyU(patch.price_per_kg);
      }

      if (returnedBoxNums.length) {
        h.returned_count = (h.returned_count || 0) + returnedBoxNums.length;
        h.returned_boxes = (h.returned_boxes || []).concat(returnedBoxNums);
      }
      if (patch.buyer !== undefined) {
        h.buyer = resolveAndSavePartyName(s, 'buyer_history', s.harvests, 'buyer', patch.buyer);
      }
      if (patch.notes !== undefined) h.notes = String(patch.notes || '').trim();

      persistStore();
      var packedUpdH = packHarvestEntity(s, hid);
      if (packedUpdH) queueSyncOp('harvest', hid, false, packedUpdH);
      returnedBoxNums.forEach(function (bno) {
        var packedRet = packBoxEntity(s, bno);
        if (packedRet) queueSyncOp('box', bno, false, packedRet);
      });
      return assembleHarvest(h);
    },

    deleteHarvest: async function (id) {
      await initPromise;
      var s = loadStoreSync();
      var hid = parseInt(id, 10);
      var idx = s.harvests.findIndex(function (x) { return x.id === hid; });
      if (idx === -1) throw new Error('Harvest not found');
      s.harvests.splice(idx, 1);
      s.harvest_items = s.harvest_items.filter(function (i) { return i.harvest_id !== hid; });
      s.harvest_files = s.harvest_files.filter(function (f) { return f.harvest_id !== hid; });
      persistStore();
      queueSyncOp('harvest', hid, true, { id: hid });
      return { success: true };
    },

    uploadHarvestFile: async function (harvestId, file) {
      await initPromise;
      var s = loadStoreSync();
      var hid = parseInt(harvestId, 10);
      var dataUrl = await readFileAsBase64(file);
      var fileUrl = dataUrl;

      // Save to Capacitor app-private internal storage if available
      try {
        var fsPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
        if (fsPlugin) {
          var safeName = Date.now() + '_' + String(file.name || 'doc').replace(/[^a-zA-Z0-9._-]/g, '_');
          var path = 'harvest_files/' + safeName;
          var base64Data = dataUrl.split(',')[1] || '';
          await fsPlugin.writeFile({
            path: path,
            data: base64Data,
            directory: 'DATA',
            recursive: true
          });
          fileUrl = dataUrl; // Keep viewable DataURL or local path reference
        }
      } catch (e) {}

      var rec = {
        id: s.seq.harvest_files++,
        harvest_id: hid,
        file_name: file.name,
        file_url: fileUrl,
        size_bytes: file.size || 0
      };
      s.harvest_files.push(rec);
      persistStore();
      return rec;
    },

    removeHarvestFile: async function (harvestId, fileId) {
      await initPromise;
      var s = loadStoreSync();
      var fid = parseInt(fileId, 10);
      s.harvest_files = s.harvest_files.filter(function (f) { return f.id !== fid; });
      persistStore();
      return { success: true };
    },

    getProfit: async function () {
      await initPromise;
      var s = loadStoreSync();
      var hMap = {};
      (s.harvests || []).forEach(function (h) { hMap[h.id] = h; });
      var lotMeta = {};
      (s.harvest_items || []).forEach(function (item) {
        if (!lotMeta[item.harvest_id]) {
          lotMeta[item.harvest_id] = { sumAll: 0, sumAcc: 0, sumRej: 0, hasItemFlags: false, bySizeAcc: {} };
        }
        var lm = lotMeta[item.harvest_id];
        var w = item.final_weight_g || 0;
        lm.sumAll += w;
        if (item.rejected || item.outcome === 'rejected') {
          lm.hasItemFlags = true;
          lm.sumRej += w;
        } else {
          lm.sumAcc += w;
          var sz = item.size || 'Ungraded';
          lm.bySizeAcc[sz] = (lm.bySizeAcc[sz] || 0) + w;
        }
      });

      var out = [];
      (s.harvest_items || []).forEach(function (item) {
        if (!item.batch_no) return;
        var h = hMap[item.harvest_id];
        if (!h) return;
        var lm = lotMeta[h.id] || { sumAll: 0, sumAcc: 0, sumRej: 0, hasItemFlags: false, bySizeAcc: {} };
        var sell = null, prof = null;
        var itemW = item.final_weight_g || 0;
        var isRej = !!(item.rejected || item.outcome === 'rejected');

        var hasTotalPrice = (h.total_price !== null && h.total_price !== undefined);
        var hasLegacyRate = (h.price_per_kg !== null && h.price_per_kg !== undefined);

        if ((hasTotalPrice || hasLegacyRate) && lm.sumAll > 0) {
          var netW = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
          var accRev = (h.accepted_total_price !== null && h.accepted_total_price !== undefined)
            ? Number(h.accepted_total_price)
            : (hasTotalPrice ? Number(h.total_price) : (h.price_per_kg * (netW / 1000)));
          var rejRev = (h.rejected_total_price !== null && h.rejected_total_price !== undefined)
            ? Number(h.rejected_total_price) : 0;

          if (lm.hasItemFlags) {
            if (isRej) {
              sell = lm.sumRej > 0 ? Number(((rejRev * itemW) / lm.sumRej).toFixed(2)) : 0;
            } else {
              var szKey = item.size || 'Ungraded';
              var spRow = h.size_pricing && h.size_pricing[szKey];
              if (spRow && spRow.total_price !== null && spRow.total_price !== undefined && (lm.bySizeAcc[szKey] || 0) > 0) {
                sell = Number(((Number(spRow.total_price) * itemW) / lm.bySizeAcc[szKey]).toFixed(2));
              } else if (lm.sumAcc > 0) {
                sell = Number(((accRev * itemW) / lm.sumAcc).toFixed(2));
              }
            }
          } else {
            var szKeyB = item.size || 'Ungraded';
            var spRowB = h.size_pricing && h.size_pricing[szKeyB];
            if (spRowB && spRowB.total_price !== null && spRowB.total_price !== undefined && (lm.bySizeAcc[szKeyB] || 0) > 0) {
              var baseShare = (Number(spRowB.total_price) * itemW) / lm.bySizeAcc[szKeyB];
              var rejShare = (rejRev > 0 && lm.sumAll > 0) ? ((rejRev * itemW) / lm.sumAll) : 0;
              sell = Number((baseShare + rejShare).toFixed(2));
            } else {
              var lotRev = accRev + rejRev;
              sell = Number(((lotRev * itemW) / lm.sumAll).toFixed(2));
            }
          }

          if (sell !== null && item.cost !== null && item.cost !== undefined) {
            prof = Number((sell - item.cost).toFixed(2));
          }
        }
        out.push({
          batch_no: item.batch_no,
          harvest_date: h.harvest_date,
          box_no: item.box_no,
          final_weight_g: item.final_weight_g,
          buying_price: item.cost !== null ? Number(item.cost) : null,
          selling_price: sell,
          profit: prof
        });
      });

      return out.sort(function (a, b) { return (b.harvest_date || '').localeCompare(a.harvest_date || ''); });
    },

    // Monitor
    getReadings: async function (since) {
      await initPromise;
      var list = (loadStoreSync().monitor_readings || []).slice();
      if (since) list = list.filter(function (r) { return (r.recorded_at || '') >= since; });
      return list.sort(function (a, b) { return (a.recorded_at || '').localeCompare(b.recorded_at || ''); });
    },

    addReading: async function (reading) {
      await initPromise;
      var s = loadStoreSync();
      var r = {
        id: s.seq.monitor_readings++,
        recorded_at: reading.time || new Date().toISOString(),
        temperature_c: reading.temp !== undefined && reading.temp !== null && reading.temp !== '' ? Number(reading.temp) : null,
        ph: reading.ph !== undefined && reading.ph !== null && reading.ph !== '' ? Number(reading.ph) : null,
        source: reading.source || 'manual'
      };
      s.monitor_readings.push(r);
      persistStore();
      return r;
    },

    importReadings: async function (readings) {
      await initPromise;
      var s = loadStoreSync();
      var count = 0;
      (readings || []).forEach(function (r) {
        s.monitor_readings.push({
          id: s.seq.monitor_readings++,
          recorded_at: r.time || r.recorded_at || new Date().toISOString(),
          temperature_c: r.temp !== undefined && r.temp !== '' ? Number(r.temp) : null,
          ph: r.ph !== undefined && r.ph !== '' ? Number(r.ph) : null,
          source: r.source || 'csv'
        });
        count++;
      });
      persistStore();
      return { imported: count };
    },

    // Offline JSON Backup & Restore (available even when license is expired!)
    exportBackupJson: async function () {
      await initPromise;
      var s = loadStoreSync();
      return JSON.stringify({
        exported_at: new Date().toISOString(),
        app: 'Crab Box Register Offline',
        version: 1,
        data: s
      }, null, 2);
    },

    importBackupJson: async function (rawJson) {
      await initPromise;
      var parsed = JSON.parse(rawJson);
      var payload = parsed && parsed.data ? parsed.data : parsed;
      if (!payload || typeof payload !== 'object' || !payload.settings || !payload.boxes) {
        throw new Error('Invalid backup JSON file.');
      }
      var defaults = createEmptyStore();
      store = Object.assign({}, defaults, payload);
      store.seq = Object.assign({}, defaults.seq, payload.seq || {});
      store.settings = Object.assign({}, defaults.settings, payload.settings || {});
      if (!Array.isArray(store.species) || !store.species.length) store.species = defaults.species;
      ['deliveries', 'inventory_crabs', 'box_weights', 'box_moults', 'box_moves', 'harvests', 'harvest_items', 'harvest_files', 'monitor_readings', 'dead_logs'].forEach(function (k) {
        if (!Array.isArray(store[k])) store[k] = [];
      });
      if (!store.boxes || typeof store.boxes !== 'object') store.boxes = {};
      rebuildBatchNumbersMap(store);
      persistStore();
      return true;
    },

    onSyncMutation: function (fn) {
      if (typeof fn === 'function') syncMutationListeners.push(fn);
    },

    getSyncOutbox: function () {
      return loadOutbox();
    },

    ackSyncOutbox: function (ackOpIds) {
      if (!Array.isArray(ackOpIds) || !ackOpIds.length) return;
      var ackSet = {};
      ackOpIds.forEach(function (id) { ackSet[id] = true; });
      var next = loadOutbox().filter(function (op) { return !ackSet[op.opId]; });
      saveOutbox(next);
    },

    exportSyncSeedOps: async function () {
      await initPromise;
      var s = loadStoreSync();
      var ops = [];
      var now = new Date().toISOString();
      var p = getSyncNodePrefix();
      var n = 1;
      ops.push({ opId: p + '-seed-' + (n++), entity: 'settings', recId: '1', deleted: false, data: s.settings || {}, updatedAt: now });
      (s.species || []).forEach(function (sp) {
        ops.push({ opId: p + '-seed-' + (n++), entity: 'species', recId: String(sp.id), deleted: false, data: sp, updatedAt: now });
      });
      (s.deliveries || []).forEach(function (d) {
        ops.push({ opId: p + '-seed-' + (n++), entity: 'delivery', recId: String(d.id), deleted: false, data: d, updatedAt: d.created_at || now });
      });
      (s.inventory_crabs || []).forEach(function (c) {
        ops.push({ opId: p + '-seed-' + (n++), entity: 'crab', recId: String(c.id), deleted: false, data: c, updatedAt: now });
      });
      Object.keys(s.boxes || {}).forEach(function (k) {
        var boxNo = parseInt(k, 10);
        var packed = packBoxEntity(s, boxNo);
        if (packed) ops.push({ opId: p + '-seed-' + (n++), entity: 'box', recId: String(boxNo), deleted: false, data: packed, updatedAt: (packed.box && packed.box.updated_at) || now });
      });
      (s.dead_logs || []).forEach(function (dl) {
        ops.push({ opId: p + '-seed-' + (n++), entity: 'dead_log', recId: String(dl.id), deleted: false, data: dl, updatedAt: dl.created_at || now });
      });
      (s.harvests || []).forEach(function (h) {
        var packedH = packHarvestEntity(s, h.id);
        if (packedH) ops.push({ opId: p + '-seed-' + (n++), entity: 'harvest', recId: String(h.id), deleted: false, data: packedH, updatedAt: h.created_at || now });
      });
      return ops;
    },

    applySyncSnapshot: async function (records) {
      await initPromise;
      var s = loadStoreSync();
      s.deliveries = [];
      s.inventory_crabs = [];
      s.boxes = {};
      s.box_weights = [];
      s.box_moults = [];
      s.box_moves = [];
      s.dead_logs = [];
      s.harvests = [];
      s.harvest_items = [];
      s.harvest_files = [];
      var hasSpecies = (records || []).some(function (r) { return r.entity === 'species' && !r.deleted; });
      if (hasSpecies) s.species = [];
      (records || []).forEach(function (r) {
        applyEntityToStore(s, r.entity, r.recId, r.deleted, r.data);
      });
      rebuildBatchNumbersMap(s);
      persistStore();
      return (records || []).length;
    },

    applySyncChanges: async function (changes, ownDeviceId) {
      await initPromise;
      var s = loadStoreSync();
      var applied = 0;
      (changes || []).forEach(function (ch) {
        if (ownDeviceId && ch.deviceId === ownDeviceId) return;
        applyEntityToStore(s, ch.entity, ch.recId, ch.deleted, ch.data);
        applied++;
      });
      if (applied > 0) {
        rebuildBatchNumbersMap(s);
        persistStore();
      }
      return applied;
    }
  };

  window.CrabApi = Api;
})(window);
