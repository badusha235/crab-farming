// Crab Box Register - Application Controller
(function () {
  'use strict';

  var $ = function (s) { return document.querySelector(s); };

  var STATUS = {
    growing:  { label: 'Growing',   cls: 's-growing',  dot: 'k-growing' },
    molting:  { label: 'Moulting',  cls: 's-molting',  dot: 'k-molting' },
    harvest:  { label: 'Harvest',   cls: 's-harvest',  dot: 'k-harvest' },
    dead:     { label: 'Dead',      cls: 's-dead',     dot: 'k-dead' }
  };

  var DEFAULT_SPECIES = [
    'Mud crab (Scylla serrata)',
    'Orange mud crab (Scylla olivacea)',
    'Green mud crab (Scylla paramamosain)',
    'Blue swimmer crab (Portunus pelagicus)',
    'Other'
  ];

  var TABS = ['dashboard', 'inventory', 'boxes', 'harvest', 'monitor', 'info', 'parameters'];
  var COLORS = ['#1B7F9E', '#C8361F', '#4C8A25', '#8A5CC2', '#C98A00', '#4B5D67'];
  var RANGES = [['24 hours', 864e5], ['7 days', 7 * 864e5], ['30 days', 30 * 864e5]];

  // Application State
  var S = {
    boxes: {},       // map box_no -> box
    inventory: [],   // list of inventory crabs
    deliveries: [],
    harvests: [],    // list of harvests
    profits: [],     // profit by batch
    deadLogs: [],    // permanent dead crab history
    readings: [],    // monitor readings
    dashRange: 'all',// Dashboard period filter: 7d, 30d, 6m, all
    dashRevZoom: 1,  // Revenue chart zoom factor (1, 1.5, 2, 3)
    dashRevSel: null,// Selected bucket key on Revenue chart
    settings: { farm_name: 'Vertical Crab Farm Kochi', box_count: 40, box_format: '', box_format_mode: 'same_prefix', box_group_size: 50, temp_min: 26, temp_max: 32, ph_min: 7.5, ph_max: 8.5 },
    species: DEFAULT_SPECIES.slice(),
    tab: 'boxes',    // Open on Boxes!
    lastTab: 'boxes',// Remember previous tab before opening Params
    filter: 'all',   // Box filter: all, growing, molting, empty, harvest, dead
    q: '',           // Box search query
    iFilter: 'stock',// Inventory filter: stock, moved
    iSel: {},        // Selected inventory crabs map: id -> bool
    range: 7 * 864e5,// Monitor chart range
    openBoxNo: null,
    draftBox: null,
    isNewBox: false,
    boxDelArmed: false,
    hEditId: null,
    hDelArmed: false,
    hSel: {},
    hItemState: {},
    hSizePricing: {},
    hRejTouched: false,
    hWTouched: false,
    hBoxQuery: '',
    hBoxFilter: 'all',
    hViewMode: 'auto',
    hFocusedKey: null,
    hFiles: [],
    hUploaded: [],
    saving: false,
    hSubTab: 'lots',     // Harvest sub-tab: 'lots' or 'profit'
    profitPage: 1,       // current page for profit table
    profitPageSize: 20,  // rows per page
    iSubTab: 'crabs',    // Inventory sub-tab: 'crabs' or 'deliv'
    invPage: 1,          // current page for inventory crabs table
    invPageSize: 20,     // rows per page for inventory crabs table
    delivPage: 1,        // current page for deliveries table
    delivPageSize: 20,   // rows per page for deliveries table
    hSelLots: {},        // Selected harvest lots map: id -> bool
    harvestPage: 1,      // current page for harvest lots table
    harvestPageSize: 20  // rows per page for harvest lots table
  };

  /* ---------- Helpers ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymdOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymdOf(new Date()); }
  function ymd(s) { var p = String(s).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function dayDiff(a, b) { return Math.round((ymd(b) - ymd(a)) / 864e5); }

  // Date formatting: 23 Nov 2026
  function fmtDate(s) {
    if (!s) return '';
    var p = String(s).slice(0, 10).split('-').map(Number);
    if (p.length < 3 || isNaN(p[0])) return String(s);
    return new Date(p[0], p[1] - 1, p[2]).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function fmtDT(ms) {
    return new Date(ms).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function fmtAgo(ms) {
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return fmtDT(ms);
  }

  // Weight conversions: stored in grams, shown and entered in kg (3 decimals allowed)
  function toKg(g) { return Number(((g || 0) / 1000).toFixed(3)); }
  function fmtKg(g) { return String(toKg(g)); }
  function kgToG(v) {
    var n = parseFloat(v);
    return isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
  }

  // Indian Rupee formatting with Indian digit grouping: 1,44,008
  function fmtMoney(n) {
    if (n === null || n === undefined || isNaN(n)) return '–';
    return '₹' + Math.round(n).toLocaleString('en-IN');
  }

  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }

  function nowLocalInput() {
    var d = new Date();
    return ymdOf(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  var toastTimer;
  function toast(msg, type) {
    var t = $('#toast');
    if (!t) return;
    var isErr = type === 'error' || /error|failed|cannot|could not|negative|invalid/i.test(msg);
    var isSuccess = type === 'success' || /deleted|saved|created|received|moved|updated|success/i.test(msg);

    var icon = isErr ? '⚠️' : (isSuccess ? '✅' : 'ℹ️');
    t.className = 'toast' + (isErr ? ' toast-error' : (isSuccess ? ' toast-success' : ''));
    t.textContent = '';
    var icSpan = document.createElement('span');
    icSpan.className = 'toast-icon';
    icSpan.textContent = icon;
    var txSpan = document.createElement('span');
    txSpan.textContent = msg;
    t.appendChild(icSpan);
    t.appendChild(txSpan);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3600);
  }

  // Two Large Coloured Buttons Sex Picker (Male Blue / Female Pink)
  function setupSexPicker(container, initialValue, onChange) {
    container.textContent = '';
    container.className = 'sexseg';
    container.setAttribute('role', 'group');
    var cur = initialValue || '';
    var btns = [];

    function paint() {
      btns.forEach(function (b) {
        var v = b.getAttribute('data-sex');
        var on = v === cur;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.className = on ? (v === 'M' ? 's-male' : 's-female') : '';
      });
    }

    [['M', 'Male'], ['F', 'Female']].forEach(function (opt) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opt[1];
      btn.setAttribute('data-sex', opt[0]);
      btn.addEventListener('click', function () {
        cur = (cur === opt[0]) ? '' : opt[0]; // tap again to clear!
        paint();
        if (onChange) onChange(cur);
      });
      container.appendChild(btn);
      btns.push(btn);
    });

    paint();
    return {
      set: function (v) { cur = v || ''; paint(); },
      get: function () { return cur; }
    };
  }

  function sexTag(v) {
    var s = document.createElement('span');
    if (!v) { s.textContent = '–'; return s; }
    s.className = 'stag ' + (v === 'M' ? 'm' : 'f');
    s.textContent = v === 'M' ? 'Male' : 'Female';
    return s;
  }

  // Derive Box metrics: age in days, current weight, gain, gain/day
  function deriveBox(b) {
    var t = today();
    var ended = (b.status === 'harvest' || b.status === 'dead') && b.end_date;
    var end = ended ? b.end_date : t;
    var stocked = !!b.stock_date;
    var age = stocked ? Math.max(0, dayDiff(b.stock_date, end)) : 0;

    var ws = (b.weights || []).slice().sort(function (x, y) { return (x.weighed_on || '').localeCompare(y.weighed_on || ''); });
    var last = ws.length ? ws[ws.length - 1] : null;
    var w0 = Number(b.initial_weight_g) || 0;
    var cur = last ? Number(last.weight_g) : w0;
    var gain = cur - w0;
    var days = stocked ? dayDiff(b.stock_date, last ? last.weighed_on : end) : 0;
    var adg = last && days > 0 ? (gain / days) : null;

    return { age: age, cur: cur, w0: w0, gain: gain, days: days, adg: adg, hasLast: !!last };
  }

  var CRAB_SIZE_GRADES = [
    { value: 'Local / Small (GL)', code: 'GL',  name: 'Local / Small', range: '200 g – 350 g' },
    { value: 'Medium (M)',         code: 'M',   name: 'Medium',        range: '350 g – 500 g' },
    { value: 'Big / Large (L)',    code: 'L',   name: 'Big / Large',   range: '500 g – 750 g' },
    { value: 'Extra Large (XL)',   code: 'XL',  name: 'Extra Large',   range: '750 g – 1 kg' },
    { value: 'Jumbo / XXL',        code: 'XXL', name: 'Jumbo',         range: '1 kg – 2+ kg' }
  ];

  function suggestCrabSizeGrade(grams) {
    var g = Number(grams) || 0;
    if (g >= 1000) return 'Jumbo / XXL';
    if (g >= 750) return 'Extra Large (XL)';
    if (g >= 500) return 'Big / Large (L)';
    if (g >= 350) return 'Medium (M)';
    if (g > 0) return 'Local / Small (GL)';
    return '';
  }

  var CRAB_SIZE_GRADE_MAP = {};
  CRAB_SIZE_GRADES.forEach(function (g) { CRAB_SIZE_GRADE_MAP[g.value] = g; });

  function closeAllSizeDropdowns(exceptWrap) {
    document.querySelectorAll('.size-dd').forEach(function (dd) {
      if (dd === exceptWrap) return;
      var b = dd.querySelector('.size-dd-btn');
      var m = dd.querySelector('.size-dd-menu');
      if (b) b.setAttribute('aria-expanded', 'false');
      if (m) m.hidden = true;
    });
  }

  function normPartyName(raw) {
    return String(raw || '').trim().replace(/\s+/g, ' ');
  }

  function pickBetterPartyCase(existingName, candidateName) {
    if (!existingName) return candidateName;
    if (!candidateName) return existingName;
    var exUpper = existingName !== existingName.toLowerCase();
    var caUpper = candidateName !== candidateName.toLowerCase();
    if (!exUpper && caUpper) return candidateName;
    return existingName;
  }

  function closeAllPartyDropdowns(exceptMenu) {
    document.querySelectorAll('.party-dd').forEach(function (dd) {
      var m = dd.querySelector('.party-dd-menu');
      var t = dd.querySelector('.party-dd-toggle');
      if (m && m !== exceptMenu) m.hidden = true;
      if (t && m !== exceptMenu) t.setAttribute('aria-expanded', 'false');
    });
  }

  function collectPartyHistory(kind) {
    var byKey = {};
    function add(rawName, incrementCount) {
      var clean = normPartyName(rawName);
      if (!clean) return;
      var k = clean.toLowerCase();
      if (!byKey[k]) byKey[k] = { key: k, name: clean, count: 0 };
      else byKey[k].name = pickBetterPartyCase(byKey[k].name, clean);
      if (incrementCount) byKey[k].count += 1;
    }

    if (kind === 'buyer') {
      var bh = (S.settings && Array.isArray(S.settings.buyer_history)) ? S.settings.buyer_history : [];
      bh.forEach(function (n) { add(n, false); });
      (S.harvests || []).forEach(function (h) { add(h && h.buyer, true); });
    } else {
      var sh = (S.settings && Array.isArray(S.settings.seller_history)) ? S.settings.seller_history : [];
      sh.forEach(function (n) { add(n, false); });
      (S.deliveries || []).forEach(function (d) { add(d && d.seller, true); });
      (S.inventory || []).forEach(function (c) { add(c && c.seller, false); });
    }

    return Object.keys(byKey).map(function (k) { return byKey[k]; }).sort(function (a, b) {
      return (b.count - a.count) || a.name.localeCompare(b.name);
    });
  }

  function setupPartyAutocomplete(inputEl, toggleBtn, menuEl, kind) {
    if (!inputEl || !menuEl || inputEl._partyBound) return;
    inputEl._partyBound = true;
    var emptyLabel = kind === 'buyer' ? 'No saved buyers yet' : 'No saved sellers yet';
    var unitLabel = kind === 'buyer' ? 'lot' : 'delivery';
    var unitPlural = kind === 'buyer' ? 'lots' : 'deliveries';

    function renderMenu(showAll) {
      var q = showAll ? '' : normPartyName(inputEl.value).toLowerCase();
      var all = collectPartyHistory(kind);
      var matches = q ? all.filter(function (it) { return it.key.indexOf(q) !== -1; }) : all;
      menuEl.textContent = '';

      if (!matches.length) {
        if (!showAll && all.length > 0 && q) {
          var hint = document.createElement('div');
          hint.className = 'party-dd-empty';
          hint.textContent = 'New ' + kind + ': "' + normPartyName(inputEl.value) + '"';
          menuEl.appendChild(hint);
        } else {
          var em = document.createElement('div');
          em.className = 'party-dd-empty';
          em.textContent = emptyLabel;
          menuEl.appendChild(em);
        }
        return matches.length;
      }

      matches.forEach(function (it) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'party-dd-item';
        btn.setAttribute('role', 'option');

        var nm = document.createElement('span');
        nm.textContent = it.name;
        btn.appendChild(nm);

        if (it.count > 0) {
          var meta = document.createElement('span');
          meta.className = 'party-dd-meta';
          meta.textContent = it.count + ' ' + (it.count === 1 ? unitLabel : unitPlural);
          btn.appendChild(meta);
        }

        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          inputEl.value = it.name;
          menuEl.hidden = true;
          if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
          inputEl.dispatchEvent(new Event('change', { bubbles: true }));
        });
        menuEl.appendChild(btn);
      });
      return matches.length;
    }

    function openMenu(showAll) {
      closeAllSizeDropdowns(null);
      closeAllPartyDropdowns(menuEl);
      renderMenu(showAll);
      menuEl.hidden = false;
      if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');
    }

    inputEl.addEventListener('focus', function () {
      var list = collectPartyHistory(kind);
      if (list.length > 0) openMenu(false);
    });

    inputEl.addEventListener('input', function () {
      var list = collectPartyHistory(kind);
      if (list.length > 0 || !menuEl.hidden) openMenu(false);
    });

    inputEl.addEventListener('click', function (e) {
      e.stopPropagation();
      var list = collectPartyHistory(kind);
      if (list.length > 0) openMenu(false);
    });

    if (toggleBtn) {
      toggleBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (menuEl.hidden) {
          openMenu(true);
        } else {
          menuEl.hidden = true;
          toggleBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }
  }

  function ensureCustomSelectWrap(selectEl, existingWrap) {
    var wrap = existingWrap || selectEl._ddWrap;
    if (wrap) {
      selectEl.hidden = true;
      return wrap;
    }
    wrap = document.createElement('div');
    wrap.className = 'size-dd';
    wrap.innerHTML =
      '<button type="button" class="size-dd-btn" aria-haspopup="listbox" aria-expanded="false">' +
        '<span class="size-dd-val"></span>' +
        '<span class="size-dd-chev" aria-hidden="true">▾</span>' +
      '</button>' +
      '<div class="size-dd-menu" role="listbox" hidden></div>';
    selectEl.hidden = true;
    selectEl.parentNode.insertBefore(wrap, selectEl.nextSibling);
    selectEl._ddWrap = wrap;
    return wrap;
  }

  function syncCustomSelect(selectEl, opts) {
    if (!selectEl) return;
    opts = opts || {};
    var existingWrap = opts.wrapEl || selectEl._ddWrap;
    if (!existingWrap) {
      if (selectEl.id === 'f-size') existingWrap = $('#f-size-dd');
    }
    var wrap = ensureCustomSelectWrap(selectEl, existingWrap);
    selectEl._ddWrap = wrap;
    if (opts.compact) wrap.classList.add('compact');
    wrap.hidden = !!opts.hidden;

    var btn = wrap.querySelector('.size-dd-btn');
    var valSpan = wrap.querySelector('.size-dd-val');
    var menu = wrap.querySelector('.size-dd-menu');
    if (!btn || !valSpan || !menu) return;

    if (opts.alignRight) menu.classList.add('align-right');
    var cur = selectEl.value || '';
    var gradeMap = opts.gradeMap || null;

    var items = [];
    [].forEach.call(selectEl.options, function (opt) {
      if (!opt.value && gradeMap) return; // skip empty "Select size" placeholder in menu
      var gInfo = gradeMap ? gradeMap[opt.value] : null;
      items.push({
        value: opt.value,
        code: gInfo ? gInfo.code : '',
        name: gInfo ? gInfo.name : opt.textContent,
        range: gInfo ? gInfo.range : ''
      });
    });

    var active = items.find(function (it) { return it.value === cur; }) || null;
    valSpan.textContent = '';
    if (active && active.value !== '') {
      if (active.code) {
        var bc = document.createElement('span');
        bc.className = 'size-code';
        bc.textContent = active.code;
        valSpan.appendChild(bc);
      }
      var bn = document.createElement('span');
      bn.textContent = active.name;
      bn.style.overflow = 'hidden';
      bn.style.textOverflow = 'ellipsis';
      valSpan.appendChild(bn);
    } else if (active && !gradeMap) {
      var bn0 = document.createElement('span');
      bn0.textContent = active.name;
      valSpan.appendChild(bn0);
    } else {
      var ph = document.createElement('span');
      ph.className = 'size-dd-placeholder';
      ph.textContent = 'Select size';
      valSpan.appendChild(ph);
    }

    menu.textContent = '';
    items.forEach(function (it) {
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'size-dd-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', cur === it.value ? 'true' : 'false');

      var left = document.createElement('span');
      left.className = 'size-dd-left';
      if (it.code) {
        var code = document.createElement('span');
        code.className = 'size-code';
        code.textContent = it.code;
        left.appendChild(code);
      }
      var nm = document.createElement('span');
      nm.className = 'size-name';
      nm.textContent = it.name;
      left.appendChild(nm);

      row.appendChild(left);
      if (it.range) {
        var rng = document.createElement('span');
        rng.className = 'size-range';
        rng.textContent = it.range;
        row.appendChild(rng);
      } else if (cur === it.value) {
        var chk = document.createElement('span');
        chk.className = 'size-range';
        chk.textContent = '✓';
        row.appendChild(chk);
      }

      row.addEventListener('click', function (e) {
        e.stopPropagation();
        selectEl.value = it.value;
        btn.setAttribute('aria-expanded', 'false');
        menu.hidden = true;
        syncCustomSelect(selectEl, opts);
        selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      });
      menu.appendChild(row);
    });

    wrap._ddOpts = opts;
    if (!btn._ddBound) {
      btn._ddBound = true;
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var curOpts = wrap._ddOpts || {};
        var willOpen = menu.hidden;
        closeAllSizeDropdowns(willOpen ? wrap : null);
        if (willOpen) {
          var rect = btn.getBoundingClientRect();
          var flipUp = !!curOpts.openUp || (rect.bottom + 240 > window.innerHeight && rect.top > 180);
          menu.classList.toggle('open-up', flipUp);
        }
        menu.hidden = !willOpen;
        btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
    }
  }

  function renderSizeDropdown(selectEl, wrapEl) {
    syncCustomSelect(selectEl, { wrapEl: wrapEl, gradeMap: CRAB_SIZE_GRADE_MAP });
  }

  document.addEventListener('click', function () {
    closeAllSizeDropdowns(null);
    closeAllPartyDropdowns(null);
  });

  function setSizeSelectValue(sel, val) {
    if (!sel) return;
    var v = val || '';
    if (v && ![].some.call(sel.options, function (o) { return o.value === v; })) {
      var opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      sel.appendChild(opt);
    }
    sel.value = v;
    if (sel.id === 'f-size') renderSizeDropdown(sel, $('#f-size-dd'));
  }

  function maxBoxNum() {
    var m = S.settings.box_count || 40;
    Object.keys(S.boxes).forEach(function (k) {
      var n = parseInt(k, 10);
      if (n > m) m = n;
    });
    return m;
  }

  function parseBoxFormat(raw) {
    var s = String(raw || '').trim().slice(0, 10);
    if (!s) return null;
    var m = s.match(/^([A-Za-z_-]*?)(\d+)$/);
    if (!m) return { prefix: s, startNum: 1, pad: 0 };
    return {
      prefix: m[1] || '',
      startNum: Math.max(0, parseInt(m[2], 10) || 1),
      pad: (m[2].length > 1 && m[2].charAt(0) === '0') ? m[2].length : 0
    };
  }

  function advanceBoxPrefix(prefix, step) {
    if (!prefix || !step) return prefix || String(step + 1);
    var m = prefix.match(/^(.*?)([A-Za-z]+)$/);
    if (!m) return prefix + '-' + (step + 1);
    var head = m[1];
    var letters = m[2];
    var isLower = letters === letters.toLowerCase();
    var upper = letters.toUpperCase();
    var num = 0;
    for (var i = 0; i < upper.length; i++) {
      num = num * 26 + (upper.charCodeAt(i) - 64);
    }
    num += step;
    var out = '';
    while (num > 0) {
      var rem = (num - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      num = Math.floor((num - 1) / 26);
    }
    if (isLower) out = out.toLowerCase();
    return head + out;
  }

  function fmtBoxNo(n, overrideCfg) {
    var cfg = overrideCfg || S.settings || {};
    var parsed = parseBoxFormat(cfg.box_format);
    if (!parsed) return String(n);
    var idx = (parseInt(n, 10) || 1) - 1;
    if (idx < 0) idx = 0;
    if (cfg.box_format_mode === 'per_group' && parsed.prefix) {
      var g = Math.max(1, parseInt(cfg.box_group_size, 10) || 50);
      var grpIdx = Math.floor(idx / g);
      var inGrp = (idx % g) + parsed.startNum;
      var pfx = advanceBoxPrefix(parsed.prefix, grpIdx);
      var nGrpStr = parsed.pad ? String(inGrp).padStart(parsed.pad, '0') : String(inGrp);
      return pfx + nGrpStr;
    }
    var val = parsed.startNum + idx;
    var nStr = parsed.pad ? String(val).padStart(parsed.pad, '0') : String(val);
    return parsed.prefix + nStr;
  }

  function parseBoxInput(raw) {
    var s = String(raw || '').trim();
    if (!s) return NaN;
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    var lower = s.toLowerCase();
    var limit = Math.max(1000, maxBoxNum());
    for (var n = 1; n <= limit; n++) {
      if (fmtBoxNo(n).toLowerCase() === lower) return n;
    }
    return NaN;
  }

  function boxRangeStep() {
    var cfg = S.settings || {};
    var parsed = parseBoxFormat(cfg.box_format);
    if (parsed && parsed.prefix && cfg.box_format_mode === 'per_group') {
      return Math.max(1, Math.min(500, parseInt(cfg.box_group_size, 10) || 50));
    }
    return 50;
  }

  function emptyBoxNumbers() {
    var out = [], tot = maxBoxNum();
    for (var n = 1; n <= tot; n++) {
      if (!S.boxes[n]) out.push(n);
    }
    return out;
  }

  function usedBatchNumbers(excludeCrabId, excludeBoxNo) {
    var map = {};
    (S.inventory || []).forEach(function (c) {
      if (c.status === 'stock' && c.batch_no && c.id !== excludeCrabId) {
        map[c.batch_no.trim().toLowerCase()] = 'the inventory';
      }
    });
    Object.keys(S.boxes).forEach(function (k) {
      var b = S.boxes[k];
      if (b && b.batch_no && b.box_no !== excludeBoxNo) {
        map[b.batch_no.trim().toLowerCase()] = 'Box ' + fmtBoxNo(b.box_no);
      }
    });
    return map;
  }

  function nextBatchNumbers(count, usedMap) {
    var seen = Object.assign({}, usedMap), out = [], n = 1;
    while (out.length < count && n < 100000) {
      var v = 'B-' + (n < 10 ? '00' + n : n < 100 ? '0' + n : String(n));
      var k = v.toLowerCase();
      if (!seen[k]) {
        out.push(v);
        seen[k] = 1;
      }
      n++;
    }
    return out;
  }

  function strip(containerSel, cells) {
    var host = $(containerSel);
    if (!host) return;
    host.textContent = '';
    cells.forEach(function (c) {
      var d = document.createElement('div'); d.className = 'stat';
      var k = document.createElement('div'); k.className = 'k'; k.textContent = c[0];
      var v = document.createElement('div'); v.className = 'v'; v.textContent = c[1];
      if (c[2]) {
        var u = document.createElement('small'); u.textContent = c[2]; v.appendChild(u);
      }
      d.appendChild(k); d.appendChild(v); host.appendChild(d);
    });
  }

  /* ---------- Sync and Header ---------- */
  function renderHeader() {
    var logoUrl = (S.settings && S.settings.logo_url) ? S.settings.logo_url : '';
    document.title = 'Crab Farm';

    var hLogo = $('#header-logo');
    if (hLogo) {
      if (logoUrl) {
        hLogo.src = logoUrl;
        hLogo.hidden = false;
      } else {
        hLogo.removeAttribute('src');
        hLogo.hidden = true;
      }
    }
  }

  /* ---------- 1. BOXES TAB (Opens by default) ---------- */
  function renderBoxesStats() {
    var total = maxBoxNum(), growing = 0, wSum = 0, aSum = 0, recs = 0;
    Object.keys(S.boxes).forEach(function (k) {
      var b = S.boxes[k];
      if (!b) return;
      recs++;
      if (b.status === 'growing' || b.status === 'molting') {
        var d = deriveBox(b);
        growing++;
        wSum += d.cur;
        aSum += d.age;
      }
    });

    strip('#stats', [
      ['Boxes', total, ''],
      ['Crabs growing', growing, ''],
      ['Empty boxes', total - recs, ''],
      ['Avg weight', growing ? fmtKg(wSum / growing) : '–', growing ? 'kg' : ''],
      ['Avg age', growing ? Math.round(aSum / growing) : '–', growing ? 'days' : '']
    ]);

    var mobCard = $('#stats-mob');
    if (mobCard) {
      var pct = total > 0 ? Math.min(100, Math.round((growing / total) * 100)) : 0;
      mobCard.innerHTML =
        '<div class="mbc-top">' +
          '<span class="mbc-label">Crabs growing</span>' +
          '<span class="mbc-frac"><strong>' + growing + '</strong> <small>/ ' + total + ' boxes</small></span>' +
        '</div>' +
        '<div class="mbc-track"><div class="mbc-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="mbc-metrics">' +
          '<div class="mbc-m"><span class="mv">' + (total - recs) + '</span><span class="mk">Empty boxes</span></div>' +
          '<div class="mbc-m"><span class="mv">' + (growing ? fmtKg(wSum / growing) : '–') + (growing ? '<small> kg</small>' : '') + '</span><span class="mk">Avg weight</span></div>' +
          '<div class="mbc-m"><span class="mv">' + (growing ? Math.round(aSum / growing) : '–') + (growing ? '<small> d</small>' : '') + '</span><span class="mk">Avg age</span></div>' +
        '</div>';
    }
  }

  function renderBoxesChips() {
    var total = maxBoxNum();
    var counts = { all: total, empty: 0, growing: 0, molting: 0, harvest: 0, dead: 0 };
    for (var n = 1; n <= total; n++) {
      var b = S.boxes[n];
      var st = b ? b.status : 'empty';
      counts[st] = (counts[st] || 0) + 1;
    }

    var defs = [
      ['all', 'All'],
      ['growing', 'Growing'],
      ['molting', 'Moulting'],
      ['empty', 'Empty'],
      ['harvest', 'Harvest'],
      ['dead', 'Dead']
    ];

    var host = $('#chips'); host.textContent = '';
    defs.forEach(function (d) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip';
      btn.setAttribute('aria-pressed', S.filter === d[0] ? 'true' : 'false');
      if (d[0] !== 'all') {
        var dot = document.createElement('span');
        dot.className = 'dot k-' + d[0];
        btn.appendChild(dot);
      }
      btn.appendChild(document.createTextNode(d[1]));
      var c = document.createElement('span'); c.className = 'c'; c.textContent = counts[d[0]] || 0;
      btn.appendChild(c);
      btn.addEventListener('click', function () {
        S.filter = d[0];
        renderBoxesGrid();
      });
      host.appendChild(btn);
    });
  }

  function renderBoxRangeSelect(total) {
    var sel = $('#box-range');
    if (!sel) return;
    var RANGE_SIZE = boxRangeStep();
    if (total <= RANGE_SIZE) {
      sel.hidden = true;
      S.boxRangeIdx = 0;
      syncCustomSelect(sel, { hidden: true, alignRight: true });
      return;
    }
    var rangeCount = Math.ceil(total / RANGE_SIZE);
    if (typeof S.boxRangeIdx !== 'number' || S.boxRangeIdx < 0 || S.boxRangeIdx >= rangeCount) {
      S.boxRangeIdx = 0;
    }
    var html = '';
    for (var i = 0; i < rangeCount; i++) {
      var from = i * RANGE_SIZE + 1;
      var to = Math.min(total, (i + 1) * RANGE_SIZE);
      html += '<option value="' + i + '"' + (i === S.boxRangeIdx ? ' selected' : '') + '>Boxes ' + fmtBoxNo(from) + '–' + fmtBoxNo(to) + '</option>';
    }
    if (sel.innerHTML !== html) sel.innerHTML = html;
    sel.value = String(S.boxRangeIdx);
    syncCustomSelect(sel, { hidden: false, alignRight: true });
  }

  function renderBoxesGrid() {
    renderBoxesStats();
    renderBoxesChips();

    var host = $('#grid'); host.textContent = '';
    var total = maxBoxNum(), shown = 0, q = (S.q || '').trim().toLowerCase();
    var step = boxRangeStep();
    renderBoxRangeSelect(total);

    var startN = 1, endN = total;
    if (!q && total > step) {
      var rIdx = S.boxRangeIdx || 0;
      startN = rIdx * step + 1;
      endN = Math.min(total, (rIdx + 1) * step);
    }

    for (var n = startN; n <= endN; n++) {
      var rec = S.boxes[n];
      var stKey = rec ? rec.status : 'empty';
      var lbl = fmtBoxNo(n);
      if (S.filter !== 'all' && stKey !== S.filter) continue;
      if (q && lbl.toLowerCase().indexOf(q) === -1 && String(n).indexOf(q) === -1) continue;
      shown++;

      var tile = document.createElement('button');
      tile.type = 'button';
      var topRow = document.createElement('div'); topRow.className = 'top-row';
      var nn = document.createElement('span'); nn.className = 'n'; nn.textContent = lbl;
      var st = document.createElement('span'); st.className = 'st';
      var meta = document.createElement('div'); meta.className = 'meta';

      if (rec) {
        var d = deriveBox(rec);
        var info = STATUS[rec.status] || STATUS.growing;
        var isDue = rec.expected_days > 0 && (rec.status === 'growing' || rec.status === 'molting') && d.age >= Number(rec.expected_days);
        tile.className = 'tile ' + info.cls + (isDue ? ' due' : '');
        st.textContent = info.label;

        var bWeight = document.createElement('b');
        bWeight.textContent = fmtKg(d.cur);
        meta.appendChild(bWeight);
        meta.appendChild(document.createTextNode(' kg · ' + (rec.status === 'harvest' && rec.size ? rec.size : d.age + ' d')));
        tile.setAttribute('aria-label', 'Box ' + lbl + ', ' + info.label + ', ' + fmtKg(d.cur) + ' kg');
      } else {
        tile.className = 'tile empty';
        st.textContent = 'Empty';
        meta.textContent = 'Tap to stock';
        tile.setAttribute('aria-label', 'Box ' + lbl + ', empty');
      }

      topRow.appendChild(nn);
      topRow.appendChild(st);
      tile.appendChild(topRow);
      tile.appendChild(meta);

      var hasFeed = rec && rec.status !== 'dead' && d && d.cur > 0;
      if ((rec && rec.batch_no) || hasFeed) {
        var bnl = document.createElement('div');
        bnl.className = 'bn';
        var bnText = document.createElement('span');
        bnText.className = 'bn-txt';
        bnText.textContent = (rec && rec.batch_no) ? rec.batch_no : '';
        bnl.appendChild(bnText);
        if (hasFeed) {
          var feedSpan = document.createElement('span');
          feedSpan.className = 'feed-amt';
          feedSpan.textContent = (d.cur * 0.05).toFixed(1).replace(/\.0$/, '') + ' g';
          feedSpan.title = 'Daily feed (5% of body weight)';
          bnl.appendChild(feedSpan);
        }
        tile.appendChild(bnl);
      }

      (function (num_) {
        tile.addEventListener('click', function () { openBoxSheet(num_); });
      })(n);

      host.appendChild(tile);
    }

    var hint = $('#hint');
    var totalRecs = Object.keys(S.boxes).length;
    if (totalRecs === 0 && !q && S.filter === 'all') {
      hint.textContent = 'No crabs in boxes. Tap an empty box to stock a crab, or go to Inventory to receive deliveries and move them into boxes.';
    } else if (!shown) {
      hint.textContent = 'No boxes match this filter.';
    } else {
      hint.textContent = '';
    }
  }

  /* ---------- Box Slide-in Sheet ---------- */
  var boxSexPicker = null;

  function populateSpeciesDropdown(selectEl, selectedVal) {
    selectEl.textContent = '';
    var list = S.species.slice();
    if (selectedVal && list.indexOf(selectedVal) === -1) list.push(selectedVal);
    list.forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s; opt.textContent = s;
      selectEl.appendChild(opt);
    });
    selectEl.value = selectedVal || list[0];
    syncCustomSelect(selectEl);
  }

  function setBoxSheetStatusUI() {
    var cur = S.draftBox.status;
    document.querySelectorAll('#seg button').forEach(function (btn) {
      var st = btn.getAttribute('data-status');
      var on = st === cur;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.className = on ? STATUS[st].cls : '';
    });
    $('#size-field').hidden = (cur !== 'harvest');
  }

  function openBoxSheet(num) {
    var rec = S.boxes[num];
    S.openBoxNo = num;
    S.isNewBox = !rec;
    S.boxDelArmed = false;

    if (rec) {
      S.draftBox = JSON.parse(JSON.stringify(rec));
    } else {
      var freeBatches = nextBatchNumbers(1, usedBatchNumbers());
      S.draftBox = {
        box_no: num,
        status: 'growing',
        size: '',
        species: S.species[0],
        sex: '',
        batch_no: freeBatches[0] || 'B-001',
        cost: '',
        source: '',
        stock_date: today(),
        initial_weight_g: '',
        expected_days: '',
        weights: [],
        moults: [],
        notes: '',
        end_date: ''
      };
    }

    var d = S.draftBox;
    d.weights = d.weights || [];
    d.moults = d.moults || [];

    $('#sheet-title').textContent = 'Box ' + fmtBoxNo(num);
    $('#sheet-sub').textContent = rec
      ? 'Last updated: ' + (rec.updated_at ? fmtDate(rec.updated_at) : today())
      : 'Empty. Record the crab you are stocking.';

    $('#f-w0').value = d.initial_weight_g ? toKg(d.initial_weight_g) : '';
    $('#f-date').value = d.stock_date ? d.stock_date.slice(0, 10) : today();
    $('#f-exp-days').value = d.expected_days ? d.expected_days : '';
    boxSexPicker.set(d.sex || '');
    populateSpeciesDropdown($('#f-species'), d.species);
    $('#f-bn').value = d.batch_no || '';
    $('#f-cost').value = typeof d.cost === 'number' ? d.cost : '';
    $('#f-batch').value = d.source || '';
    $('#f-notes').value = d.notes || '';
    setSizeSelectValue($('#f-size'), d.size || '');

    $('#w-date').value = today();
    $('#w-g').value = '';

    $('#btn-del').hidden = S.isNewBox;
    $('#btn-del').textContent = 'Delete record';
    $('#btn-bmove').hidden = S.isNewBox;

    setBoxSheetStatusUI();
    renderBoxGrowthLog();

    $('#scrim').hidden = false;
    $('#sheet').hidden = false;
    $('#sheet-title').focus();
  }

  function closeBoxSheet() {
    S.openBoxNo = null;
    S.draftBox = null;
    $('#sheet').hidden = true;
    $('#scrim').hidden = true;
  }

  function renderBoxGrowthLog() {
    var d = S.draftBox;
    var host = $('#log'); host.textContent = '';
    var w0 = num(d.initial_weight_g);

    function createLogRow(dateStr, gVal, delta, idx) {
      var row = document.createElement('div'); row.className = 'log-row';
      var dSpan = document.createElement('span'); dSpan.className = 'd'; dSpan.textContent = dateStr;
      var gSpan = document.createElement('span'); gSpan.className = 'g'; gSpan.textContent = fmtKg(gVal) + ' kg';
      var dlSpan = document.createElement('span'); dlSpan.className = 'dl';
      if (delta !== null) {
        dlSpan.textContent = (delta >= 0 ? '+' : '−') + fmtKg(Math.abs(delta)) + ' kg';
        if (delta < 0) dlSpan.className = 'dl neg';
      }
      row.appendChild(dSpan); row.appendChild(gSpan); row.appendChild(dlSpan);

      if (idx === null) {
        row.appendChild(document.createElement('span'));
      } else {
        var xBtn = document.createElement('button'); xBtn.type = 'button'; xBtn.className = 'x'; xBtn.textContent = '×';
        xBtn.setAttribute('aria-label', 'Remove weighing');
        xBtn.addEventListener('click', function () {
          d.weights.splice(idx, 1);
          renderBoxGrowthLog();
        });
        row.appendChild(xBtn);
      }
      host.appendChild(row);
    }

    var prev = null;
    if (w0 !== null && d.stock_date) {
      createLogRow(fmtDate(d.stock_date) + ' (stocked)', w0, null, null);
      prev = w0;
    }

    d.weights.forEach(function (w, i) {
      var wg = Number(w.weight_g);
      createLogRow(fmtDate(w.weighed_on), wg, prev === null ? null : (wg - prev), i);
      prev = wg;
    });

    if (!host.firstChild) {
      var emptyMsg = document.createElement('div'); emptyMsg.className = 'log-empty';
      emptyMsg.textContent = 'Enter initial weight and stocking date, then add weighings as the crab grows.';
      host.appendChild(emptyMsg);
    }

    // Summary calculation
    var dv = deriveBox({
      status: d.status,
      stock_date: d.stock_date,
      initial_weight_g: w0 || 0,
      weights: d.weights,
      end_date: d.end_date
    });

    var summaryEl = $('#summary');
    if (d.stock_date && w0) {
      var txt = 'Age ' + dv.age + ' days';
      if (dv.hasLast) {
        txt += ' · now ' + fmtKg(dv.cur) + ' kg · ' + (dv.gain >= 0 ? '+' : '−') + fmtKg(Math.abs(dv.gain)) + ' kg';
        if (dv.adg !== null) {
          txt += ' · ' + (dv.adg >= 0 ? '' : '−') + Number((Math.abs(dv.adg) / 1000).toFixed(4)) + ' kg/day';
        }
      }
      summaryEl.textContent = txt;
    } else {
      summaryEl.textContent = '';
    }
  }

  function renderBoxMoults() {
    var host = $('#moults');
    if (!host) return;
    host.textContent = '';
    var d = S.draftBox;
    if (!d.moults || !d.moults.length) {
      var p = document.createElement('span'); p.className = 'muted'; p.textContent = 'None recorded';
      host.appendChild(p);
      return;
    }
    d.moults.forEach(function (mDate, i) {
      var c = document.createElement('span'); c.className = 'mchip';
      c.appendChild(document.createTextNode(fmtDate(mDate)));
      var x = document.createElement('button'); x.type = 'button'; x.textContent = '×';
      x.setAttribute('aria-label', 'Remove moult ' + fmtDate(mDate));
      x.addEventListener('click', function () {
        d.moults.splice(i, 1);
        renderBoxMoults();
      });
      c.appendChild(x);
      host.appendChild(c);
    });
    var tot = document.createElement('span'); tot.className = 'muted';
    tot.textContent = d.moults.length + (d.moults.length === 1 ? ' moult' : ' moults');
    host.appendChild(tot);
  }

  function collectBoxInputs() {
    var d = S.draftBox;
    var wG = kgToG($('#f-w0').value);
    d.initial_weight_g = wG || 0;
    d.stock_date = $('#f-date').value;
    var expVal = parseInt($('#f-exp-days').value, 10);
    d.expected_days = (isFinite(expVal) && expVal > 0) ? expVal : null;
    d.sex = boxSexPicker.get();
    d.batch_no = $('#f-bn').value.trim();
    d.cost = $('#f-cost').value !== '' ? parseFloat($('#f-cost').value) : null;
    d.species = $('#f-species').value;
    d.source = $('#f-batch').value.trim();
    d.notes = $('#f-notes').value.trim();
    d.size = $('#f-size').value;
  }

  async function commitSaveBox(d, clearIfDead) {
    if (S.saving) return;
    S.saving = true;
    $('#btn-save').disabled = true;

    try {
      var saved = await window.CrabApi.saveBox(d.box_no, d);
      if (clearIfDead && d.status === 'dead') {
        await window.CrabApi.deleteBox(d.box_no);
        delete S.boxes[d.box_no];
      } else {
        S.boxes[d.box_no] = saved;
      }
      if (window.CrabApi.getDeadLogs) S.deadLogs = await window.CrabApi.getDeadLogs().catch(function () { return S.deadLogs; });
      if ($('#dead-confirm-modal')) $('#dead-confirm-modal').hidden = true;
      closeBoxSheet();
      renderAll();
      toast(clearIfDead && d.status === 'dead'
        ? ('Box ' + fmtBoxNo(d.box_no) + ' cleared — mortality data saved')
        : ('Box ' + fmtBoxNo(d.box_no) + ' saved'));
    } catch (err) {
      toast('Could not save box: ' + err.message);
    } finally {
      S.saving = false;
      $('#btn-save').disabled = false;
    }
  }

  function openDeadConfirmModal(d) {
    var modal = $('#dead-confirm-modal');
    if (!modal) { commitSaveBox(d, false); return; }
    var curW = (d.weights && d.weights.length) ? Number(d.weights[d.weights.length - 1].weight_g) : Number(d.initial_weight_g || 0);
    if ($('#dc-sub')) {
      $('#dc-sub').textContent = 'You moved Box ' + fmtBoxNo(d.box_no) + ' to Dead. Do you want to clear/empty this box now while keeping the dead crab data permanently in Dashboard mortality history?';
    }
    if ($('#dc-meta')) {
      var parts = ['<strong>Box ' + dashEsc(fmtBoxNo(d.box_no)) + '</strong>'];
      if (d.batch_no) parts.push('Batch ' + dashEsc(d.batch_no));
      if (curW > 0) parts.push(fmtKg(curW) + ' kg');
      if (typeof d.cost === 'number') parts.push('Cost ' + dashEsc(fmtMoney(d.cost)));
      $('#dc-meta').innerHTML = parts.join(' · ');
    }
    modal.hidden = false;
  }

  async function saveBox() {
    if (S.saving) return;
    collectBoxInputs();
    var d = S.draftBox;

    if (!d.initial_weight_g || d.initial_weight_g <= 0) {
      toast('Enter the initial weight in kg (must be greater than 0).');
      $('#f-w0').focus(); return;
    }
    if (d.initial_weight_g > 10000000) {
      toast('Initial weight must be 10,000 kg or less.');
      $('#f-w0').focus(); return;
    }
    if (d.expected_days && d.expected_days > 3650) {
      toast('Expected days must be 3650 or less.');
      $('#f-exp-days').focus(); return;
    }
    if (!d.stock_date) {
      toast('Pick the stocking date.'); $('#f-date').focus(); return;
    }
    // Size is optional when marking Harvest (farmer can tag final export sizes in Harvest section)

    var usedMap = usedBatchNumbers(null, d.box_no);
    if (d.batch_no && usedMap[d.batch_no.toLowerCase()]) {
      toast('Batch number ' + d.batch_no + ' is already in use in ' + usedMap[d.batch_no.toLowerCase()] + '.');
      $('#f-bn').focus(); return;
    }

    if (d.cost !== null && d.cost < 0) {
      toast('Purchase cost cannot be negative.');
      $('#f-cost').focus(); return;
    }

    var prevStatus = (S.boxes[d.box_no] && S.boxes[d.box_no].status) || '';
    if (d.status === 'dead' && prevStatus !== 'dead' && $('#dead-confirm-modal')) {
      openDeadConfirmModal(d);
      return;
    }

    await commitSaveBox(d, false);
  }

  async function deleteBox() {
    if (!S.boxDelArmed) {
      S.boxDelArmed = true;
      $('#btn-del').textContent = 'Tap again to delete';
      setTimeout(function () {
        if (S.boxDelArmed) {
          S.boxDelArmed = false;
          $('#btn-del').textContent = 'Delete record';
        }
      }, 4000);
      return;
    }

    var num = S.openBoxNo;
    S.boxDelArmed = false;
    try {
      await window.CrabApi.deleteBox(num);
      delete S.boxes[num];
      if (window.CrabApi.getDeadLogs) S.deadLogs = await window.CrabApi.getDeadLogs().catch(function () { return S.deadLogs; });
      closeBoxSheet();
      renderAll();
      toast('Box ' + fmtBoxNo(num) + ' is now empty');
    } catch (err) {
      toast('Could not delete box: ' + err.message);
    }
  }

  // Move crab to another box
  function openMoveBoxModal() {
    var rec = S.boxes[S.openBoxNo];
    if (!rec) return;
    var free = emptyBoxNumbers();
    $('#bm-title').textContent = 'Move Box ' + fmtBoxNo(rec.box_no) + ' to another box';
    $('#bm-sub').textContent = (rec.batch_no ? rec.batch_no + ' moves' : 'The crab moves') +
      ' with its cost, weights, moults and notes. Old box becomes empty.';
    var hasFmt = !!parseBoxFormat((S.settings || {}).box_format);
    $('#bm-n').type = hasFmt ? 'text' : 'number';
    $('#bm-n').value = free.length ? fmtBoxNo(free[0]) : '';
    $('#bm-calc').textContent = free.length + ' empty ' + (free.length === 1 ? 'box' : 'boxes') + ' available';
    $('#bmove-modal').hidden = false;
    $('#bm-n').focus();
  }

  async function saveBoxMove() {
    var from = S.openBoxNo;
    var target = parseBoxInput($('#bm-n').value);
    if (!target || target < 1 || target > 1000) {
      toast('Enter a valid box number (1 to 1000' + (parseBoxFormat((S.settings || {}).box_format) ? ' or custom box label' : '') + ').');
      $('#bm-n').focus(); return;
    }
    if (target === from) {
      toast('Target box must be different from current box.'); return;
    }
    if (S.boxes[target]) {
      toast('Box ' + fmtBoxNo(target) + ' is already occupied. Pick an empty box.');
      $('#bm-n').focus(); return;
    }

    try {
      var moved = await window.CrabApi.moveBox(from, target);
      delete S.boxes[from];
      S.boxes[target] = moved;
      $('#bmove-modal').hidden = true;
      closeBoxSheet();
      renderAll();
      toast('Crab moved from Box ' + fmtBoxNo(from) + ' to Box ' + fmtBoxNo(target) + '. Box ' + fmtBoxNo(from) + ' is now empty.');
    } catch (err) {
      toast('Could not move crab: ' + err.message);
    }
  }

  /* ---------- 2. INVENTORY TAB ---------- */
  var RC = { rows: [] };
  var MV = { list: [], inputs: {}, bn: {} };
  var crabEditId = null, crabDelArmed = false, crabSexPicker = null;

  /* ---------- Reusable Table Pager ---------- */
  function buildPager(pagerEl, infoEl, total, page, pageSize, onPageChange, onPageSizeChange) {
    if (!pagerEl) return;
    pagerEl.textContent = '';
    if (infoEl) infoEl.textContent = '';
    if (total === 0) return;

    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    var start = (page - 1) * pageSize;
    var rangeStart = start + 1;
    var rangeEnd = Math.min(start + pageSize, total);

    if (infoEl) {
      infoEl.textContent = 'Showing ' + rangeStart + '–' + rangeEnd + ' of ' + total;
    }

    if (totalPages <= 1 && (!onPageSizeChange || total <= 10)) return;

    function mkBtn(label, targetPage, isCurrent, disabled) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small';
      btn.textContent = label;
      if (isCurrent) btn.setAttribute('aria-current', 'page');
      if (disabled) btn.disabled = true;
      if (!disabled && !isCurrent) {
        btn.addEventListener('click', function () { onPageChange(targetPage); });
      }
      return btn;
    }

    pagerEl.appendChild(mkBtn('‹ Prev', page - 1, false, page <= 1));

    var pages = [];
    if (totalPages <= 7) {
      for (var i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages = [1];
      if (page > 3) pages.push('…');
      for (var j = Math.max(2, page - 1); j <= Math.min(totalPages - 1, page + 1); j++) pages.push(j);
      if (page < totalPages - 2) pages.push('…');
      pages.push(totalPages);
    }

    pages.forEach(function (p) {
      if (p === '…') {
        var sep = document.createElement('span');
        sep.textContent = '…';
        sep.style.cssText = 'padding:0 4px;color:var(--muted);align-self:center';
        pagerEl.appendChild(sep);
      } else {
        pagerEl.appendChild(mkBtn(String(p), p, p === page, false));
      }
    });

    pagerEl.appendChild(mkBtn('Next ›', page + 1, false, page >= totalPages));

    if (onPageSizeChange) {
      var sep2 = document.createElement('span');
      sep2.style.cssText = 'margin-left:auto;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)';
      sep2.textContent = 'Rows:';
      var sel = document.createElement('select');
      sel.style.cssText = 'font-size:13px;padding:3px 6px;border:1px solid var(--line);border-radius:6px;background:var(--surface)';
      [10, 20, 50, 100].forEach(function (n) {
        var opt = document.createElement('option');
        opt.value = n;
        opt.textContent = n;
        if (n === pageSize) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener('change', function () {
        onPageSizeChange(parseInt(this.value, 10));
      });
      sep2.appendChild(sel);
      pagerEl.appendChild(sep2);
      syncCustomSelect(sel, { compact: true, alignRight: true });
    }
  }

  function renderInventoryStats() {
    var list = S.inventory || [];
    var stock = list.filter(function (c) { return c.status === 'stock'; });
    var moved = list.length - stock.length;
    var gSum = 0, costSum = 0, costCount = 0;

    list.forEach(function (c) {
      gSum += (c.weight_g || 0);
      if (typeof c.price === 'number') {
        costSum += c.price;
        costCount++;
      }
    });

    var n = stock.length;
    var totalCount = list.length;
    strip('#i-stats', [
      ['Total crabs received', totalCount, ''],
      ['Total weight received', totalCount ? (gSum / 1000).toFixed(2) : '–', totalCount ? 'kg' : ''],
      ['Avg weight', totalCount ? fmtKg(gSum / totalCount) : '–', totalCount ? 'kg' : ''],
      ['Total cost', costCount ? fmtMoney(costSum) : '–', ''],
      ['Empty boxes', emptyBoxNumbers().length, '']
    ]);

    var iMob = $('#i-stats-mob');
    if (iMob) {
      iMob.innerHTML =
        '<div class="msc-grid">' +
          '<div class="msc-m"><span class="mv">' + totalCount + '</span><span class="mk">Total crabs received</span></div>' +
          '<div class="msc-m"><span class="mv">' + (totalCount ? (gSum / 1000).toFixed(2) + '<small> kg</small>' : '–') + '</span><span class="mk">Total weight received</span></div>' +
          '<div class="msc-m"><span class="mv">' + (totalCount ? fmtKg(gSum / totalCount) + '<small> kg</small>' : '–') + '</span><span class="mk">Avg weight</span></div>' +
        '</div>' +
        '<div class="msc-foot">' +
          '<span>Total cost <strong>' + (costCount ? fmtMoney(costSum) : '–') + '</strong></span>' +
          '<span>Empty boxes <strong>' + emptyBoxNumbers().length + '</strong></span>' +
        '</div>';
    }
    var iKv = $('#i-kv-mob');
    if (iKv) {
      iKv.innerHTML = '';
    }

    // Chips
    if (S.iFilter !== 'stock' && S.iFilter !== 'moved') S.iFilter = 'stock';
    var chipsHost = $('#i-chips'); chipsHost.textContent = '';
    [
      ['stock', 'In stock', n],
      ['moved', 'Moved', moved]
    ].forEach(function (d) {
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'chip';
      btn.setAttribute('aria-pressed', S.iFilter === d[0] ? 'true' : 'false');
      btn.appendChild(document.createTextNode(d[1]));
      var c = document.createElement('span'); c.className = 'c'; c.textContent = d[2];
      btn.appendChild(c);
      btn.addEventListener('click', function () {
        S.iFilter = d[0];
        renderInventoryTable();
      });
      chipsHost.appendChild(btn);
    });
  }

  function getVisibleInventory() {
    var f = S.iFilter;
    return (S.inventory || []).filter(function (c) {
      if (f === 'stock') return c.status === 'stock';
      if (f === 'moved') return c.status === 'moved';
      return true;
    });
  }

  function updateInventoryActions() {
    var vis = getVisibleInventory();
    var selCount = vis.filter(function (c) { return S.iSel[c.id]; }).length;
    var totalSel = Object.keys(S.iSel).length;

    var stockSelCount = vis.filter(function (c) { return S.iSel[c.id] && c.status === 'stock'; }).length;
    var btnMove = $('#btn-move');
    if (btnMove) {
      btnMove.disabled = (stockSelCount === 0);
      btnMove.textContent = stockSelCount ? 'Move to boxes (' + stockSelCount + ')' : 'Move to boxes';
    }

    var btnDel = $('#btn-del-selected-inv');
    if (btnDel) {
      btnDel.style.display = (S.iSubTab === 'crabs' && totalSel > 0) ? '' : 'none';
      btnDel.textContent = 'Delete selected (' + totalSel + ')';
    }

    var tickAll = $('#i-all');
    if (tickAll) {
      tickAll.checked = vis.length > 0 && selCount === vis.length;
      tickAll.indeterminate = selCount > 0 && selCount < vis.length;
    }

    // Contextual mobile selection bottom bar
    var selBar = $('#i-sel-bar-mob');
    var iCta = document.querySelector('.i-cta-bar');
    if (selBar) {
      var showSel = (S.iSubTab === 'crabs' && totalSel > 0);
      selBar.hidden = !showSel;
      if (iCta) iCta.classList.toggle('sel-active', showSel);
      if (showSel) {
        selBar.classList.toggle('has-move', stockSelCount > 0);
        if (stockSelCount > 0) {
          selBar.innerHTML =
            '<div class="msb-top">' +
              '<span class="msb-count">' + totalSel + ' selected</span>' +
              '<button type="button" class="msb-cancel sm" id="msb-i-cancel">Cancel</button>' +
            '</div>' +
            '<div class="msb-actions">' +
              '<button type="button" class="msb-move" id="msb-i-move">Move to boxes (' + stockSelCount + ') →</button>' +
              '<button type="button" class="msb-delete" id="msb-i-del">Delete</button>' +
            '</div>';
          var mBtn = $('#msb-i-move');
          if (mBtn) mBtn.addEventListener('click', function () {
            var origMove = $('#btn-move');
            if (origMove) origMove.click();
          });
        } else {
          selBar.innerHTML =
            '<span class="msb-count">' + totalSel + ' selected</span>' +
            '<div class="msb-btns">' +
              '<button type="button" class="msb-cancel" id="msb-i-cancel">Cancel</button>' +
              '<button type="button" class="msb-delete" id="msb-i-del">Delete</button>' +
            '</div>';
        }
        var cBtn = $('#msb-i-cancel');
        if (cBtn) cBtn.addEventListener('click', function () {
          S.iSel = {};
          renderInventoryTable();
        });
        var dBtn = $('#msb-i-del');
        if (dBtn) dBtn.addEventListener('click', function () {
          var origDel = $('#btn-del-selected-inv');
          if (origDel) origDel.click();
        });
      }
    }
  }

  function selectAllVisibleInventory(checked) {
    var vis = getVisibleInventory();
    if (checked) {
      vis.forEach(function (c) { S.iSel[c.id] = true; });
    } else {
      vis.forEach(function (c) { delete S.iSel[c.id]; });
    }
    renderInventoryTable();
  }

  function renderInventoryTable() {
    renderInventoryStats();
    renderDeliveriesTable();

    var curSub = S.iSubTab || 'crabs';
    var crabsCount = (S.inventory || []).length;
    var delivCount = (S.deliveries || []).length;
    if ($('#i-crabs-cnt')) $('#i-crabs-cnt').textContent = crabsCount;
    if ($('#i-deliv-cnt')) $('#i-deliv-cnt').textContent = delivCount;

    if ($('#btn-isub-crabs')) $('#btn-isub-crabs').setAttribute('aria-pressed', curSub === 'crabs' ? 'true' : 'false');
    if ($('#btn-isub-deliv')) $('#btn-isub-deliv').setAttribute('aria-pressed', curSub === 'deliv' ? 'true' : 'false');

    if ($('#i-page-crabs')) $('#i-page-crabs').hidden = (curSub !== 'crabs');
    if ($('#i-page-deliv')) $('#i-page-deliv').hidden = (curSub !== 'deliv');

    // Controls visibility based on active subpage
    if ($('#btn-move')) $('#btn-move').style.display = (curSub === 'crabs') ? '' : 'none';

    var vis = getVisibleInventory();
    var total = vis.length;
    var pageSize = S.invPageSize || 20;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (S.invPage < 1) S.invPage = 1;
    if (S.invPage > totalPages) S.invPage = totalPages;

    var page = S.invPage;
    var start = (page - 1) * pageSize;
    var pageRows = vis.slice(start, start + pageSize);

    var iCardsHost = $('#i-cards-mob');
    if (iCardsHost) {
      iCardsHost.textContent = '';
      if (pageRows.length > 0) {
        var group = document.createElement('div');
        group.className = 'mc-group';

        var saRow = document.createElement('label');
        saRow.className = 'mc-select-all';
        var saCb = document.createElement('input');
        saCb.type = 'checkbox';
        saCb.className = 'tick';
        var pageAllChecked = vis.length > 0 && vis.every(function (x) { return !!S.iSel[x.id]; });
        saCb.checked = pageAllChecked;
        saCb.addEventListener('change', function () {
          selectAllVisibleInventory(saCb.checked);
        });
        var saTxt = document.createElement('span');
        saTxt.textContent = 'Select all';
        saRow.appendChild(saCb);
        saRow.appendChild(saTxt);
        group.appendChild(saRow);

        pageRows.forEach(function (c) {
          var card = document.createElement('div');
          card.className = 'mc-row' + (S.iSel[c.id] ? ' selected' : '');

          var head = document.createElement('div');
          head.className = 'mc-head';
          var left = document.createElement('div');
          left.className = 'mc-head-l';
          var cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'tick';
          cb.checked = !!S.iSel[c.id];
          cb.addEventListener('click', function (e) { e.stopPropagation(); });
          cb.addEventListener('change', function () {
            if (cb.checked) S.iSel[c.id] = true; else delete S.iSel[c.id];
            card.classList.toggle('selected', cb.checked);
            updateInventoryActions();
          });
          var title = document.createElement('strong');
          title.className = 'mc-title';
          title.textContent = c.batch_no || ('#' + c.id);
          left.appendChild(cb);
          left.appendChild(title);

          var pill = document.createElement('span');
          pill.className = 'mc-pill ' + (c.status === 'moved' ? 'moved' : 'stock');
          pill.textContent = c.status === 'moved' ? 'Moved' : 'In stock';

          head.appendChild(left);
          head.appendChild(pill);

          var meta = document.createElement('div');
          meta.className = 'mc-meta';
          meta.innerHTML =
            '<div><span class="mk">Seller</span><span class="mv">' + (c.seller || '–').replace(/</g, '&lt;') + '</span></div>' +
            '<div><span class="mk">Weight</span><span class="mv">' + fmtKg(c.weight_g || 0) + ' kg</span></div>' +
            '<div><span class="mk">Price</span><span class="mv">' + (typeof c.price === 'number' ? fmtMoney(c.price) : '–') + '</span></div>';

          card.appendChild(head);
          card.appendChild(meta);
          card.addEventListener('click', function () {
            openEditCrabModal(c.id);
          });
          group.appendChild(card);
        });

        iCardsHost.appendChild(group);

        var showing = document.createElement('div');
        showing.className = 'mc-showing';
        showing.textContent = 'Showing ' + pageRows.length + ' of ' + total;
        iCardsHost.appendChild(showing);
      }
    }

    var host = $('#i-body'); host.textContent = '';

    $('#i-hint').textContent = (S.inventory.length === 0)
      ? 'No crabs in inventory. Tap Receive crabs when a delivery arrives from a seller.'
      : (vis.length === 0 ? 'No crabs match this filter.' : '');
    $('#i-wrap').hidden = (vis.length === 0);

    function td(text, cls) {
      var cell = document.createElement('td');
      if (cls) cell.className = cls;
      cell.textContent = text;
      return cell;
    }

    pageRows.forEach(function (c) {
      var tr = document.createElement('tr');
      tr.className = 'clickable-row' + (S.iSel[c.id] ? ' selected' : '');
      var tdTick = document.createElement('td');

      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'tick';
      cb.checked = !!S.iSel[c.id];
      cb.setAttribute('aria-label', 'Select crab ' + c.batch_no);
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () {
        if (cb.checked) S.iSel[c.id] = true;
        else delete S.iSel[c.id];
        tr.classList.toggle('selected', !!S.iSel[c.id]);
        updateInventoryActions();
      });
      tdTick.appendChild(cb);
      tr.appendChild(tdTick);

      tr.addEventListener('click', function (e) {
        if (e.target.closest('button, input, a')) return;
        if (S.iSel[c.id]) delete S.iSel[c.id];
        else S.iSel[c.id] = true;
        cb.checked = !!S.iSel[c.id];
        tr.classList.toggle('selected', !!S.iSel[c.id]);
        updateInventoryActions();
      });

      var tdBatch = document.createElement('td');
      if (c.status === 'stock') {
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'rowbtn';
        btn.textContent = c.batch_no;
        btn.addEventListener('click', function () { openEditCrabModal(c.id); });
        tdBatch.appendChild(btn);
      } else {
        tdBatch.textContent = c.batch_no;
      }
      tr.appendChild(tdBatch);

      tr.appendChild(td(c.seller || ''));
      tr.appendChild(td(fmtKg(c.weight_g), 'r'));
      tr.appendChild(td(typeof c.price === 'number' ? fmtMoney(c.price) : '–', 'r'));

      var tdSex = document.createElement('td');
      tdSex.appendChild(sexTag(c.sex));
      tr.appendChild(tdSex);

      tr.appendChild(td(fmtDate(c.date || c.moved_date)));
      tr.appendChild(td(c.status === 'stock' ? 'In stock' : '→ Box ' + fmtBoxNo(c.moved_to_box)));

      // Action column (Delete crab)
      var tdAct = document.createElement('td');
      tdAct.style.textAlign = 'center';
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger ghost small';
      delBtn.style.padding = '2px 8px';
      delBtn.style.fontSize = '12px';
      delBtn.textContent = 'Delete';
      delBtn.title = 'Delete crab ' + c.batch_no;
      delBtn.addEventListener('click', async function (e) {
        e.stopPropagation();
        if (!confirm('Are you sure you want to delete crab ' + c.batch_no + ' from inventory?')) return;
        try {
          await window.CrabApi.removeInventoryCrab(c.id);
          delete S.iSel[c.id];
          await loadData();
          renderInventoryTable();
          toast('Crab ' + c.batch_no + ' deleted');
        } catch (err) {
          toast(err.message);
        }
      });
      tdAct.appendChild(delBtn);
      tr.appendChild(tdAct);

      host.appendChild(tr);
    });

    updateInventoryActions();

    // Pager for Inventory Crabs
    buildPager(
      $('#i-crabs-pager'),
      $('#i-crabs-info'),
      total,
      page,
      pageSize,
      function (newPage) {
        S.invPage = newPage;
        renderInventoryTable();
      },
      function (newSize) {
        S.invPageSize = newSize;
        S.invPage = 1;
        renderInventoryTable();
      }
    );
  }

  function renderDeliveriesTable() {
    var dels = (S.deliveries || []).slice(); // already latest-first
    var total = dels.length;
    var pageSize = S.delivPageSize || 20;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (S.delivPage < 1) S.delivPage = 1;
    if (S.delivPage > totalPages) S.delivPage = totalPages;

    var page = S.delivPage;
    var start = (page - 1) * pageSize;
    var pageRows = dels.slice(start, start + pageSize);

    if ($('#i-deliv-wrap')) $('#i-deliv-wrap').hidden = (total === 0);
    if ($('#i-deliv-hint')) $('#i-deliv-hint').hidden = (total > 0);
    var host = $('#i-deliv'); host.textContent = '';

    function td(text, cls) {
      var cell = document.createElement('td');
      if (cls) cell.className = cls;
      cell.textContent = text;
      return cell;
    }

    pageRows.forEach(function (d) {
      // aggregate from inventory
      var crabsInDel = (S.inventory || []).filter(function (c) { return c.delivery_id === d.id; });
      var wSum = 0, costSum = 0, inStock = 0, moved = 0, hasCost = false;
      crabsInDel.forEach(function (c) {
        wSum += (c.weight_g || 0);
        if (typeof c.price === 'number') { costSum += c.price; hasCost = true; }
        if (c.status === 'stock') inStock++; else moved++;
      });

      var tr = document.createElement('tr');
      tr.appendChild(td(fmtDate(d.received_date)));
      tr.appendChild(td(d.seller || ''));
      tr.appendChild(td(String(crabsInDel.length), 'r'));
      tr.appendChild(td(fmtKg(wSum), 'r'));
      tr.appendChild(td(hasCost ? fmtMoney(costSum) : '–', 'r'));
      tr.appendChild(td(String(inStock), 'r'));
      tr.appendChild(td(String(moved), 'r'));

      // Action column (Delete delivery)
      var tdAct = document.createElement('td');
      tdAct.style.textAlign = 'center';
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger ghost small';
      delBtn.style.padding = '2px 8px';
      delBtn.style.fontSize = '12px';
      delBtn.textContent = 'Delete';
      delBtn.title = 'Delete delivery from ' + (d.seller || 'seller');
      delBtn.addEventListener('click', async function (e) {
        e.stopPropagation();
        var msg = 'Are you sure you want to delete delivery from ' + (d.seller || 'seller') + ' on ' + fmtDate(d.received_date) + '?';
        if (crabsInDel.length > 0) {
          msg += '\n\nThis will remove ' + crabsInDel.length + ' associated crab(s).';
        }
        if (!confirm(msg)) return;
        try {
          await window.CrabApi.removeDelivery(d.id);
          await loadData();
          renderInventoryTable();
          toast('Delivery deleted');
        } catch (err) {
          toast(err.message);
        }
      });
      tdAct.appendChild(delBtn);
      tr.appendChild(tdAct);

      host.appendChild(tr);
    });

    // Pager for Deliveries
    buildPager(
      $('#i-deliv-pager'),
      $('#i-deliv-info'),
      total,
      page,
      pageSize,
      function (newPage) {
        S.delivPage = newPage;
        renderDeliveriesTable();
      },
      function (newSize) {
        S.delivPageSize = newSize;
        S.delivPage = 1;
        renderDeliveriesTable();
      }
    );
  }

  /* Receive Crabs Modal */
  function syncReceiveRows(count) {
    if (RC.rows.length > count) {
      RC.rows.length = count;
      return;
    }
    var usedMap = usedBatchNumbers();
    RC.rows.forEach(function (r) { if (r.bn) usedMap[r.bn.trim().toLowerCase()] = 1; });
    var needed = count - RC.rows.length;
    var suggested = nextBatchNumbers(needed, usedMap);

    suggested.forEach(function (v) {
      RC.rows.push({ bn: v, g: '', price: '', expDays: '', sex: '' });
    });
  }

  function calcReceiveLive() {
    var sumG = 0, countG = 0, costSum = 0, countCost = 0;
    RC.rows.forEach(function (r) {
      var g = kgToG(r.g);
      if (g !== null && g > 0) { sumG += g; countG++; }
      var p = num(r.price);
      if (p !== null && p >= 0) { costSum += p; countCost++; }
    });

    var parts = [];
    if (countG > 0) {
      parts.push(countG + ' of ' + RC.rows.length + ' weighed · total ' + fmtKg(sumG) + ' kg · average ' + fmtKg(sumG / countG) + ' kg');
    }
    if (countCost > 0) {
      parts.push('total cost ' + fmtMoney(costSum));
    }
    $('#rc-calc').textContent = parts.join(' · ');
  }

  function renderReceiveCards() {
    var host = $('#rc-rows'); host.textContent = '';
    RC.rows.forEach(function (r, i) {
      var card = document.createElement('div'); card.className = 'rcard';
      var title = document.createElement('h4'); title.textContent = 'Crab ' + (i + 1);
      card.appendChild(title);

      var g3 = document.createElement('div'); g3.className = 'g3';

      // Batch no.
      var fBn = document.createElement('div'); fBn.className = 'field';
      var lBn = document.createElement('label'); lBn.className = 'lbl'; lBn.textContent = 'Batch no.';
      var inBn = document.createElement('input'); inBn.type = 'text'; inBn.maxLength = 20; inBn.value = r.bn;
      inBn.addEventListener('input', function () { r.bn = inBn.value; });
      fBn.appendChild(lBn); fBn.appendChild(inBn); g3.appendChild(fBn);

      // Weight (kg)
      var fW = document.createElement('div'); fW.className = 'field';
      var lW = document.createElement('label'); lW.className = 'lbl'; lW.textContent = 'Weight (kg)';
      var inW = document.createElement('input'); inW.type = 'number'; inW.inputMode = 'decimal'; inW.min = '0'; inW.step = '0.001'; inW.value = r.g;
      inW.placeholder = 'e.g. 0.085';
      inW.addEventListener('input', function () { r.g = inW.value; calcReceiveLive(); });
      fW.appendChild(lW); fW.appendChild(inW); g3.appendChild(fW);

      // Price (Rs)
      var fP = document.createElement('div'); fP.className = 'field';
      var lP = document.createElement('label'); lP.className = 'lbl'; lP.textContent = 'Price (₹)';
      var inP = document.createElement('input'); inP.type = 'number'; inP.inputMode = 'decimal'; inP.min = '0'; inP.step = '1'; inP.value = r.price;
      inP.addEventListener('input', function () { r.price = inP.value; calcReceiveLive(); });
      fP.appendChild(lP); fP.appendChild(inP); g3.appendChild(fP);

      // Expected days (water to mud)
      var fExp = document.createElement('div'); fExp.className = 'field';
      var lExp = document.createElement('label'); lExp.className = 'lbl'; lExp.textContent = 'Expected days';
      var inExp = document.createElement('input'); inExp.type = 'number'; inExp.inputMode = 'numeric'; inExp.min = '1'; inExp.step = '1'; inExp.value = r.expDays || '';
      inExp.placeholder = 'e.g. 30';
      inExp.addEventListener('input', function () { r.expDays = inExp.value; });
      fExp.appendChild(lExp); fExp.appendChild(inExp); g3.appendChild(fExp);

      card.appendChild(g3);

      // Large Male / Female Buttons
      var sexHost = document.createElement('div');
      setupSexPicker(sexHost, r.sex, function (val) { r.sex = val; });
      card.appendChild(sexHost);

      host.appendChild(card);
    });

    calcReceiveLive();
  }

  function openReceiveModal() {
    $('#rc-seller').value = '';
    $('#rc-date').value = today();
    $('#rc-count').value = 10;
    $('#rc-priceall').value = '';
    populateSpeciesDropdown($('#rc-species'), S.species[0]);

    RC.rows = [];
    syncReceiveRows(10);
    renderReceiveCards();

    $('#receive-modal').hidden = false;
    closeAllPartyDropdowns(null);
  }

  async function saveReceiveCrabs() {
    if (S.saving) return;
    var seller = $('#rc-seller').value.trim();
    var rDate = $('#rc-date').value;
    var species = $('#rc-species').value;

    if (!seller) { toast('Enter the seller name.'); $('#rc-seller').focus(); return; }
    if (!rDate) { toast('Pick the received date.'); $('#rc-date').focus(); return; }

    var usedMap = usedBatchNumbers();
    var seenInDelivery = {};

    for (var i = 0; i < RC.rows.length; i++) {
      var r = RC.rows[i];
      var bn = (r.bn || '').trim();
      var k = bn.toLowerCase();
      if (!bn) { toast('Enter batch number for crab ' + (i + 1)); return; }
      if (seenInDelivery[k]) { toast('Batch number ' + bn + ' is repeated in this delivery.'); return; }
      seenInDelivery[k] = 1;
      if (usedMap[k]) { toast('Batch number ' + bn + ' is already used in ' + usedMap[k] + '.'); return; }

      var g = kgToG(r.g);
      if (g === null || g <= 0) { toast('Enter valid weight for crab ' + (i + 1)); return; }
      if (g > 10000000) { toast('Weight must be 10,000 kg or less for crab ' + (i + 1)); return; }
      var p = num(r.price);
      if (p !== null && p < 0) { toast('Price cannot be negative for crab ' + (i + 1)); return; }
      if (p !== null && p > 100000000) { toast('Price is too large for crab ' + (i + 1)); return; }
      var ed = parseInt(r.expDays, 10);
      if (r.expDays !== '' && (!isFinite(ed) || ed > 3650)) { toast('Expected days must be 3650 or less for crab ' + (i + 1)); return; }
    }

    var crabsPayload = RC.rows.map(function (r) {
      var expVal = parseInt(r.expDays, 10);
      return {
        batch_no: r.bn.trim(),
        weight_g: kgToG(r.g),
        price: r.price !== '' ? parseFloat(r.price) : null,
        expected_days: (isFinite(expVal) && expVal > 0) ? expVal : null,
        sex: r.sex || null,
        species: species
      };
    });

    S.saving = true;
    $('#rc-save').disabled = true;

    try {
      await window.CrabApi.receiveCrabs(seller, rDate, species, crabsPayload);
      await loadData();
      $('#receive-modal').hidden = true;
      renderAll();
      toast(crabsPayload.length + (crabsPayload.length === 1 ? ' crab' : ' crabs') + ' added to inventory');
    } catch (err) {
      toast('Could not save inventory: ' + err.message);
    } finally {
      S.saving = false;
      $('#rc-save').disabled = false;
    }
  }

  /* Edit Crab Modal */
  function openEditCrabModal(id) {
    var c = (S.inventory || []).find(function (x) { return x.id === id; });
    if (!c || c.status === 'moved') return;
    crabEditId = id;
    crabDelArmed = false;

    $('#cr-title').textContent = 'Crab ' + c.batch_no;
    $('#cr-sub').textContent = (c.seller || '') + ' · ' + fmtDate(c.date);
    $('#cr-bn').value = c.batch_no || '';
    $('#cr-g').value = toKg(c.weight_g);
    $('#cr-price').value = typeof c.price === 'number' ? c.price : '';
    crabSexPicker.set(c.sex || '');
    populateSpeciesDropdown($('#cr-species'), c.species);
    $('#cr-notes').value = c.notes || '';
    $('#cr-del').textContent = 'Remove from inventory';

    $('#crab-modal').hidden = false;
    $('#cr-g').focus();
  }

  async function saveEditCrab() {
    var c = (S.inventory || []).find(function (x) { return x.id === crabEditId; });
    if (!c) { $('#crab-modal').hidden = true; return; }

    var bn = $('#cr-bn').value.trim();
    var g = kgToG($('#cr-g').value);
    var p = $('#cr-price').value !== '' ? parseFloat($('#cr-price').value) : null;
    var used = usedBatchNumbers(c.id);

    if (!bn) { toast('Enter batch number.'); $('#cr-bn').focus(); return; }
    if (used[bn.toLowerCase()]) { toast('Batch number ' + bn + ' is already in use in ' + used[bn.toLowerCase()] + '.'); return; }
    if (g === null || g <= 0) { toast('Enter valid weight in kg.'); $('#cr-g').focus(); return; }
    if (g > 10000000) { toast('Weight must be 10,000 kg or less.'); $('#cr-g').focus(); return; }
    if (p !== null && p < 0) { toast('Price cannot be negative.'); $('#cr-price').focus(); return; }
    if (p !== null && p > 100000000) { toast('Price cannot exceed ₹10,00,00,000.'); $('#cr-price').focus(); return; }

    var patch = {
      batch_no: bn,
      weight_g: g,
      price: p,
      sex: crabSexPicker.get(),
      species: $('#cr-species').value,
      notes: $('#cr-notes').value.trim()
    };

    try {
      await window.CrabApi.updateInventoryCrab(c.id, patch);
      await loadData();
      $('#crab-modal').hidden = true;
      renderAll();
      toast('Crab saved');
    } catch (err) {
      toast('Could not save crab: ' + err.message);
    }
  }

  async function deleteCrab() {
    if (!crabDelArmed) {
      crabDelArmed = true;
      $('#cr-del').textContent = 'Tap again to remove';
      setTimeout(function () {
        if (crabDelArmed) { crabDelArmed = false; $('#cr-del').textContent = 'Remove from inventory'; }
      }, 4000);
      return;
    }

    try {
      await window.CrabApi.removeInventoryCrab(crabEditId);
      S.inventory = S.inventory.filter(function (x) { return x.id !== crabEditId; });
      delete S.iSel[crabEditId];
      $('#crab-modal').hidden = true;
      renderAll();
      toast('Crab removed from inventory');
    } catch (err) {
      toast('Could not remove crab: ' + err.message);
    }
  }

  /* Move to Boxes Modal */
  function openMoveToBoxesModal() {
    var selCrabs = (S.inventory || []).filter(function (c) {
      return c.status === 'stock' && S.iSel[c.id];
    });
    if (!selCrabs.length) return;

    MV.list = selCrabs;
    MV.inputs = {};
    var freeBoxes = emptyBoxNumbers();

    var host = $('#mv-rows'); host.textContent = '';
    var hasCustomFmt = !!parseBoxFormat((S.settings || {}).box_format);
    selCrabs.forEach(function (c, i) {
      var tr = document.createElement('tr');
      var td1 = document.createElement('td'); td1.textContent = c.batch_no; tr.appendChild(td1);
      var td2 = document.createElement('td'); td2.className = 'r'; td2.textContent = fmtKg(c.weight_g); tr.appendChild(td2);

      var td3 = document.createElement('td');
      var inp = document.createElement('input');
      if (hasCustomFmt) {
        inp.type = 'text';
        inp.autocomplete = 'off';
      } else {
        inp.type = 'number'; inp.inputMode = 'numeric'; inp.min = '1'; inp.max = '1000'; inp.step = '1';
      }
      inp.value = freeBoxes[i] ? fmtBoxNo(freeBoxes[i]) : '';
      inp.style.minWidth = '75px';
      inp.setAttribute('aria-label', 'Box number for ' + c.batch_no);
      td3.appendChild(inp);
      tr.appendChild(td3);

      MV.inputs[c.id] = inp;
      host.appendChild(tr);
    });

    $('#mv-date').value = today();
    var freeCount = freeBoxes.length;
    $('#mv-calc').textContent = selCrabs.length + (selCrabs.length === 1 ? ' crab' : ' crabs') + ' selected · ' +
      freeCount + ' empty ' + (freeCount === 1 ? 'box' : 'boxes') + ' available';

    $('#move-modal').hidden = false;
  }

  async function saveMoveToBoxes() {
    var date = $('#mv-date').value;
    if (!date) { toast('Pick the stocking date.'); $('#mv-date').focus(); return; }

    var assignments = [];
    var seenBoxes = {};

    for (var i = 0; i < MV.list.length; i++) {
      var c = MV.list[i];
      var inp = MV.inputs[c.id];
      var bNo = parseBoxInput(inp.value);
      if (isNaN(bNo) || bNo < 1 || bNo > 1000) {
        toast('Enter a valid box number (1–1000) for ' + c.batch_no + '.');
        inp.focus(); return;
      }
      if (S.boxes[bNo]) {
        toast('Box ' + fmtBoxNo(bNo) + ' is already occupied. Pick an empty box.');
        inp.focus(); return;
      }
      if (seenBoxes[bNo]) {
        toast('Box ' + fmtBoxNo(bNo) + ' is assigned more than once.');
        inp.focus(); return;
      }
      seenBoxes[bNo] = 1;
      assignments.push({ crab_id: c.id, box_no: bNo, expected_days: c.expected_days || null });
    }

    try {
      var res = await window.CrabApi.moveToBoxes(date, assignments);
      // Reload boxes & inventory
      await loadData();
      S.iSel = {};
      $('#move-modal').hidden = true;
      renderAll();
      toast('Moved ' + assignments.length + (assignments.length === 1 ? ' crab' : ' crabs') + ' to boxes');
    } catch (err) {
      toast('Could not move crabs: ' + err.message);
    }
  }

  /* ---------- 3. HARVEST TAB ---------- */
  var HARVEST_SIZES = [
    'Jumbo / XXL',
    'Extra Large (XL)',
    'Big / Large (L)',
    'Medium (M)',
    'Local / Small (GL)'
  ];

  function shortSizeCode(sz) {
    var map = {
      'Jumbo / XXL': 'XXL',
      'Extra Large (XL)': 'XL',
      'Big / Large (L)': 'L',
      'Medium (M)': 'M',
      'Local / Small (GL)': 'GL'
    };
    return map[sz] || sz || 'Ungraded';
  }

  function harvestLotHasPrice(h) {
    if (!h) return false;
    return (h.total_price !== null && h.total_price !== undefined) ||
      (h.price_per_kg !== null && h.price_per_kg !== undefined);
  }

  function harvestLotRevenue(h) {
    if (!h) return 0;
    if (h.total_price !== null && h.total_price !== undefined) {
      return Number(h.total_price) || 0;
    }
    var netG = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
    return h.price_per_kg ? (netG / 1000) * h.price_per_kg : 0;
  }

  function harvestEffectiveRate(h) {
    if (!h) return null;
    var netG = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
    if (h.accepted_total_price !== null && h.accepted_total_price !== undefined && netG > 0) {
      return Number(h.accepted_total_price) / (netG / 1000);
    }
    if (h.total_price !== null && h.total_price !== undefined && netG > 0 && !(h.rejected_total_price > 0)) {
      return Number(h.total_price) / (netG / 1000);
    }
    return (h.price_per_kg !== null && h.price_per_kg !== undefined) ? Number(h.price_per_kg) : null;
  }

  function formatHarvestSizeSummary(h) {
    var items = (h && h.items) ? h.items : [];
    if (!items.length) return (h && h.size) ? h.size : '';
    var accItems = items.filter(function (i) { return !i.rejected && i.outcome !== 'rejected'; });
    var target = accItems.length ? accItems : items;
    var counts = {};
    target.forEach(function (i) {
      var sz = i.size || (h && h.size) || 'Ungraded';
      counts[sz] = (counts[sz] || 0) + 1;
    });
    var keys = Object.keys(counts);
    if (keys.length === 1 && !accItems.length) return keys[0];
    if (keys.length === 1 && items.length === accItems.length) return keys[0];
    return keys.map(function (k) { return counts[k] + ' ' + shortSizeCode(k); }).join(', ');
  }

  function renderHarvestStats() {
    var list = S.harvests || [];
    var totalCrabs = 0, totalG = 0, totalRejCrabs = 0, totalRejG = 0, totalRev = 0, daySum = 0, dayCount = 0;

    list.forEach(function (h) {
      var items = h.items || [];
      var lotBoxes = items.length || 1;
      var rejC = Math.min(lotBoxes, Number(h.rejected_count) || 0);
      var accC = Math.max(0, lotBoxes - rejC);
      var rejG = Number(h.rejected_weight_g) || 0;
      var netG = Math.max(0, (h.total_weight_g || 0) - rejG);
      totalCrabs += accC;
      totalRejCrabs += rejC;
      totalRejG += rejG;
      totalG += netG;
      totalRev += harvestLotRevenue(h);
      items.forEach(function (i) {
        if (i.stock_date) {
          daySum += Math.max(0, dayDiff(i.stock_date, h.harvest_date));
          dayCount++;
        }
      });
    });

    var readyBoxes = 0, deadBoxes = 0;
    Object.keys(S.boxes).forEach(function (k) {
      var b = S.boxes[k];
      if (!b) return;
      if (b.status === 'harvest') readyBoxes++;
      else if (b.status === 'dead') deadBoxes++;
    });

    var survivalTot = totalCrabs + readyBoxes + deadBoxes;
    var survivalPct = survivalTot > 0 ? Math.round(((totalCrabs + readyBoxes) / survivalTot) * 100) : '–';

    strip('#h-stats', [
      ['Crabs harvested', totalCrabs, ''],
      ['Net weight', list.length ? (totalG / 1000).toFixed(2) : '–', list.length ? 'kg' : ''],
      ['Rejected', totalRejCrabs + (totalRejG > 0 ? ' (' + (totalRejG / 1000).toFixed(2) + ' kg)' : ''), ''],
      ['Revenue', list.length ? fmtMoney(totalRev) : '–', ''],
      ['Avg weight', totalCrabs ? fmtKg(totalG / totalCrabs) : '–', totalCrabs ? 'kg' : ''],
      ['Avg days in box', dayCount ? Math.round(daySum / dayCount) : '–', dayCount ? 'days' : ''],
      ['Boxes in Harvest', readyBoxes, ''],
      ['Survival', survivalPct, survivalPct !== '–' ? '%' : '']
    ]);

    var hMob = $('#h-stats-mob');
    if (hMob) {
      hMob.innerHTML =
        '<div class="msc-grid">' +
          '<div class="msc-m"><span class="mv">' + totalCrabs + '</span><span class="mk">Crabs harvested</span></div>' +
          '<div class="msc-m"><span class="mv">' + (list.length ? (totalG / 1000).toFixed(2) + '<small> kg</small>' : '–') + '</span><span class="mk">Net weight</span></div>' +
          '<div class="msc-m"><span class="mv">' + (list.length ? fmtMoney(totalRev) : '–') + '</span><span class="mk">Revenue</span></div>' +
        '</div>';
    }
    var hKv = $('#h-kv-mob');
    if (hKv) {
      hKv.innerHTML =
        '<div class="mkv-grid-3">' +
          '<div class="mkv-cell"><span class="mk">Rejected</span><span class="mv">' + totalRejCrabs + (totalRejG > 0 ? ' <small>(' + (totalRejG / 1000).toFixed(2) + ' kg)</small>' : '') + '</span></div>' +
          '<div class="mkv-cell"><span class="mk">Avg weight</span><span class="mv">' + (totalCrabs ? fmtKg(totalG / totalCrabs) + ' kg' : '–') + '</span></div>' +
          '<div class="mkv-cell"><span class="mk">Days in box</span><span class="mv">' + (dayCount ? Math.round(daySum / dayCount) + ' d' : '–') + '</span></div>' +
        '</div>' +
        '<div class="mkv-grid-2">' +
          '<div class="mkv-cell"><span class="mk">Boxes in harvest</span><span class="mv">' + readyBoxes + '</span></div>' +
          '<div class="mkv-cell"><span class="mk">Survival</span><span class="mv">' + (survivalPct !== '–' ? survivalPct + '%' : '–') + '</span></div>' +
        '</div>';
    }
  }

  function updateHarvestActions() {
    var allLots = S.harvests || [];
    var totalSel = Object.keys(S.hSelLots).length;
    var btnDelH = $('#btn-del-selected-harvest');
    if (btnDelH) {
      btnDelH.style.display = (S.hSubTab === 'lots' && totalSel > 0) ? '' : 'none';
      btnDelH.textContent = 'Delete selected (' + totalSel + ')';
    }

    var tickAll = $('#h-all');
    if (tickAll) {
      var pageSize = S.harvestPageSize || 20;
      var page = S.harvestPage || 1;
      var start = (page - 1) * pageSize;
      var pageLots = allLots.slice(start, start + pageSize);
      var pageSelCount = pageLots.filter(function (h) { return S.hSelLots[h.id]; }).length;
      tickAll.checked = pageLots.length > 0 && pageSelCount === pageLots.length;
      tickAll.indeterminate = pageSelCount > 0 && pageSelCount < pageLots.length;
    }

    // Contextual mobile selection bottom bar for Harvest
    var hSelBar = $('#h-sel-bar-mob');
    var hCta = document.querySelector('.h-cta-bar');
    if (hSelBar) {
      var showHSel = (S.hSubTab === 'lots' && totalSel > 0);
      hSelBar.hidden = !showHSel;
      if (hCta) hCta.classList.toggle('sel-active', showHSel);
      if (showHSel) {
        hSelBar.innerHTML =
          '<span class="msb-count">' + totalSel + ' selected</span>' +
          '<div class="msb-btns">' +
            '<button type="button" class="msb-cancel" id="msb-h-cancel">Cancel</button>' +
            '<button type="button" class="msb-delete" id="msb-h-del">Delete</button>' +
          '</div>';
        var hcBtn = $('#msb-h-cancel');
        if (hcBtn) hcBtn.addEventListener('click', function () {
          S.hSelLots = {};
          renderHarvestTable();
        });
        var hdBtn = $('#msb-h-del');
        if (hdBtn) hdBtn.addEventListener('click', function () {
          var origDelH = $('#btn-del-selected-harvest');
          if (origDelH) origDelH.click();
        });
      }
    }
  }

  function renderHarvestTable() {
    renderHarvestStats();
    renderProfitTable();

    var curSub = S.hSubTab || 'lots';

    // Update subtab chips and counts
    var allLots = (S.harvests || []).slice();
    var lotsCount = allLots.length;
    var profitCount = (S.profits || []).length;
    if ($('#h-lots-cnt')) $('#h-lots-cnt').textContent = lotsCount;
    if ($('#h-profit-cnt')) $('#h-profit-cnt').textContent = profitCount;

    if ($('#btn-hsub-lots')) $('#btn-hsub-lots').setAttribute('aria-pressed', curSub === 'lots' ? 'true' : 'false');
    if ($('#btn-hsub-profit')) $('#btn-hsub-profit').setAttribute('aria-pressed', curSub === 'profit' ? 'true' : 'false');

    // Toggle subpage containers
    if ($('#h-page-lots')) $('#h-page-lots').hidden = (curSub !== 'lots');
    if ($('#h-page-profit')) $('#h-page-profit').hidden = (curSub !== 'profit');

    // Controls visibility based on active subpage
    if ($('#btn-log-harvest')) $('#btn-log-harvest').style.display = (curSub === 'lots') ? '' : 'none';

    var total = lotsCount;
    var pageSize = S.harvestPageSize || 20;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (S.harvestPage < 1) S.harvestPage = 1;
    if (S.harvestPage > totalPages) S.harvestPage = totalPages;

    var page = S.harvestPage;
    var start = (page - 1) * pageSize;
    var pageLots = allLots.slice(start, start + pageSize);

    $('#h-hint').textContent = (lotsCount === 0)
      ? 'No harvests logged yet. Put a box in Harvest status, then tap Log harvest.'
      : '';
    $('#h-wrap').hidden = (lotsCount === 0);

    var hCardsHost = $('#h-cards-mob');
    if (hCardsHost) {
      hCardsHost.textContent = '';
      pageLots.forEach(function (h, idx) {
        var lotNo = start + idx + 1;
        var card = document.createElement('div');
        card.className = 'mc-lot-card' + (S.hSelLots[h.id] ? ' selected' : '');

        var head = document.createElement('div');
        head.className = 'mc-head';
        var left = document.createElement('div');
        left.className = 'mc-head-l';
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'tick';
        cb.checked = !!S.hSelLots[h.id];
        cb.addEventListener('click', function (e) { e.stopPropagation(); });
        cb.addEventListener('change', function () {
          if (cb.checked) S.hSelLots[h.id] = true; else delete S.hSelLots[h.id];
          card.classList.toggle('selected', cb.checked);
          updateHarvestActions();
        });
        var title = document.createElement('strong');
        title.className = 'mc-title';
        title.textContent = 'Lot ' + lotNo;
        left.appendChild(cb);
        left.appendChild(title);

        head.appendChild(left);

        var netG = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
        var hasPrice = harvestLotHasPrice(h);
        var rev = harvestLotRevenue(h);
        var szLabel = formatHarvestSizeSummary(h);
        var rejC = Number(h.rejected_count) || 0;
        var retC = Number(h.returned_count) || 0;
        var docCount = (h.files || []).length;

        var meta = document.createElement('div');
        meta.className = 'mc-meta';
        meta.innerHTML =
          '<div><span class="mk">Revenue</span><span class="mv">' + (hasPrice ? fmtMoney(rev) : '<span class="h-pill h-pill-pending">Pending ₹</span>') + '</span></div>' +
          '<div><span class="mk">Size &amp; Net</span><span class="mv">' + (szLabel ? dashEsc(szLabel) + ' · ' : '') + fmtKg(netG) + ' kg' + (rejC ? ' · ' + rejC + ' rej' : '') + (retC ? ' · ' + retC + ' ret' : '') + '</span></div>' +
          '<div><span class="mk">Buyer</span><span class="mv">' + (h.buyer ? String(h.buyer).replace(/</g, '&lt;') : '–') + (docCount > 0 ? ' · ' + docCount + ' file' + (docCount > 1 ? 's' : '') : '') + '</span></div>';

        card.appendChild(head);
        card.appendChild(meta);
        card.addEventListener('click', function () {
          openHarvestModal(h.id);
        });
        hCardsHost.appendChild(card);
      });
    }

    var body = $('#h-body'); body.textContent = '';
    var foot = $('#h-foot'); foot.textContent = '';

    function td(text, cls) {
      var cell = document.createElement('td');
      if (cls) cell.className = cls;
      cell.textContent = text;
      return cell;
    }

    var totCrabs = 0, totG = 0, totRejG = 0, totRejC = 0, totRev = 0;
    pageLots.forEach(function (h) {
      var tr = document.createElement('tr');
      tr.className = 'clickable-row' + (S.hSelLots[h.id] ? ' selected' : '');

      // Checkbox cell
      var tdTick = document.createElement('td');
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'tick';
      cb.checked = !!S.hSelLots[h.id];
      cb.setAttribute('aria-label', 'Select harvest lot ' + fmtDate(h.harvest_date));
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () {
        if (cb.checked) S.hSelLots[h.id] = true;
        else delete S.hSelLots[h.id];
        tr.classList.toggle('selected', !!S.hSelLots[h.id]);
        updateHarvestActions();
      });
      tdTick.appendChild(cb);
      tr.appendChild(tdTick);

      tr.addEventListener('click', function (e) {
        if (e.target.closest('button, input, a')) return;
        if (S.hSelLots[h.id]) delete S.hSelLots[h.id];
        else S.hSelLots[h.id] = true;
        cb.checked = !!S.hSelLots[h.id];
        tr.classList.toggle('selected', !!S.hSelLots[h.id]);
        updateHarvestActions();
      });

      var tdDate = document.createElement('td');
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'rowbtn';
      btn.textContent = fmtDate(h.harvest_date);
      btn.addEventListener('click', function () { openHarvestModal(h.id); });
      tdDate.appendChild(btn);
      tr.appendChild(tdDate);

      var boxNums = (h.items || []).map(function (i) { return i.box_no; }).sort(function (a, b) { return a - b; });
      var rejC = Number(h.rejected_count) || 0;
      var rejG = Number(h.rejected_weight_g) || 0;
      var netG = Math.max(0, (h.total_weight_g || 0) - rejG);

      var tdBoxes = document.createElement('td');
      if (boxNums.length) {
        var boxPill = document.createElement('span');
        boxPill.className = 'h-pill h-pill-box';
        boxPill.textContent = boxNums.map(function (bn) { return fmtBoxNo(bn); }).join(', ');
        tdBoxes.appendChild(boxPill);
      } else {
        tdBoxes.textContent = '–';
      }
      tr.appendChild(tdBoxes);

      var tdWeight = td(fmtKg(netG) + ' kg', 'r h-num');
      tr.appendChild(tdWeight);

      var rejCell = document.createElement('td');
      rejCell.className = 'r';
      var retC = Number(h.returned_count) || 0;
      if (rejC || rejG || retC) {
        if (rejC || rejG) {
          var rejPill = document.createElement('span');
          rejPill.className = 'h-pill h-pill-rej';
          var rejTxt = rejC ? rejC + ' (' + fmtKg(rejG) + ' kg)' : fmtKg(rejG) + ' kg';
          if (h.rejected_total_price > 0) rejTxt += ' · ' + fmtMoney(h.rejected_total_price);
          rejPill.textContent = rejTxt;
          if (h.rejection_reason) rejPill.title = h.rejection_reason;
          rejCell.appendChild(rejPill);
        }
        if (retC) {
          var retPill = document.createElement('span');
          retPill.className = 'h-pill h-pill-ret';
          retPill.style.marginLeft = (rejC || rejG) ? '4px' : '0';
          retPill.textContent = retC + ' back';
          retPill.title = 'Returned to growing boxes';
          rejCell.appendChild(retPill);
        }
      } else {
        rejCell.textContent = '–';
        rejCell.className = 'r muted';
      }
      tr.appendChild(rejCell);

      var tdSize = document.createElement('td');
      var szSummary = formatHarvestSizeSummary(h);
      if (szSummary) {
        var szPill = document.createElement('span');
        szPill.className = 'h-pill h-pill-size';
        szPill.textContent = szSummary;
        szPill.title = szSummary;
        tdSize.appendChild(szPill);
      } else {
        tdSize.textContent = '–';
      }
      tr.appendChild(tdSize);

      var effRate = harvestEffectiveRate(h);
      tr.appendChild(td(effRate ? '₹' + String(Math.round(effRate)) : '–', 'r h-num'));

      var hasPrice = harvestLotHasPrice(h);
      var rev = harvestLotRevenue(h);
      var tdRev = document.createElement('td');
      tdRev.className = 'r h-rev';
      if (hasPrice) {
        tdRev.textContent = fmtMoney(rev);
      } else {
        var pendPill = document.createElement('span');
        pendPill.className = 'h-pill h-pill-pending';
        pendPill.textContent = 'Pending ₹';
        tdRev.appendChild(pendPill);
      }
      tr.appendChild(tdRev);
      tr.appendChild(td(h.buyer || ''));

      var nFiles = h.files ? h.files.length : 0;
      tr.appendChild(td(nFiles ? nFiles + (nFiles === 1 ? ' file' : ' files') : '–'));

      // Action cell (Delete single harvest)
      var tdAct = document.createElement('td');
      tdAct.style.textAlign = 'center';
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger ghost small';
      delBtn.style.padding = '2px 8px';
      delBtn.style.fontSize = '12px';
      delBtn.textContent = 'Delete';
      delBtn.title = 'Delete harvest lot';
      delBtn.addEventListener('click', async function (e) {
        e.stopPropagation();
        if (!confirm('Are you sure you want to delete this harvest lot from ' + fmtDate(h.harvest_date) + '?')) return;
        try {
          await window.CrabApi.deleteHarvest(h.id);
          delete S.hSelLots[h.id];
          await loadData();
          renderHarvestTable();
          toast('Harvest lot deleted');
        } catch (err) {
          toast(err.message);
        }
      });
      tdAct.appendChild(delBtn);
      tr.appendChild(tdAct);

      body.appendChild(tr);

      var lotBoxCount = h.items ? h.items.length : 1;
      totCrabs += Math.max(0, lotBoxCount - Math.min(lotBoxCount, rejC));
      totG += netG;
      totRejC += rejC;
      totRejG += rejG;
      totRev += rev;
    });

    if (pageLots.length > 0) {
      var fTr = document.createElement('tr');
      fTr.appendChild(td('')); // for checkbox column
      fTr.appendChild(td('Page Total'));
      fTr.appendChild(td(totCrabs + (totCrabs === 1 ? ' crab' : ' crabs')));
      fTr.appendChild(td(fmtKg(totG), 'r'));
      fTr.appendChild(td((totRejC || totRejG) ? (totRejC + ' (' + fmtKg(totRejG) + ' kg)') : '–', 'r'));
      fTr.appendChild(td(''));
      fTr.appendChild(td('', 'r'));
      fTr.appendChild(td(fmtMoney(totRev), 'r'));
      fTr.appendChild(td(''));
      fTr.appendChild(td(''));
      fTr.appendChild(td('')); // for action column
      foot.appendChild(fTr);
    }

    updateHarvestActions();

    // Pager for Harvest Lots
    buildPager(
      $('#h-lots-pager'),
      null,
      total,
      page,
      pageSize,
      function (newPage) {
        S.harvestPage = newPage;
        renderHarvestTable();
      },
      function (newSize) {
        S.harvestPageSize = newSize;
        S.harvestPage = 1;
        renderHarvestTable();
      }
    );
  }

  function renderProfitTable() {
    var allRows = (S.profits || []).slice(); // already latest-first from API
    var total = allRows.length;
    if ($('#h-profit-cnt')) $('#h-profit-cnt').textContent = total;
    var pageSize = S.profitPageSize;
    var totalPages = Math.max(1, Math.ceil(total / pageSize));
    // clamp page
    if (S.profitPage < 1) S.profitPage = 1;
    if (S.profitPage > totalPages) S.profitPage = totalPages;

    var page = S.profitPage;
    var start = (page - 1) * pageSize;
    var rows = allRows.slice(start, start + pageSize);

    $('#h-profit-wrap').hidden = (total === 0);
    if ($('#h-profit-hint')) $('#h-profit-hint').hidden = (total > 0);
    var body = $('#h-profit'); body.textContent = '';
    var foot = $('#h-pfoot'); foot.textContent = '';

    function td(text, cls) {
      var cell = document.createElement('td');
      if (cls) cell.className = cls;
      cell.textContent = text;
      return cell;
    }

    // Page rows
    var tc = 0, ts = 0, tp = 0, countP = 0;
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      tr.appendChild(td(r.batch_no));
      tr.appendChild(td(fmtDate(r.harvest_date)));
      tr.appendChild(td(fmtBoxNo(r.box_no)));
      tr.appendChild(td(fmtKg(r.final_weight_g), 'r'));
      tr.appendChild(td(r.buying_price !== null ? fmtMoney(r.buying_price) : '–', 'r'));
      tr.appendChild(td(r.selling_price !== null ? fmtMoney(r.selling_price) : '–', 'r'));

      var pCell = td(r.profit !== null ? (r.profit < 0 ? '-' : '') + fmtMoney(Math.abs(r.profit)) : '–', 'r');
      if (r.profit !== null) {
        pCell.style.color = (r.profit >= 0) ? 'var(--good)' : 'var(--accent)';
        pCell.style.fontWeight = '600';
        tc += (r.buying_price || 0);
        ts += (r.selling_price || 0);
        tp += r.profit;
        countP++;
      }
      tr.appendChild(pCell);
      body.appendChild(tr);
    });

    // Totals footer (page totals)
    if (countP > 0) {
      var f = document.createElement('tr');
      f.appendChild(td('Page total'));
      f.appendChild(td('')); f.appendChild(td('')); f.appendChild(td(''));
      f.appendChild(td(fmtMoney(tc), 'r'));
      f.appendChild(td(fmtMoney(ts), 'r'));
      var totP = td((tp < 0 ? '-' : '') + fmtMoney(Math.abs(tp)), 'r');
      totP.style.color = tp >= 0 ? 'var(--good)' : 'var(--accent)';
      f.appendChild(totP);
      foot.appendChild(f);
    }

    // ---- Pager ----
    var pager = $('#h-profit-pager');
    pager.textContent = '';
    if (total === 0) return;

    // Info label
    var infoEl = document.getElementById('h-profit-info');
    if (infoEl) {
      var rangeStart = start + 1;
      var rangeEnd = Math.min(start + pageSize, total);
      infoEl.textContent = 'Showing ' + rangeStart + '–' + rangeEnd + ' of ' + total;
    }

    if (totalPages <= 1) return;

    function mkBtn(label, targetPage, isCurrent, disabled) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small';
      btn.textContent = label;
      if (isCurrent) btn.setAttribute('aria-current', 'page');
      if (disabled) btn.disabled = true;
      if (!disabled && !isCurrent) {
        btn.addEventListener('click', function () {
          S.profitPage = targetPage;
          renderProfitTable();
        });
      }
      return btn;
    }

    // Prev button
    pager.appendChild(mkBtn('‹ Prev', page - 1, false, page === 1));

    // Page number buttons — show up to 7, with ellipsis
    var pages = [];
    if (totalPages <= 7) {
      for (var i = 1; i <= totalPages; i++) pages.push(i);
    } else {
      pages = [1];
      if (page > 3) pages.push('…');
      for (var j = Math.max(2, page - 1); j <= Math.min(totalPages - 1, page + 1); j++) pages.push(j);
      if (page < totalPages - 2) pages.push('…');
      pages.push(totalPages);
    }

    pages.forEach(function (p) {
      if (p === '…') {
        var sep = document.createElement('span');
        sep.textContent = '…';
        sep.style.cssText = 'padding:0 4px;color:var(--muted);align-self:center';
        pager.appendChild(sep);
      } else {
        pager.appendChild(mkBtn(String(p), p, p === page, false));
      }
    });

    // Next button
    pager.appendChild(mkBtn('Next ›', page + 1, false, page === totalPages));

    // Rows-per-page selector
    var sep2 = document.createElement('span');
    sep2.style.cssText = 'margin-left:auto;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--muted)';
    sep2.textContent = 'Rows:';
    var sel = document.createElement('select');
    sel.style.cssText = 'font-size:13px;padding:3px 6px;border:1px solid var(--line);border-radius:6px;background:var(--surface)';
    [10, 20, 50, 100].forEach(function (n) {
      var opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n;
      if (n === S.profitPageSize) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', function () {
      S.profitPageSize = parseInt(this.value, 10);
      S.profitPage = 1;
      renderProfitTable();
    });
    sep2.appendChild(sel);
    pager.appendChild(sep2);
    syncCustomSelect(sel, { compact: true, alignRight: true });
  }

  function getEligibleHarvestBoxes() {
    var out = [];
    Object.keys(S.boxes).forEach(function (k) {
      var b = S.boxes[k];
      if (b && b.status === 'harvest') out.push(b);
    });
    return out.sort(function (a, b) { return a.box_no - b.box_no; });
  }

  function getEmptyBoxNumbers(alsoAllow) {
    var total = (S.settings && S.settings.box_count) ? Number(S.settings.box_count) : 40;
    var out = [];
    for (var n = 1; n <= total; n++) {
      if (!S.boxes[n] || n === alsoAllow) out.push(n);
    }
    return out;
  }

  function getActiveHarvestEntries() {
    var isEdit = !!S.hEditId;
    var out = [];
    if (isEdit) {
      var h = S.harvests.find(function (x) { return x.id === S.hEditId; });
      ((h && h.items) || []).forEach(function (it) {
        var key = String(it.id || it.box_no);
        var st = S.hItemState[key] || {};
        out.push({
          key: key,
          item_id: it.id,
          box_no: it.box_no,
          size: st.size || it.size || h.size || 'Ungraded',
          weight_g: it.final_weight_g || it.initial_weight_g || 0,
          outcome: st.outcome || (it.rejected ? 'rejected' : 'accepted'),
          return_box_no: st.return_box_no || it.box_no
        });
      });
    } else {
      getEligibleHarvestBoxes().forEach(function (b) {
        if (!S.hSel[b.box_no]) return;
        var key = String(b.box_no);
        var st = S.hItemState[key] || {};
        out.push({
          key: key,
          box_no: b.box_no,
          size: st.size || b.size || 'Ungraded',
          weight_g: deriveBox(b).cur || 0,
          outcome: st.outcome || 'accepted',
          return_box_no: b.box_no
        });
      });
    }
    return out;
  }

  function syncHarvestRejFromItems() {
    if (S.hRejTouched) return;
    var entries = getActiveHarvestEntries();
    var rej = entries.filter(function (e) { return e.outcome === 'rejected'; });
    $('#h-rej-count').value = rej.length ? String(rej.length) : '';
    var sumRejG = 0;
    rej.forEach(function (e) { sumRejG += (e.weight_g || 0); });
    $('#h-rej-g').value = sumRejG > 0 ? toKg(sumRejG) : '';
  }

  function renderSizePricingRows() {
    var host = $('#h-size-prices');
    if (!host) return;
    host.textContent = '';

    var entries = getActiveHarvestEntries();
    var accepted = entries.filter(function (e) { return e.outcome === 'accepted'; });
    if (!accepted.length) {
      var em = document.createElement('div');
      em.className = 'muted';
      em.style.fontSize = '13px';
      em.textContent = entries.length ? 'No accepted crabs in this lot.' : 'Select boxes above to enter payment by size and weight.';
      host.appendChild(em);
      return;
    }

    var groups = {};
    var sumBoxAccW = 0;
    accepted.forEach(function (e) {
      var sz = e.size || 'Ungraded';
      if (!groups[sz]) groups[sz] = { size: sz, count: 0, boxWeightG: 0 };
      groups[sz].count += 1;
      groups[sz].boxWeightG += (e.weight_g || 0);
      sumBoxAccW += (e.weight_g || 0);
    });

    var g = kgToG($('#h-g').value) || 0;
    var rejG = kgToG($('#h-rej-g').value) || 0;
    var netTargetG = Math.max(0, g - rejG);
    var rejSize = $('#h-rej-size') ? $('#h-rej-size').value : '';
    var manualRejC = S.hRejTouched ? (parseInt($('#h-rej-count').value, 10) || 0) : 0;
    var manualRejG = S.hRejTouched ? rejG : 0;

    var keys = Object.keys(groups);
    var fixedWeightUsed = 0;
    var propTotalBoxW = 0;
    keys.forEach(function (sz) {
      var isRejSz = !!(rejSize && rejSize === sz && (manualRejC > 0 || manualRejG > 0));
      if (isRejSz && !S.hSizePricing[sz]) {
        fixedWeightUsed += Math.max(0, groups[sz].boxWeightG - manualRejG);
      } else if (S.hSizePricing[sz] && S.hSizePricing[sz].wtTouched) {
        fixedWeightUsed += (S.hSizePricing[sz].weight_g || 0);
      } else if (!isRejSz) {
        propTotalBoxW += groups[sz].boxWeightG;
      }
    });
    var remTargetG = Math.max(0, netTargetG - fixedWeightUsed);

    keys.forEach(function (sz) {
      var grp = groups[sz];
      var isRejTarget = !!(rejSize && rejSize === sz && (manualRejC > 0 || manualRejG > 0));
      var dedC = isRejTarget ? Math.min(grp.count, manualRejC) : 0;
      var effCount = Math.max(0, grp.count - dedC);

      if (!S.hSizePricing[sz]) {
        S.hSizePricing[sz] = { weight_g: grp.boxWeightG, total_price: null, wtTouched: false };
      }
      var sp = S.hSizePricing[sz];
      if (!sp.wtTouched) {
        if (isRejTarget) {
          sp.weight_g = Math.max(0, grp.boxWeightG - manualRejG);
        } else if (keys.length === 1 && netTargetG > 0) {
          sp.weight_g = netTargetG;
        } else if (remTargetG > 0 && propTotalBoxW > 0) {
          sp.weight_g = Math.round((remTargetG * grp.boxWeightG) / propTotalBoxW);
        } else {
          sp.weight_g = grp.boxWeightG;
        }
      }

      var card = document.createElement('div');
      var szSlug = (sz === 'Ungraded') ? 'ungraded' : shortSizeCode(sz).toLowerCase().replace(/[^a-z0-9]/g, '');
      card.className = 'h-sp-card h-sp-' + szSlug;

      var head = document.createElement('div');
      head.className = 'h-sp-head';

      var cntText = dedC > 0
        ? (effCount + ' accepted (' + dedC + ' rej)')
        : (grp.count + (grp.count === 1 ? ' crab' : ' crabs'));
      var title = document.createElement('div');
      title.className = 'h-sp-title';
      if (sz === 'Ungraded') {
        title.innerHTML = '<span>Accepted crabs</span> <span class="h-sp-cnt">· ' + dashEsc(cntText) + '</span>';
      } else {
        title.innerHTML = '<span class="h-sp-badge">' + dashEsc(shortSizeCode(sz)) + '</span>' +
          '<span>' + dashEsc(sz.split('/')[0].trim()) + '</span>' +
          '<span class="h-sp-cnt">· ' + dashEsc(cntText) + '</span>';
      }

      var rateLbl = document.createElement('span');
      rateLbl.className = 'h-sp-rate';
      function updateRowRate() {
        var wKg = (sp.weight_g || 0) / 1000;
        if (sp.total_price !== null && sp.total_price !== undefined && wKg > 0) {
          rateLbl.textContent = fmtMoney(sp.total_price / wKg) + '/kg';
        } else if (effCount <= 0) {
          rateLbl.textContent = 'All rejected (₹0 ok)';
        } else {
          rateLbl.textContent = '₹ required *';
        }
      }
      updateRowRate();

      head.appendChild(title);
      head.appendChild(rateLbl);

      var inputsWrap = document.createElement('div');
      inputsWrap.className = 'h-sp-inputs';

      var wtBox = document.createElement('div');
      var wtLbl = document.createElement('label');
      wtLbl.textContent = 'Weight (kg)';
      var wtInp = document.createElement('input');
      wtInp.type = 'number';
      wtInp.inputMode = 'decimal';
      wtInp.min = '0';
      wtInp.step = '0.001';
      wtInp.placeholder = '0.000';
      wtInp.title = 'Weight (kg) for ' + sz;
      wtInp.value = sp.weight_g > 0 ? toKg(sp.weight_g) : '';
      wtBox.appendChild(wtLbl);
      wtBox.appendChild(wtInp);

      var prBox = document.createElement('div');
      var prLbl = document.createElement('label');
      prLbl.textContent = effCount <= 0 ? 'Total price (₹, optional)' : 'Total price (₹) *';
      var prInp = document.createElement('input');
      prInp.type = 'number';
      prInp.inputMode = 'decimal';
      prInp.min = '0';
      prInp.step = '1';
      prInp.required = effCount > 0;
      prInp.setAttribute('data-size-price', sz);
      prInp.placeholder = effCount <= 0 ? 'Optional (0 accepted)' : 'Enter ₹ (required)';
      prInp.title = 'Total price (₹) for ' + sz;
      prInp.value = (sp.total_price !== null && sp.total_price !== undefined) ? String(sp.total_price) : '';
      prBox.appendChild(prLbl);
      prBox.appendChild(prInp);

      wtInp.addEventListener('input', function () {
        sp.wtTouched = true;
        sp.weight_g = kgToG(wtInp.value) || 0;
        var sumSpG = 0;
        keys.forEach(function (k) { sumSpG += (S.hSizePricing[k] ? S.hSizePricing[k].weight_g || 0 : 0); });
        var curRejG = kgToG($('#h-rej-g').value) || 0;
        if (sumSpG + curRejG > 0) {
          $('#h-g').value = toKg(sumSpG + curRejG);
        }
        updateRowRate();
        calcHarvestLive();
      });

      prInp.addEventListener('input', function () {
        var v = num(prInp.value);
        sp.total_price = (v !== null && !isNaN(v)) ? v : null;
        updateRowRate();
        calcHarvestLive();
      });

      inputsWrap.appendChild(wtBox);
      inputsWrap.appendChild(prBox);

      card.appendChild(head);
      card.appendChild(inputsWrap);
      host.appendChild(card);
    });
  }

  function buildCrabOutcomePicker(entry, isEdit, emptyBoxes) {
    var row = document.createElement('div');
    var selected = isEdit || !!S.hSel[entry.box_no];
    var cls = 'h-crab-row';
    if (selected) cls += ' is-selected';
    if (selected && entry.outcome === 'rejected') cls += ' is-rejected';
    if (selected && entry.outcome === 'returned') cls += ' is-returned';
    row.className = cls;

    var top = document.createElement('div');
    top.className = 'h-crab-top';

    if (isEdit) {
      var bTag = document.createElement('span');
      bTag.className = 'h-crab-pick';
      bTag.textContent = 'Box ' + fmtBoxNo(entry.box_no);
      top.appendChild(bTag);
    } else {
      var lbl = document.createElement('label');
      lbl.className = 'h-crab-pick';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'tick';
      cb.checked = !!S.hSel[entry.box_no];
      cb.addEventListener('change', function () {
        if (cb.checked) {
          S.hSel[entry.box_no] = true;
          if (!S.hItemState[entry.key]) {
            S.hItemState[entry.key] = {
              box_no: entry.box_no,
              size: entry.size === 'Ungraded' ? '' : entry.size,
              outcome: 'accepted',
              return_box_no: entry.box_no
            };
          }
        } else {
          delete S.hSel[entry.box_no];
        }
        renderHarvestBoxPicker();
        syncHarvestWeightLive();
      });
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode('Box ' + fmtBoxNo(entry.box_no)));
      top.appendChild(lbl);
    }

    var wtSpan = document.createElement('span');
    wtSpan.className = 'h-crab-wt';
    wtSpan.textContent = fmtKg(entry.weight_g) + ' kg';
    top.appendChild(wtSpan);
    row.appendChild(top);

    var szWrap = document.createElement('div');
    szWrap.className = 'h-crab-size-wrap';

    var szSel = document.createElement('select');
    szSel.hidden = true;
    szSel.setAttribute('aria-label', 'Size for Box ' + fmtBoxNo(entry.box_no));
    var optNone = document.createElement('option');
    optNone.value = '';
    optNone.textContent = 'Select size';
    szSel.appendChild(optNone);
    HARVEST_SIZES.forEach(function (sz) {
      var o = document.createElement('option');
      o.value = sz;
      o.textContent = sz;
      if (entry.size === sz) o.selected = true;
      szSel.appendChild(o);
    });
    szSel.value = (entry.size && entry.size !== 'Ungraded') ? entry.size : '';
    szSel.addEventListener('change', function () {
      if (!isEdit && !S.hSel[entry.box_no]) S.hSel[entry.box_no] = true;
      if (!S.hItemState[entry.key]) {
        S.hItemState[entry.key] = { box_no: entry.box_no, item_id: entry.item_id, outcome: entry.outcome, return_box_no: entry.return_box_no };
      }
      S.hItemState[entry.key].size = szSel.value;
      renderHarvestBoxPicker();
      syncHarvestWeightLive();
    });
    szWrap.appendChild(szSel);
    renderSizeDropdown(szSel);
    row.appendChild(szWrap);

    if (selected) {
      var right = document.createElement('div');
      right.className = 'h-crab-right';

      var seg = document.createElement('div');
      seg.className = 'h-out-seg';
      [['accepted', 'Accept'], ['rejected', 'Reject'], ['returned', 'Back to Box']].forEach(function (pair) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'h-out-btn' + (entry.outcome === pair[0] ? ' active' : '');
        b.setAttribute('data-out', pair[0]);
        b.textContent = pair[1];
        b.addEventListener('click', function () {
          if (!S.hItemState[entry.key]) {
            S.hItemState[entry.key] = { box_no: entry.box_no, item_id: entry.item_id, size: entry.size, return_box_no: entry.return_box_no };
          }
          S.hItemState[entry.key].outcome = pair[0];
          S.hRejTouched = false;
          renderHarvestBoxPicker();
          syncHarvestWeightLive();
        });
        seg.appendChild(b);
      });
      right.appendChild(seg);

      if (isEdit && entry.outcome === 'returned') {
        var retSel = document.createElement('select');
        retSel.className = 'h-crab-ret-sel';
        retSel.title = 'Choose empty box number';
        if (!emptyBoxes.length) {
          var noOpt = document.createElement('option');
          noOpt.value = '';
          noOpt.textContent = 'No empty boxes';
          retSel.appendChild(noOpt);
        } else {
          var chosen = emptyBoxes.indexOf(entry.return_box_no) >= 0 ? entry.return_box_no : emptyBoxes[0];
          if (S.hItemState[entry.key]) S.hItemState[entry.key].return_box_no = chosen;
          emptyBoxes.forEach(function (bno) {
            var ro = document.createElement('option');
            ro.value = String(bno);
            ro.textContent = '→ Box ' + fmtBoxNo(bno) + (bno === entry.box_no ? ' (same)' : '');
            if (bno === chosen) ro.selected = true;
            retSel.appendChild(ro);
          });
        }
        retSel.addEventListener('change', function () {
          if (!S.hItemState[entry.key]) S.hItemState[entry.key] = { box_no: entry.box_no, item_id: entry.item_id, size: entry.size, outcome: 'returned' };
          S.hItemState[entry.key].return_box_no = parseInt(retSel.value, 10) || entry.box_no;
        });
        right.appendChild(retSel);
      }
      row.appendChild(right);
    }

    return row;
  }

  function collectHarvestDisplayList(isEdit, emptyBoxes) {
    var list = [];
    if (isEdit) {
      var h = S.harvests.find(function (x) { return x.id === S.hEditId; });
      ((h && h.items) || []).forEach(function (it) {
        var key = String(it.id || it.box_no);
        if (!S.hItemState[key]) {
          S.hItemState[key] = {
            box_no: it.box_no,
            item_id: it.id,
            size: it.size || h.size || '',
            outcome: it.rejected ? 'rejected' : 'accepted',
            return_box_no: emptyBoxes.indexOf(it.box_no) >= 0 ? it.box_no : (emptyBoxes[0] || it.box_no)
          };
        }
        var st = S.hItemState[key];
        list.push({
          key: key,
          item_id: it.id,
          box_no: it.box_no,
          selected: true,
          size: st.size,
          weight_g: it.final_weight_g || it.initial_weight_g || 0,
          outcome: st.outcome,
          return_box_no: st.return_box_no
        });
      });
    } else {
      getEligibleHarvestBoxes().forEach(function (b) {
        var key = String(b.box_no);
        var st = S.hItemState[key] || {
          box_no: b.box_no,
          size: b.size || '',
          outcome: 'accepted',
          return_box_no: b.box_no
        };
        list.push({
          key: key,
          box_no: b.box_no,
          selected: !!S.hSel[b.box_no],
          size: st.size,
          weight_g: deriveBox(b).cur || 0,
          outcome: st.outcome,
          return_box_no: st.return_box_no
        });
      });
    }
    return list;
  }

  function matchesWeightQuery(weightG, query) {
    var q = String(query || '').trim().toLowerCase().replace(/kg$/i, '').trim();
    if (!q) return true;
    var g = Number(weightG) || 0;
    var kg = g / 1000;

    var rangeM = q.match(/^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)$/);
    if (rangeM) {
      var minKg = parseFloat(rangeM[1]);
      var maxKg = parseFloat(rangeM[2]);
      if (minKg > maxKg) { var tmp = minKg; minKg = maxKg; maxKg = tmp; }
      return kg >= minKg - 0.0005 && kg <= maxKg + 0.0005;
    }

    var cmpM = q.match(/^(>=|<=|>|<)\s*(\d+(?:\.\d+)?)\s*(g)?$/);
    if (cmpM) {
      var op = cmpM[1];
      var valKg = cmpM[3] ? (parseFloat(cmpM[2]) / 1000) : parseFloat(cmpM[2]);
      if (op === '>=') return kg >= valKg - 0.0005;
      if (op === '<=') return kg <= valKg + 0.0005;
      if (op === '>') return kg > valKg + 0.0001;
      if (op === '<') return kg < valKg - 0.0001;
    }

    var gramM = q.match(/^(\d+(?:\.\d+)?)\s*g$/);
    if (gramM) {
      var targetG = parseFloat(gramM[1]);
      return Math.abs(g - targetG) < 0.5 || String(Math.round(g)).indexOf(gramM[1]) === 0;
    }

    var wtStr = fmtKg(g);
    if (wtStr.indexOf(q) === 0) return true;
    var qNum = parseFloat(q);
    if (!isNaN(qNum) && /^\d+(?:\.\d+)?$/.test(q)) {
      if (Math.abs(kg - qNum) < 0.0005) return true;
      if (kg.toFixed(3).indexOf(q) === 0) return true;
    }
    return false;
  }

  function filterHarvestDisplayList(list) {
    var q = String(S.hBoxQuery || '').trim();
    var flt = S.hBoxFilter || 'all';
    return list.filter(function (en) {
      if (q && !matchesWeightQuery(en.weight_g, q)) return false;
      if (flt === 'accepted') return en.selected && en.outcome === 'accepted';
      if (flt === 'rejected') return en.selected && en.outcome === 'rejected';
      if (flt === 'returned') return en.selected && en.outcome === 'returned';
      if (flt === 'unsized') return !en.size || en.size === 'Ungraded';
      return true;
    });
  }

  function renderHarvestBoxPicker() {
    var host = $('#h-boxes'); host.textContent = '';
    var focusHost = $('#h-focus-bar');
    if (focusHost) { focusHost.textContent = ''; focusHost.hidden = true; }
    var isEdit = !!S.hEditId;

    $('#h-boxes-lbl').textContent = isEdit ? 'Crabs in this harvest (adjust size, reject, or return to box)' : 'Boxes in Harvest status (group together · set size & outcome)';
    $('#h-pick-actions').hidden = isEdit;

    var emptyBoxes = isEdit ? getEmptyBoxNumbers(null) : [];
    var allEntries = collectHarvestDisplayList(isEdit, emptyBoxes);

    var toolsEl = $('#h-box-tools');
    var filtersEl = $('#h-box-filters');
    if (!allEntries.length) {
      if (toolsEl) toolsEl.hidden = true;
      if (filtersEl) filtersEl.hidden = true;
      var em = document.createElement('div');
      em.className = 'log-empty';
      em.textContent = isEdit
        ? 'No boxes linked to this harvest'
        : 'No boxes are currently in Harvest status. Set boxes to Harvest on the Boxes tab first.';
      host.appendChild(em);
      renderSizePricingRows();
      return;
    }

    var showTools = allEntries.length > 1;
    if (toolsEl) toolsEl.hidden = !showTools;
    if (filtersEl) filtersEl.hidden = !showTools;

    var counts = { all: allEntries.length, accepted: 0, rejected: 0, returned: 0, unsized: 0 };
    allEntries.forEach(function (e) {
      if (e.selected && e.outcome === 'accepted') counts.accepted++;
      else if (e.selected && e.outcome === 'rejected') counts.rejected++;
      else if (e.selected && e.outcome === 'returned') counts.returned++;
      if (!e.size || e.size === 'Ungraded') counts.unsized++;
    });
    if (filtersEl) {
      var lblMap = { all: 'All', accepted: 'Accept', rejected: 'Reject', returned: 'Back to Box', unsized: 'Unsized' };
      filtersEl.querySelectorAll('button[data-hf]').forEach(function (btn) {
        var k = btn.getAttribute('data-hf');
        btn.setAttribute('aria-pressed', S.hBoxFilter === k ? 'true' : 'false');
        btn.textContent = lblMap[k] + ' (' + (counts[k] || 0) + ')';
      });
    }

    var filtered = filterHarvestDisplayList(allEntries);
    var useCompact = (S.hViewMode === 'compact') || (S.hViewMode === 'auto' && allEntries.length > 8);
    var viewBtn = $('#h-view-toggle');
    if (viewBtn) {
      var icoEl = viewBtn.querySelector('.h-tool-ico');
      var lblEl = viewBtn.querySelector('.h-tool-lbl');
      if (useCompact) {
        if (lblEl) lblEl.textContent = 'Cards view';
        else viewBtn.textContent = 'Cards view';
        if (icoEl) icoEl.innerHTML = '<path fill="currentColor" d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v2.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm0 6.5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9.5z"/>';
      } else {
        if (lblEl) lblEl.textContent = 'Compact grid';
        else viewBtn.textContent = 'Compact grid';
        if (icoEl) icoEl.innerHTML = '<path fill="currentColor" d="M2 2h5v5H2V2zm7 0h5v5H9V2zM2 9h5v5H2V9zm7 0h5v5H9V9z"/>';
      }
      viewBtn.classList.toggle('is-active', S.hViewMode !== 'auto');
      viewBtn.setAttribute('aria-pressed', S.hViewMode !== 'auto' ? 'true' : 'false');
    }

    if (!filtered.length) {
      var emNone = document.createElement('div');
      emNone.className = 'log-empty';
      emNone.textContent = 'No boxes match this search or filter.';
      host.appendChild(emNone);
      syncHarvestRejFromItems();
      renderSizePricingRows();
      return;
    }

    if (useCompact) {
      if (S.hBoxQuery && filtered.length === 1) S.hFocusedKey = filtered[0].key;
      var focusedEntry = S.hFocusedKey ? filtered.find(function (e) { return e.key === S.hFocusedKey; }) : null;
      if (!focusedEntry && S.hFocusedKey) {
        focusedEntry = allEntries.find(function (e) { return e.key === S.hFocusedKey; }) || null;
      }
      if (focusHost && focusedEntry) {
        focusHost.hidden = false;
        focusHost.appendChild(buildCrabOutcomePicker(focusedEntry, isEdit, emptyBoxes));
      }

      var grid = document.createElement('div');
      grid.className = 'h-tile-grid';
      filtered.forEach(function (en) {
        var t = document.createElement('button');
        t.type = 'button';
        var cls = 'h-tile';
        if (en.selected) cls += ' is-selected';
        if (en.selected && en.outcome === 'rejected') cls += ' is-rejected';
        if (en.selected && en.outcome === 'returned') cls += ' is-returned';
        if (focusedEntry && focusedEntry.key === en.key) cls += ' is-focused';
        t.className = cls;

        var szTag = (en.size && en.size !== 'Ungraded') ? shortSizeCode(en.size) : '–';
        var outTag = en.selected ? (en.outcome === 'rejected' ? ' · Rej' : (en.outcome === 'returned' ? ' · Ret' : '')) : ' · Off';
        t.innerHTML = '<div class="h-tile-top"><strong>Box ' + dashEsc(fmtBoxNo(en.box_no)) + '</strong><span class="h-tile-chk" aria-hidden="true">' + (en.selected ? '✓' : '') + '</span></div>' +
          '<span>' + fmtKg(en.weight_g) + 'kg · ' + dashEsc(szTag) + outTag + '</span>';
        t.addEventListener('click', function () {
          S.hFocusedKey = (S.hFocusedKey === en.key) ? null : en.key;
          renderHarvestBoxPicker();
        });
        grid.appendChild(t);
      });
      host.appendChild(grid);
    } else {
      filtered.forEach(function (en) {
        host.appendChild(buildCrabOutcomePicker(en, isEdit, emptyBoxes));
      });
    }

    syncHarvestRejFromItems();
    renderSizePricingRows();
  }

  function syncHarvestWeightLive() {
    var entries = getActiveHarvestEntries();
    var harvested = entries.filter(function (e) { return e.outcome !== 'returned'; });
    if (!S.hEditId && !S.hWTouched) {
      var sum = 0;
      harvested.forEach(function (e) { sum += (e.weight_g || 0); });
      $('#h-g').value = sum > 0 ? toKg(sum) : '';
    }
    syncHarvestRejFromItems();
    renderSizePricingRows();
    calcHarvestLive();
  }

  function calcHarvestLive() {
    var entries = getActiveHarvestEntries();
    var returned = entries.filter(function (e) { return e.outcome === 'returned'; });
    var harvested = entries.filter(function (e) { return e.outcome !== 'returned'; });
    var accepted = harvested.filter(function (e) { return e.outcome === 'accepted'; });

    var g = kgToG($('#h-g').value) || 0;
    var rejC = parseInt($('#h-rej-count').value, 10) || 0;
    var rejG = kgToG($('#h-rej-g').value) || 0;
    var rejPrice = num($('#h-rej-price') && $('#h-rej-price').value);

    var parts = [];
    if (!S.hEditId && entries.length > 0) {
      var infoParts = [];
      if (harvested.length > 0) infoParts.push(harvested.length + (harvested.length === 1 ? ' box harvested (emptied on save)' : ' boxes harvested (emptied on save)'));
      if (returned.length > 0) infoParts.push(returned.length + ' returned to Growing');
      $('#h-info').textContent = infoParts.join(' · ');
    } else if (S.hEditId && returned.length > 0) {
      $('#h-info').textContent = returned.length + (returned.length === 1 ? ' crab will return to Growing box on save.' : ' crabs will return to Growing boxes on save.');
    } else {
      $('#h-info').textContent = '';
    }

    var netG = g ? Math.max(0, g - rejG) : 0;
    var acceptedC = Math.max(0, harvested.length - rejC);
    if (acceptedC > 0 && netG > 0) {
      parts.push(acceptedC + ' sold · Net ' + fmtKg(netG) + ' kg · ' + fmtKg(netG / acceptedC) + ' kg/crab');
    } else if (g > 0 && rejG > 0) {
      parts.push('Net ' + fmtKg(netG) + ' kg');
    }

    var accPriceSum = 0;
    var hasAccPrice = false;
    var accSizes = {};
    accepted.forEach(function (e) { accSizes[e.size || 'Ungraded'] = true; });
    Object.keys(accSizes).forEach(function (sz) {
      var sp = S.hSizePricing[sz];
      if (sp && sp.total_price !== null && sp.total_price !== undefined) {
        hasAccPrice = true;
        accPriceSum += Number(sp.total_price) || 0;
      }
    });

    var totalRev = (hasAccPrice ? accPriceSum : 0) + (rejPrice || 0);
    if (hasAccPrice || (rejPrice !== null && rejPrice > 0)) {
      var effStr = (hasAccPrice && netG > 0) ? (' (Eff. ' + fmtMoney(accPriceSum / (netG / 1000)) + '/kg)') : '';
      parts.push('Total Revenue ' + fmtMoney(totalRev) + effStr);
    } else if (harvested.length > 0) {
      parts.push('Payment: Pending ₹');
    }
    $('#h-calc').textContent = parts.join(' · ');
  }

  function renderHarvestFiles() {
    var host = $('#h-files'); host.textContent = '';
    var files = S.hFiles || [];
    if (!files.length) {
      var em = document.createElement('div'); em.className = 'muted'; em.style.fontSize = '14px';
      em.textContent = 'No documents attached.';
      host.appendChild(em); return;
    }

    files.forEach(function (f, idx) {
      var r = document.createElement('div'); r.className = 'frow';
      var a = document.createElement('a'); a.href = f.file_url || '#'; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = f.file_name;
      var sz = document.createElement('span'); sz.className = 'sz';
      sz.textContent = f.size_bytes ? (f.size_bytes < 1048576 ? Math.round(f.size_bytes / 1024) + ' KB' : (f.size_bytes / 1048576).toFixed(1) + ' MB') : '';
      r.appendChild(a); r.appendChild(sz);

      var xBtn = document.createElement('button'); xBtn.type = 'button'; xBtn.className = 'x'; xBtn.textContent = '×';
      xBtn.setAttribute('aria-label', 'Remove document');
      xBtn.addEventListener('click', async function () {
        if (f.id && S.hEditId) {
          try {
            await window.CrabApi.removeHarvestFile(S.hEditId, f.id);
            toast('Document removed');
          } catch (e) {}
        }
        S.hFiles.splice(idx, 1);
        renderHarvestFiles();
      });
      r.appendChild(xBtn);
      host.appendChild(r);
    });
  }

  function openHarvestModal(id) {
    S.hEditId = id || null;
    S.hDelArmed = false;
    S.hSel = {};
    S.hItemState = {};
    S.hSizePricing = {};
    S.hRejTouched = false;
    S.hWTouched = !!id;
    S.hBoxQuery = '';
    S.hBoxFilter = 'all';
    S.hViewMode = 'auto';
    S.hFocusedKey = null;
    if ($('#h-box-search')) $('#h-box-search').value = '';
    if ($('#h-bulk-bar')) $('#h-bulk-bar').hidden = true;
    if ($('#h-bulk-toggle')) {
      $('#h-bulk-toggle').setAttribute('aria-expanded', 'false');
      $('#h-bulk-toggle').classList.remove('is-active');
    }
    if ($('#h-bulk-count')) $('#h-bulk-count').value = '';

    var h = id ? S.harvests.find(function (x) { return x.id === id; }) : null;

    $('#h-title').textContent = h ? 'Edit harvest' : 'Log harvest';
    $('#h-date').value = h ? h.harvest_date : today();
    $('#h-g').value = h ? toKg(h.total_weight_g) : '';
    $('#h-rej-count').value = h && h.rejected_count ? h.rejected_count : '';
    $('#h-rej-g').value = h && h.rejected_weight_g ? toKg(h.rejected_weight_g) : '';
    if ($('#h-rej-price')) $('#h-rej-price').value = (h && h.rejected_total_price !== null && h.rejected_total_price !== undefined) ? h.rejected_total_price : '';
    if ($('#h-rej-size')) $('#h-rej-size').value = (h && h.rejected_size) ? h.rejected_size : '';
    $('#h-rej-reason').value = h && h.rejection_reason ? h.rejection_reason : '';
    $('#h-buyer').value = h ? h.buyer || '' : '';
    $('#h-notes').value = h ? h.notes || '' : '';
    $('#h-del').hidden = !h;
    $('#h-del').textContent = 'Delete';

    if (h) {
      S.hRejTouched = !!(h.rejected_count || h.rejected_weight_g);
      var emptyBoxes = getEmptyBoxNumbers(null);
      (h.items || []).forEach(function (it) {
        var key = String(it.id || it.box_no);
        S.hItemState[key] = {
          box_no: it.box_no,
          item_id: it.id,
          size: it.size || h.size || '',
          outcome: it.rejected ? 'rejected' : 'accepted',
          return_box_no: emptyBoxes.indexOf(it.box_no) >= 0 ? it.box_no : (emptyBoxes[0] || it.box_no)
        };
      });
      if (h.size_pricing && typeof h.size_pricing === 'object') {
        Object.keys(h.size_pricing).forEach(function (sz) {
          var row = h.size_pricing[sz];
          if (row) {
            S.hSizePricing[sz] = {
              weight_g: Number(row.weight_g) || 0,
              total_price: (row.total_price !== null && row.total_price !== undefined) ? Number(row.total_price) : null,
              wtTouched: true
            };
          }
        });
      } else if (harvestLotHasPrice(h)) {
        var netG = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
        var legacyAccRev = (h.accepted_total_price !== null && h.accepted_total_price !== undefined)
          ? Number(h.accepted_total_price)
          : ((h.total_price !== null && h.total_price !== undefined)
            ? Number(h.total_price)
            : Math.round((netG / 1000) * (h.price_per_kg || 0)));
        var accItems = (h.items || []).filter(function (it) { return !it.rejected && it.outcome !== 'rejected'; });
        var firstSz = accItems.length ? (accItems[0].size || h.size || 'Ungraded') : (h.size || 'Ungraded');
        var distinctSz = {};
        accItems.forEach(function (it) { distinctSz[it.size || h.size || 'Ungraded'] = true; });
        var szKeys = Object.keys(distinctSz);
        if (szKeys.length <= 1) {
          S.hSizePricing[firstSz] = { weight_g: netG, total_price: legacyAccRev, wtTouched: true };
        } else {
          var totAccW = 0;
          var bySzW = {};
          accItems.forEach(function (it) {
            var k = it.size || h.size || 'Ungraded';
            var w = it.final_weight_g || 0;
            bySzW[k] = (bySzW[k] || 0) + w;
            totAccW += w;
          });
          szKeys.forEach(function (k) {
            var shareW = totAccW > 0 ? Math.round((netG * bySzW[k]) / totAccW) : 0;
            var shareP = totAccW > 0 ? Math.round((legacyAccRev * bySzW[k]) / totAccW) : 0;
            S.hSizePricing[k] = { weight_g: shareW, total_price: shareP, wtTouched: true };
          });
        }
      }
    }

    if (!h) {
      getEligibleHarvestBoxes().forEach(function (b) {
        S.hSel[b.box_no] = true;
        S.hItemState[String(b.box_no)] = {
          box_no: b.box_no,
          size: b.size || '',
          outcome: 'accepted',
          return_box_no: b.box_no
        };
      });
    }

    S.hFiles = h && h.files ? JSON.parse(JSON.stringify(h.files)) : [];
    renderHarvestFiles();
    renderHarvestBoxPicker();
    if (!h) syncHarvestWeightLive();
    else calcHarvestLive();

    $('#harvest-modal').hidden = false;
    closeAllPartyDropdowns(null);
  }

  async function saveHarvest() {
    if (S.saving) return;
    var date = $('#h-date').value;
    var g = kgToG($('#h-g').value);
    var rejC = parseInt($('#h-rej-count').value, 10) || 0;
    var rejG = kgToG($('#h-rej-g').value) || 0;
    var rejPrice = num($('#h-rej-price') && $('#h-rej-price').value);
    var rejSize = $('#h-rej-size') ? $('#h-rej-size').value : '';
    var rejReason = $('#h-rej-reason').value.trim();
    var buyer = $('#h-buyer').value.trim();
    var notes = $('#h-notes').value.trim();

    var isEdit = !!S.hEditId;
    var entries = getActiveHarvestEntries();
    if (!entries.length) {
      toast(isEdit ? 'No boxes in this harvest.' : 'Select at least one box in Harvest status.');
      return;
    }

    var harvestedEntries = entries.filter(function (e) { return e.outcome !== 'returned'; });
    var acceptedEntries = harvestedEntries.filter(function (e) { return e.outcome === 'accepted'; });

    if (!date) { toast('Pick the harvest date.'); $('#h-date').focus(); return; }
    if (harvestedEntries.length > 0) {
      if (g === null || g <= 0) { toast('Enter the total weight in kg.'); $('#h-g').focus(); return; }
      if (rejC < 0) { toast('Rejected count cannot be negative.'); $('#h-rej-count').focus(); return; }
      if (rejC > harvestedEntries.length) { toast('Rejected crabs cannot exceed harvested crabs.'); $('#h-rej-count').focus(); return; }
      if (rejG < 0) { toast('Rejected weight cannot be negative.'); $('#h-rej-g').focus(); return; }
      if (rejG > g) { toast('Rejected weight cannot exceed total weight.'); $('#h-rej-g').focus(); return; }
      if (rejPrice !== null && rejPrice < 0) { toast('Rejected price cannot be negative.'); $('#h-rej-price').focus(); return; }
    }

    var sizePricingPayload = {};
    var accSizeSet = {};
    acceptedEntries.forEach(function (e) {
      var sz = e.size || 'Ungraded';
      accSizeSet[sz] = (accSizeSet[sz] || 0) + 1;
    });
    var acceptedCountAfterManual = Math.max(0, harvestedEntries.length - (S.hRejTouched ? rejC : acceptedEntries.length < harvestedEntries.length ? (harvestedEntries.length - acceptedEntries.length) : 0));
    var missingSize = null;
    var spError = null;
    if (acceptedCountAfterManual > 0) {
      Object.keys(accSizeSet).forEach(function (sz) {
        var effSzCount = (S.hRejTouched && rejSize === sz && rejC > 0) ? Math.max(0, accSizeSet[sz] - rejC) : accSizeSet[sz];
        var sp = S.hSizePricing[sz];
        if (!sp || sp.total_price === null || sp.total_price === undefined) {
          if (effSzCount > 0 && !missingSize) missingSize = sz;
          return;
        }
        if (sp.total_price < 0) {
          spError = 'Total price cannot be negative.';
          return;
        }
        sizePricingPayload[sz] = {
          weight_g: Math.max(0, parseInt(sp.weight_g, 10) || 0),
          total_price: sp.total_price
        };
      });
    }
    if (missingSize) {
      toast('Enter Total price (₹) for ' + (missingSize === 'Ungraded' ? 'Accepted crabs' : missingSize));
      var focusInp = document.querySelector('#h-size-prices input[data-size-price]');
      document.querySelectorAll('#h-size-prices input[data-size-price]').forEach(function (el) {
        if (el.getAttribute('data-size-price') === missingSize) focusInp = el;
      });
      if (focusInp) focusInp.focus();
      return;
    }
    if (spError) { toast(spError); return; }

    S.saving = true;
    $('#h-save').disabled = true;

    try {
      if (isEdit) {
        var res = await window.CrabApi.updateHarvest(S.hEditId, {
          harvest_date: date,
          size: undefined,
          total_weight_g: g,
          rejected_count: rejC,
          rejected_weight_g: rejG,
          rejected_size: rejSize,
          rejected_total_price: rejPrice,
          rejection_reason: rejReason,
          size_pricing: sizePricingPayload,
          items: entries.map(function (e) {
            return {
              id: e.item_id,
              box_no: e.box_no,
              size: e.size === 'Ungraded' ? '' : e.size,
              outcome: e.outcome,
              return_box_no: e.return_box_no
            };
          }),
          buyer: buyer,
          notes: notes
        });
        toast(res && res.returned_only ? 'Crabs returned to growing boxes' : 'Harvest updated');
      } else {
        var createRes = await window.CrabApi.createHarvest({
          harvest_date: date,
          size: '',
          total_weight_g: g || 0,
          rejected_count: rejC,
          rejected_weight_g: rejG,
          rejected_size: rejSize,
          rejected_total_price: rejPrice,
          rejection_reason: rejReason,
          size_pricing: sizePricingPayload,
          buyer: buyer,
          notes: notes
        }, entries.map(function (e) {
          return {
            box_no: e.box_no,
            size: e.size === 'Ungraded' ? '' : e.size,
            outcome: e.outcome
          };
        }));
        if (createRes && createRes.returned_only) {
          toast('Selected boxes returned to Growing');
        } else {
          toast('Harvest logged. Harvested boxes are now empty.');
        }
      }
      await loadData();
      $('#harvest-modal').hidden = true;
      renderAll();
    } catch (err) {
      toast('Could not save harvest: ' + err.message);
    } finally {
      S.saving = false;
      $('#h-save').disabled = false;
    }
  }

  async function deleteHarvest() {
    if (!S.hDelArmed) {
      S.hDelArmed = true;
      $('#h-del').textContent = 'Tap again to delete';
      setTimeout(function () {
        if (S.hDelArmed) { S.hDelArmed = false; $('#h-del').textContent = 'Delete'; }
      }, 4000);
      return;
    }

    try {
      await window.CrabApi.deleteHarvest(S.hEditId);
      await loadData();
      $('#harvest-modal').hidden = true;
      renderAll();
      toast('Harvest deleted');
    } catch (err) {
      toast('Could not delete harvest: ' + err.message);
    }
  }

  /* ---------- 4. MONITOR TAB ---------- */
  function tBad(v) { return v !== null && v !== undefined && (v < S.settings.temp_min || v > S.settings.temp_max); }
  function pBad(v) { return v !== null && v !== undefined && (v < S.settings.ph_min || v > S.settings.ph_max); }

  function groupReadingsBySensor() {
    var out = {};
    (S.readings || []).forEach(function (r) {
      var loc = r.source || 'Tank sensor';
      var ms = new Date(r.recorded_at || r.time).getTime();
      if (!isFinite(ms)) return;
      var tVal = (r.temperature_c !== undefined && r.temperature_c !== null) ? r.temperature_c : r.temp;
      (out[loc] = out[loc] || []).push({
        t: ms,
        temp: tVal !== undefined ? tVal : null,
        ph: r.ph !== undefined ? r.ph : null
      });
    });
    Object.keys(out).forEach(function (k) {
      out[k].sort(function (a, b) { return a.t - b.t; });
    });
    return out;
  }

  function checkMonitorAlertState(sensorMap) {
    var bad = false;
    Object.keys(sensorMap).forEach(function (loc) {
      var pts = sensorMap[loc];
      if (pts.length) {
        var last = pts[pts.length - 1];
        if (tBad(last.temp) || pBad(last.ph)) bad = true;
      }
    });
    return bad;
  }

  // Helper to build semi-circular gauge meters
  function buildGaugeSvg(val, min, max, safeMin, safeMax, color) {
    var width = 120, height = 70;
    var cx = 60, cy = 60, r = 46;
    var stroke = 9;
    
    // Clamp fraction between 0 and 1
    var frac = (val - min) / (max - min);
    if (isNaN(frac)) frac = 0.5;
    frac = Math.max(0, Math.min(1, frac));

    // Semi-circle arc: from angle -180 deg (left) to 0 deg (right)
    // Circumference of semi-circle = PI * r
    var arcLen = Math.PI * r;
    var offset = arcLen * (1 - frac);

    // Needle angle from -180deg to 0deg (or in rad)
    var angleDeg = -180 + (frac * 180);
    var rad = (angleDeg * Math.PI) / 180;
    var needleLen = r - 6;
    var nx = cx + needleLen * Math.cos(rad);
    var ny = cy + needleLen * Math.sin(rad);

    var safeColor = color || '#0ea5e9';
    var bgTrack = 'rgba(148, 163, 184, 0.2)';

    return '<svg class="gauge-svg" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="xMidYMid meet">' +
      // Background track
      '<path d="M ' + (cx - r) + ' ' + cy + ' A ' + r + ' ' + r + ' 0 0 1 ' + (cx + r) + ' ' + cy + '" fill="none" stroke="' + bgTrack + '" stroke-width="' + stroke + '" stroke-linecap="round"/>' +
      // Value arc
      '<path d="M ' + (cx - r) + ' ' + cy + ' A ' + r + ' ' + r + ' 0 0 1 ' + (cx + r) + ' ' + cy + '" fill="none" stroke="' + safeColor + '" stroke-width="' + stroke + '" stroke-linecap="round" stroke-dasharray="' + arcLen + '" stroke-dashoffset="' + offset + '" style="transition: stroke-dashoffset 0.6s ease;"/>' +
      // Needle line
      '<line x1="' + cx + '" y1="' + cy + '" x2="' + nx + '" y2="' + ny + '" stroke="#334155" stroke-width="2.5" stroke-linecap="round"/>' +
      // Needle center pivot
      '<circle cx="' + cx + '" cy="' + cy + '" r="5" fill="#334155"/>' +
      '<circle cx="' + cx + '" cy="' + cy + '" r="2" fill="#ffffff"/>' +
    '</svg>';
  }


  /* ---------- Cloud ESP32 IoT Client (Multi-Controller) ---------- */
  var IOT_CFG_KEY = 'crab_iot_cfg_v1';
  var IOT_CACHE_KEY = 'crab_iot_cache_v1';
  var DEFAULT_IOT_SERVER = 'https://iot.bmaker.in';
  var iotStatesById = {};
  var iotPollTimer = null;
  var iotFetching = false;

  function getIotConfig() {
    try {
      var raw = localStorage.getItem(IOT_CFG_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (parsed && parsed.iotId && !Array.isArray(parsed.devices)) {
        // Migrate legacy single-controller config seamlessly
        var migrated = {
          devices: [{ iotId: parsed.iotId, serverBase: parsed.serverBase || DEFAULT_IOT_SERVER, name: parsed.name || parsed.iotId }],
          activeIotId: 'ALL'
        };
        saveIotConfig(migrated);
        return migrated;
      }
      if (parsed && Array.isArray(parsed.devices) && parsed.devices.length) {
        if (!parsed.activeIotId) parsed.activeIotId = 'ALL';
        return parsed;
      }
    } catch (e) {}
    return null;
  }

  function saveIotConfig(cfg) {
    try { localStorage.setItem(IOT_CFG_KEY, JSON.stringify(cfg)); } catch (e) {}
  }

  function loadIotCache() {
    try {
      var raw = localStorage.getItem(IOT_CACHE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      if (parsed && parsed.iotId) {
        var m = {}; m[parsed.iotId] = parsed; return m;
      }
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) { return {}; }
  }

  function saveIotCacheMap() {
    try { localStorage.setItem(IOT_CACHE_KEY, JSON.stringify(iotStatesById)); } catch (e) {}
  }

  function getIotDeviceId() {
    return (window.CrabLicense && window.CrabLicense.getDeviceId) ? window.CrabLicense.getDeviceId() : '';
  }

  function getActiveIotDevices(cfg) {
    if (!cfg || !Array.isArray(cfg.devices) || !cfg.devices.length) return [];
    if (!cfg.activeIotId || cfg.activeIotId === 'ALL') return cfg.devices;
    var found = cfg.devices.filter(function (d) { return d.iotId === cfg.activeIotId; });
    return found.length ? found : cfg.devices;
  }

  function getMergedIotTelemetry(cfg) {
    var activeDevs = getActiveIotDevices(cfg);
    var out = {
      onlineCount: 0,
      totalCount: activeDevs.length,
      latestSeenAt: null,
      vals: { temp: null, ph: null, do: null, salinity: null, nh3: null, flow_lph: null },
      srcs: { temp: '', ph: '', do: '', salinity: '', nh3: '', flow_lph: '' }
    };
    activeDevs.forEach(function (d) {
      var st = iotStatesById[d.iotId];
      if (!st) return;
      if (st.online) out.onlineCount++;
      if (st.lastSeenAt && (!out.latestSeenAt || String(st.lastSeenAt) > String(out.latestSeenAt))) {
        out.latestSeenAt = st.lastSeenAt;
      }
      var t = st.telemetry;
      if (!t) return;
      ['temp', 'ph', 'do', 'salinity', 'nh3', 'flow_lph'].forEach(function (k) {
        if (typeof t[k] === 'number' && !isNaN(t[k])) {
          if (out.vals[k] === null || st.online) {
            out.vals[k] = t[k];
            out.srcs[k] = d.iotId;
          }
        }
      });
    });
    return out;
  }

  function syncIotHistoryToReadings(cfg) {
    var activeDevs = getActiveIotDevices(cfg);
    var localOnly = (S.readings || []).filter(function (r) { return !r._iot; });
    var iotPts = [];
    activeDevs.forEach(function (d) {
      var st = iotStatesById[d.iotId];
      if (!st || !Array.isArray(st.history)) return;
      st.history.forEach(function (pt, idx) {
        iotPts.push({
          id: 'iot-' + d.iotId + '-' + idx,
          source: (d.name || pt.source || d.iotId) + ' (' + d.iotId + ')',
          time: pt.time || new Date(pt.ts || Date.now()).toISOString(),
          temp: pt.temp,
          ph: pt.ph,
          flow_lph: pt.flow_lph,
          _iot: true
        });
      });
    });
    S.readings = localOnly.concat(iotPts);
  }

  function syncIotHeaderBtn() {
    var btn = $('#btn-iot-hdr');
    if (!btn) return;
    btn.hidden = (S.tab !== 'monitor');
    var cfg = getIotConfig();
    var dot = $('#btn-iot-dot');
    var lbl = $('#btn-iot-desk-lbl');
    if (!cfg) {
      btn.removeAttribute('data-paired');
      if (dot) dot.hidden = true;
      if (lbl) lbl.textContent = 'IoT';
      return;
    }
    var m = getMergedIotTelemetry(cfg);
    var anyOnline = m.onlineCount > 0;
    btn.setAttribute('data-paired', 'true');
    if (dot) {
      dot.hidden = false;
      dot.className = 'iot-hdr-dot ' + (anyOnline ? 'on' : 'off');
    }
    if (lbl) {
      if (cfg.activeIotId && cfg.activeIotId !== 'ALL') lbl.textContent = cfg.activeIotId;
      else lbl.textContent = cfg.devices.length > 1 ? ('IoT (' + cfg.devices.length + ')') : cfg.devices[0].iotId;
    }
  }

  function applyIotStatesAndRefresh(cfg) {
    saveIotCacheMap();
    syncIotHistoryToReadings(cfg);
    syncIotHeaderBtn();
    if ($('#iot-pair-modal') && !$('#iot-pair-modal').hidden) renderIotModalDevices();
    if (S.tab === 'monitor') renderMonitor();
    else {
      var hasAlert = checkMonitorAlertState(groupReadingsBySensor());
      if ($('#mon-dot')) $('#mon-dot').hidden = !hasAlert;
    }
  }

  async function fetchIotState(showErrToast) {
    var cfg = getIotConfig();
    if (!cfg || !cfg.devices.length || iotFetching) return null;
    var devId = getIotDeviceId();
    if (!devId) return null;
    iotFetching = true;
    var anyErr = null;
    var cfgDirty = false;
    try {
      await Promise.all(cfg.devices.map(async function (d) {
        var base = String(d.serverBase || DEFAULT_IOT_SERVER).replace(/\/+$/, '');
        try {
          var resp = await fetch(base + '/api/iot/state?deviceId=' + encodeURIComponent(devId) + '&iotId=' + encodeURIComponent(d.iotId) + '&t=' + Date.now());
          var data = await resp.json().catch(function () { return {}; });
          if (!resp.ok) throw new Error(data.error || ('HTTP ' + resp.status));
          iotStatesById[d.iotId] = data;
          if (data.name && d.name !== data.name) { d.name = data.name; cfgDirty = true; }
          if (data.roleLabel !== undefined && d.roleLabel !== data.roleLabel) { d.roleLabel = data.roleLabel; cfgDirty = true; }
          if (Array.isArray(data.modules) && JSON.stringify(d.modules || []) !== JSON.stringify(data.modules)) {
            d.modules = data.modules;
            cfgDirty = true;
          }
        } catch (err) {
          anyErr = err;
          if (iotStatesById[d.iotId]) iotStatesById[d.iotId].online = false;
        }
      }));
      if (cfgDirty) saveIotConfig(cfg);
      applyIotStatesAndRefresh(cfg);
      if (showErrToast && anyErr) toast('IoT sync: ' + (anyErr.message || 'Some controllers offline'));
      return iotStatesById;
    } finally {
      iotFetching = false;
    }
  }

  async function sendIotCommand(target, payload) {
    var cfg = getIotConfig();
    if (!cfg || !cfg.devices.length) return null;
    var targetDev = getActiveIotDevices(cfg)[0];
    if (!targetDev) return null;
    var base = String(targetDev.serverBase || DEFAULT_IOT_SERVER).replace(/\/+$/, '');
    try {
      var resp = await fetch(base + '/api/iot/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: getIotDeviceId(),
          iotId: targetDev.iotId,
          target: target,
          payload: payload || {}
        })
      });
      var data = await resp.json().catch(function () { return {}; });
      if (!resp.ok) throw new Error(data.error || 'Command failed');
      setTimeout(function () { fetchIotState(); }, 1800);
      return data;
    } catch (err) {
      toast('Controller offline: ' + (err && err.message ? err.message : 'Cannot send command'));
      return null;
    }
  }

  function startIotPolling() {
    if (iotPollTimer) return;
    if (!getIotConfig()) return;
    iotPollTimer = setInterval(function () {
      if (S.tab === 'monitor' && !document.hidden && getIotConfig()) {
        fetchIotState();
      }
    }, 8000);
  }

  function stopIotPolling() {
    if (iotPollTimer) {
      clearInterval(iotPollTimer);
      iotPollTimer = null;
    }
  }

  function renderIotModalDevices() {
    var sec = $('#iot-devices-section');
    var listEl = $('#iot-devices-list');
    var addLbl = $('#iot-add-lbl');
    if (!sec || !listEl) return;
    var cfg = getIotConfig();
    if (!cfg || !cfg.devices.length) {
      sec.hidden = true;
      listEl.innerHTML = '';
      if (addLbl) addLbl.textContent = 'Connect ESP32 Controller';
      return;
    }
    sec.hidden = false;
    if (addLbl) addLbl.textContent = 'Add Another Controller';
    var rows = [];

    if (cfg.devices.length > 1) {
      var isAll = !cfg.activeIotId || cfg.activeIotId === 'ALL';
      rows.push(
        '<div class="iot-dev-row" aria-current="' + (isAll ? 'true' : 'false') + '">' +
          '<div class="iot-dev-main">' +
            '<div class="iot-dev-title">All Combined (' + cfg.devices.length + ')</div>' +
            '<div class="iot-dev-sub">Merges sensors from all paired ESP32 controllers</div>' +
          '</div>' +
          '<div class="iot-dev-actions">' +
            '<button type="button" class="btn small' + (isAll ? ' primary' : '') + '" data-iot-select="ALL">' + (isAll ? 'Active' : 'Use') + '</button>' +
          '</div>' +
        '</div>'
      );
    }

    cfg.devices.forEach(function (d) {
      var st = iotStatesById[d.iotId];
      var online = !!(st && st.online);
      var isSel = (cfg.devices.length === 1) || (cfg.activeIotId === d.iotId);
      var t = st && st.telemetry ? st.telemetry : null;
      var parts = [];
      if (t && typeof t.temp === 'number') parts.push(t.temp + '°C');
      if (t && typeof t.flow_lph === 'number') parts.push(t.flow_lph + ' L/h');
      if (t && typeof t.ph === 'number') parts.push('pH ' + t.ph);
      var subText = (online ? 'Online' : 'Offline') +
        (parts.length ? (' · ' + parts.join(' · ')) : '') +
        (st && st.lastSeenAt ? (' · ' + fmtAgo(Date.parse(st.lastSeenAt))) : '');

      rows.push(
        '<div class="iot-dev-row" aria-current="' + (isSel && cfg.activeIotId !== 'ALL' ? 'true' : 'false') + '">' +
          '<div class="iot-dev-main">' +
            '<div class="iot-dev-title">' +
              '<span style="width:8px;height:8px;border-radius:50%;background:' + (online ? '#10b981' : '#f59e0b') + ';display:inline-block"></span>' +
              dashEsc(d.iotId) +
              (d.name && d.name !== d.iotId ? (' · ' + dashEsc(d.name)) : '') +
              (d.roleLabel && d.roleLabel !== d.name ? (' · ' + dashEsc(d.roleLabel)) : '') +
            '</div>' +
            '<div class="iot-dev-sub">' + dashEsc(subText) + '</div>' +
          '</div>' +
          '<div class="iot-dev-actions">' +
            (cfg.devices.length > 1 ? '<button type="button" class="btn small' + (isSel ? ' primary' : '') + '" data-iot-select="' + dashEsc(d.iotId) + '">' + (isSel ? 'Active' : 'View') + '</button>' : '') +
            '<button type="button" class="btn small danger ghost" data-iot-unpair="' + dashEsc(d.iotId) + '">Unpair</button>' +
          '</div>' +
        '</div>'
      );
    });

    listEl.innerHTML = rows.join('');

    listEl.querySelectorAll('button[data-iot-select]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = getIotConfig();
        if (!c) return;
        c.activeIotId = b.getAttribute('data-iot-select') || 'ALL';
        saveIotConfig(c);
        applyIotStatesAndRefresh(c);
      });
    });

    listEl.querySelectorAll('button[data-iot-unpair]').forEach(function (b) {
      b.addEventListener('click', async function () {
        var targetId = b.getAttribute('data-iot-unpair');
        var c = getIotConfig();
        if (!c || !targetId) return;
        var item = c.devices.find(function (x) { return x.iotId === targetId; });
        if (item) {
          var base = String(item.serverBase || DEFAULT_IOT_SERVER).replace(/\/+$/, '');
          try {
            await fetch(base + '/api/iot/unpair', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ deviceId: getIotDeviceId(), iotId: targetId })
            });
          } catch (e) {}
        }
        c.devices = c.devices.filter(function (x) { return x.iotId !== targetId; });
        delete iotStatesById[targetId];
        if (!c.devices.length) {
          try { localStorage.removeItem(IOT_CFG_KEY); localStorage.removeItem(IOT_CACHE_KEY); } catch (e) {}
          stopIotPolling();
        } else {
          if (c.activeIotId === targetId) c.activeIotId = c.devices.length > 1 ? 'ALL' : c.devices[0].iotId;
          saveIotConfig(c);
        }
        applyIotStatesAndRefresh(getIotConfig());
        toast('Unpaired ' + targetId);
      });
    });
  }

  function suggestNextIotId(cfg) {
    if (!cfg || !cfg.devices || !cfg.devices.length) return 'IOT-1001';
    var maxN = 1000;
    cfg.devices.forEach(function (d) {
      var m = String(d.iotId || '').match(/(\d+)$/);
      if (m) maxN = Math.max(maxN, parseInt(m[1], 10) || 1000);
    });
    return 'IOT-' + (maxN + 1);
  }

  function openIotPairModal() {
    var modal = $('#iot-pair-modal');
    if (!modal) return;
    var cfg = getIotConfig();
    if ($('#iot-id-input')) $('#iot-id-input').value = suggestNextIotId(cfg);
    if ($('#iot-pin-input')) $('#iot-pin-input').value = '';
    if ($('#iot-url-input')) {
      var lastUrl = (cfg && cfg.devices.length) ? cfg.devices[cfg.devices.length - 1].serverBase : DEFAULT_IOT_SERVER;
      $('#iot-url-input').value = lastUrl || DEFAULT_IOT_SERVER;
    }
    if ($('#iot-pair-err')) $('#iot-pair-err').hidden = true;
    renderIotModalDevices();
    modal.hidden = false;
  }

  function renderMonitorMeters(all, locs) {
    var container = $('#monitor-meters-grid');
    if (!container) return;
    container.innerHTML = '';

    var iotCfg = getIotConfig();
    var merged = iotCfg ? getMergedIotTelemetry(iotCfg) : null;

    var latestTemp = null, latestPh = null;
    if (locs && locs.length) {
      var pts = all[locs[0]];
      if (pts && pts.length) {
        var last = pts[pts.length - 1];
        if (last.temp !== null) latestTemp = last.temp;
        if (last.ph !== null) latestPh = last.ph;
      }
    }

    var liveLast = (!iotCfg && typeof liveTelemetryStream !== 'undefined' && liveTelemetryStream.points.length)
      ? liveTelemetryStream.points[liveTelemetryStream.points.length - 1]
      : null;

    var valTemp = iotCfg ? merged.vals.temp : (latestTemp !== null ? latestTemp : (liveLast ? liveLast.temp : 28.5));
    var valPh = iotCfg ? merged.vals.ph : (latestPh !== null ? latestPh : (liveLast ? liveLast.ph : 7.85));
    var valDo = iotCfg ? merged.vals.do : (liveTelemetryStream ? liveTelemetryStream.doVal : 6.4);
    var valSal = iotCfg ? merged.vals.salinity : (liveTelemetryStream ? liveTelemetryStream.salinityVal : 24.5);
    var valNh3 = iotCfg ? merged.vals.nh3 : (liveTelemetryStream ? liveTelemetryStream.ammoniaVal : 0.08);
    var valFlow = iotCfg ? merged.vals.flow_lph : (liveTelemetryStream ? liveTelemetryStream.flowVal : 1450);

    var tMin = S.settings.temp_min || 26, tMax = S.settings.temp_max || 32;
    var pMin = S.settings.ph_min || 7.5, pMax = S.settings.ph_max || 8.5;

    var meters = [
      {
        title: 'Water Temp',
        icon: '🌡️',
        val: valTemp,
        src: iotCfg ? merged.srcs.temp : '',
        unit: '°C',
        min: 15,
        max: 40,
        safeMin: tMin,
        safeMax: tMax,
        color: '#0284c7',
        status: valTemp === null ? 'Not Connected' : ((valTemp >= tMin && valTemp <= tMax) ? 'Optimal' : (valTemp < 24 || valTemp > 34 ? 'Critical' : 'Attention')),
        statusClass: valTemp === null ? 'off' : ((valTemp >= tMin && valTemp <= tMax) ? 'good' : 'warn')
      },
      {
        title: 'Water pH',
        icon: '🧪',
        val: valPh,
        src: iotCfg ? merged.srcs.ph : '',
        unit: 'pH',
        min: 5.0,
        max: 10.0,
        safeMin: pMin,
        safeMax: pMax,
        color: '#10b981',
        status: valPh === null ? 'Not Connected' : ((valPh >= pMin && valPh <= pMax) ? 'Balanced' : 'Out of range'),
        statusClass: valPh === null ? 'off' : ((valPh >= pMin && valPh <= pMax) ? 'good' : 'alert')
      },
      {
        title: 'Dissolved Oxygen',
        icon: '🫧',
        val: valDo,
        src: iotCfg ? merged.srcs.do : '',
        unit: 'mg/L',
        min: 0,
        max: 12,
        safeMin: 5.0,
        safeMax: 9.0,
        color: '#3b82f6',
        status: valDo === null ? 'Not Connected' : (valDo >= 5.0 ? 'Healthy (DO > 5.0)' : 'Low Oxygen'),
        statusClass: valDo === null ? 'off' : (valDo >= 5.0 ? 'good' : 'alert')
      },
      {
        title: 'Salinity',
        icon: '🧂',
        val: valSal,
        src: iotCfg ? merged.srcs.salinity : '',
        unit: 'ppt',
        min: 0,
        max: 40,
        safeMin: 18,
        safeMax: 30,
        color: '#8b5cf6',
        status: valSal === null ? 'Not Connected' : ((valSal >= 18 && valSal <= 30) ? 'Optimal Brackish' : 'Attention'),
        statusClass: valSal === null ? 'off' : ((valSal >= 18 && valSal <= 30) ? 'good' : 'warn')
      },
      {
        title: 'Ammonia (NH₃)',
        icon: '⚠️',
        val: valNh3,
        src: iotCfg ? merged.srcs.nh3 : '',
        unit: 'mg/L',
        min: 0,
        max: 1.0,
        safeMin: 0,
        safeMax: 0.2,
        color: '#10b981',
        status: valNh3 === null ? 'Not Connected' : (valNh3 <= 0.2 ? 'Safe Level' : 'High NH₃'),
        statusClass: valNh3 === null ? 'off' : (valNh3 <= 0.2 ? 'good' : 'alert')
      },
      {
        title: 'Water Circulation',
        icon: '🌊',
        val: valFlow,
        src: iotCfg ? merged.srcs.flow_lph : '',
        unit: 'L/h',
        min: 0,
        max: 2500,
        safeMin: 1200,
        safeMax: 2000,
        color: '#06b6d4',
        status: valFlow === null ? 'Not Connected' : ((valFlow >= 1200 && valFlow <= 2000) ? 'Normal Flow' : (valFlow < 600 ? 'Low Flow' : 'Check Flow')),
        statusClass: valFlow === null ? 'off' : ((valFlow >= 1200 && valFlow <= 2000) ? 'good' : 'warn')
      }
    ];

    meters.forEach(function (m) {
      var card = document.createElement('div');
      card.className = 'meter-card';

      var hasVal = typeof m.val === 'number' && !isNaN(m.val);
      var formattedVal = hasVal ? (m.val % 1 === 0 ? m.val : m.val.toFixed(m.val < 1 ? 2 : 1)) : '–';
      var svgVal = hasVal ? m.val : m.min;
      var svgClr = hasVal ? m.color : '#94a3b8';

      card.innerHTML =
        '<div class="meter-title">' + m.icon + ' ' + m.title + '</div>' +
        '<div class="meter-sub">Range ' + m.safeMin + '–' + m.safeMax + ' ' + (m.unit || '') + '</div>' +
        '<div class="gauge-svg-wrap">' +
          buildGaugeSvg(svgVal, m.min, m.max, m.safeMin, m.safeMax, svgClr) +
        '</div>' +
        '<div class="gauge-bounds">' +
          '<span>' + m.min + '</span>' +
          '<span>' + m.max + ' ' + m.unit + '</span>' +
        '</div>' +
        '<div class="gauge-val-display">' + formattedVal + (hasVal ? ' <small>' + m.unit + '</small>' : '') + '</div>' +
        '<div class="gauge-status ' + m.statusClass + '">' + m.status + '</div>' +
        (m.src ? '<span class="meter-src-tag">' + dashEsc(m.src) + '</span>' : '');

      container.appendChild(card);
    });
  }

  /* ---------- Live Telemetry Stream (Monitor-only) ---------- */
  var liveTelemetryStream = {
    initialized: false,
    timer: null,
    cleanTimer: null,
    wcTimer: null,
    points: [],
    doVal: 6.4,
    salinityVal: 24.5,
    ammoniaVal: 0.08,
    flowVal: 1450
  };

  function initLiveTelemetryStream() {
    if (liveTelemetryStream.initialized) return;
    liveTelemetryStream.initialized = true;
    var now = Date.now();
    var temp = 27.6;
    var ph = 7.95;
    for (var i = 24; i >= 0; i--) {
      temp = Math.max(25.5, Math.min(31.5, temp + (Math.random() - 0.5) * 0.35));
      ph = Math.max(7.5, Math.min(8.4, ph + (Math.random() - 0.5) * 0.08));
      liveTelemetryStream.points.push({
        t: now - i * 2500,
        temp: Number(temp.toFixed(2)),
        ph: Number(ph.toFixed(2))
      });
    }
    if (!liveTelemetryStream.timer) {
      liveTelemetryStream.timer = setInterval(tickLiveTelemetry, 2500);
    }
  }

  function tickLiveTelemetry() {
    if (S.tab !== 'monitor') return;
    var pts = liveTelemetryStream.points;
    var last = pts[pts.length - 1] || { temp: 27.8, ph: 7.95 };
    var nextTemp = Math.max(25.5, Math.min(31.5, last.temp + (Math.random() - 0.5) * 0.35));
    var nextPh = Math.max(7.5, Math.min(8.4, last.ph + (Math.random() - 0.5) * 0.08));
    pts.push({
      t: Date.now(),
      temp: Number(nextTemp.toFixed(2)),
      ph: Number(nextPh.toFixed(2))
    });
    if (pts.length > 30) pts.shift();

    // Update dummy meter values slightly so gauges also feel live
    liveTelemetryStream.doVal = Number(Math.max(5.2, Math.min(8.2, liveTelemetryStream.doVal + (Math.random() - 0.5) * 0.18)).toFixed(1));
    liveTelemetryStream.salinityVal = Number(Math.max(21.0, Math.min(27.5, liveTelemetryStream.salinityVal + (Math.random() - 0.5) * 0.25)).toFixed(1));
    liveTelemetryStream.ammoniaVal = Number(Math.max(0.02, Math.min(0.16, liveTelemetryStream.ammoniaVal + (Math.random() - 0.5) * 0.02)).toFixed(2));
    liveTelemetryStream.flowVal = Math.round(Math.max(1200, Math.min(1800, liveTelemetryStream.flowVal + (Math.random() - 0.5) * 35)));

    renderMonitor();
  }

  function renderMonitor() {
    var iotCfg = getIotConfig();
    if (!iotCfg) {
      initLiveTelemetryStream();
    } else if (liveTelemetryStream.timer) {
      clearInterval(liveTelemetryStream.timer);
      liveTelemetryStream.timer = null;
      liveTelemetryStream.initialized = false;
    }

    syncIotHeaderBtn();
    var csBanner = $('#mon-cs-banner');
    var sampleBadge = $('#mon-sample-badge');
    var masterPill = $('#ctrl-master-status');
    if (iotCfg) {
      if (csBanner) csBanner.hidden = true;
      var merged = getMergedIotTelemetry(iotCfg);
      var online = merged.onlineCount > 0;
      if (sampleBadge) {
        sampleBadge.className = 'meters-badge' + (online ? '' : ' mon-sample-badge');
        sampleBadge.innerHTML = online ? '<span class="live-dot"></span> LIVE TELEMETRY' : 'CACHED / OFFLINE';
      }
      if (masterPill) {
        masterPill.className = 'control-status-pill ' + (online ? 'active' : 'mon-sample-pill');
        masterPill.textContent = online ? ('ESP32 Connected (' + merged.onlineCount + '/' + merged.totalCount + ')') : 'Controller Offline';
      }
    } else {
      if (csBanner) csBanner.hidden = false;
      if (sampleBadge) {
        sampleBadge.className = 'meters-badge mon-sample-badge';
        sampleBadge.textContent = 'SAMPLE PREVIEW';
      }
      if (masterPill) {
        masterPill.className = 'control-status-pill mon-sample-pill';
        masterPill.textContent = 'Sample Preview';
      }
    }
    var all = groupReadingsBySensor();
    var locs = Object.keys(all).sort();

    // Alert dot on Monitor tab
    var hasAlert = checkMonitorAlertState(all);
    $('#mon-dot').hidden = !hasAlert;

    if (S.tab !== 'monitor') return;

    // Range chips (if present)
    var hostChips = $('#range-chips');
    if (hostChips) {
      hostChips.textContent = '';
      RANGES.forEach(function (r) {
        var btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'chip'; btn.textContent = r[0];
        btn.setAttribute('aria-pressed', S.range === r[1] ? 'true' : 'false');
        btn.addEventListener('click', function () {
          S.range = r[1];
          renderMonitor();
        });
        hostChips.appendChild(btn);
      });
    }

    if ($('#t-range')) $('#t-range').textContent = 'Safe ' + S.settings.temp_min + '–' + S.settings.temp_max + ' °C';
    if ($('#p-range')) $('#p-range').textContent = 'Safe ' + S.settings.ph_min + '–' + S.settings.ph_max;

    // Render Aquaculture Telemetry Gauges / Meters
    renderMonitorMeters(all, locs);

    var sHost = $('#sensors'); sHost.textContent = '';
    locs.forEach(function (loc) {
      var pts = all[loc];
      var last = pts[pts.length - 1];
      var c = document.createElement('div'); c.className = 'sensor';
      var h = document.createElement('div'); h.className = 'sh';
      var nm = document.createElement('b'); nm.textContent = loc;
      var tm = document.createElement('span'); tm.textContent = fmtAgo(last.t);
      h.appendChild(nm); h.appendChild(tm); c.appendChild(h);

      var vals = document.createElement('div'); vals.className = 'vals';

      function valBox(label, val, unit, isBad, lo, hi) {
        var v = document.createElement('div');
        v.className = 'val' + (val !== null ? (isBad ? ' bad' : '') : ' none');
        var k = document.createElement('div'); k.className = 'k'; k.textContent = label;
        var numEl = document.createElement('div'); numEl.className = 'v';
        numEl.textContent = val !== null ? String(Number(val.toFixed(2))) : '–';
        if (val !== null && unit) {
          var u = document.createElement('small'); u.textContent = unit; numEl.appendChild(u);
        }
        var s = document.createElement('div'); s.className = 's';
        s.textContent = (val !== null) ? (isBad ? (val < lo ? 'Too low' : 'Too high') : 'In range') : 'No data';
        v.appendChild(k); v.appendChild(numEl); v.appendChild(s);
        vals.appendChild(v);
      }

      valBox('Temperature', last.temp, '°C', tBad(last.temp), S.settings.temp_min, S.settings.temp_max);
      valBox('pH', last.ph, '', pBad(last.ph), S.settings.ph_min, S.settings.ph_max);

      c.appendChild(vals);
      sHost.appendChild(c);
    });

    var t1 = Date.now();
    var liveStart = liveTelemetryStream.points.length ? liveTelemetryStream.points[0].t : (t1 - 60000);
    var t0 = locs.length ? (t1 - S.range) : liveStart;
    if ($('#chart-temp') && $('#legend-temp')) {
      drawChart($('#chart-temp'), $('#legend-temp'), displayAll, displayLocs, 'temp', t0, t1, S.settings.temp_min, S.settings.temp_max, '°C');
    }
    if ($('#chart-ph') && $('#legend-ph')) {
      drawChart($('#chart-ph'), $('#legend-ph'), displayAll, displayLocs, 'ph', t0, t1, S.settings.ph_min, S.settings.ph_max, '');
    }

    // Out of range alerts
    var alerts = [];
    locs.forEach(function (loc) {
      all[loc].forEach(function (p) {
        if (p.t < t0) return;
        if (tBad(p.temp)) alerts.push({ t: p.t, loc: loc, msg: 'Temperature ' + p.temp + ' °C (' + (p.temp < S.settings.temp_min ? 'below ' + S.settings.temp_min : 'above ' + S.settings.temp_max) + ')' });
        if (pBad(p.ph)) alerts.push({ t: p.t, loc: loc, msg: 'pH ' + p.ph + ' (' + (p.ph < S.settings.ph_min ? 'below ' + S.settings.ph_min : 'above ' + S.settings.ph_max) + ')' });
      });
    });
    alerts.sort(function (a, b) { return b.t - a.t; });

    var alertBody = $('#alerts');
    if (alertBody) {
      alertBody.textContent = '';
      if (!alerts.length) {
        var tr0 = document.createElement('tr'); var td0 = document.createElement('td');
        td0.className = 'muted'; td0.textContent = locs.length ? 'Nothing out of range in this period.' : 'No readings yet.';
        tr0.appendChild(td0); alertBody.appendChild(tr0);
      } else {
        alerts.slice(0, 15).forEach(function (al) {
          var tr = document.createElement('tr');
          [fmtDT(al.t), al.loc, al.msg].forEach(function (txt) {
            var td = document.createElement('td'); td.textContent = txt; tr.appendChild(td);
          });
          alertBody.appendChild(tr);
        });
      }
    }
  }

  function svgEl(name, attrs) {
    var el = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  function drawChart(host, legend, all, locs, key, t0, t1, bMin, bMax, unit) {
    host.textContent = ''; legend.textContent = '';
    var series = [], vals = [bMin, bMax];

    locs.forEach(function (loc, i) {
      var pts = all[loc].filter(function (p) {
        return p.t >= t0 && p.t <= t1 && p[key] !== null && p[key] !== undefined;
      });
      if (pts.length) {
        series.push({ loc: loc, color: COLORS[i % COLORS.length], pts: pts });
        pts.forEach(function (p) { vals.push(p[key]); });
      }
    });

    if (!series.length) {
      var em = document.createElement('div'); em.className = 'chart-empty';
      em.textContent = 'No readings in this period.';
      host.appendChild(em); return;
    }

    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var step = (hi - lo || 1) / 4;
    var ymin = lo - step * 0.2, ymax = hi + step * 0.2;

    var W = Math.max(260, host.clientWidth || 600), H = 220;
    var m = { l: 42, r: 12, t: 10, b: 26 };
    var X = function (t) { return m.l + (t - t0) / (t1 - t0) * (W - m.l - m.r); };
    var Y = function (v) { return m.t + (1 - (v - ymin) / (ymax - ymin)) * (H - m.t - m.b); };

    var svg = svgEl('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img' });

    // Safe range band
    var yTop = Y(bMax), yBottom = Y(bMin);
    svg.appendChild(svgEl('rect', {
      class: 'band', x: m.l, y: yTop, width: W - m.l - m.r, height: Math.max(0, yBottom - yTop)
    }));

    // Time ticks
    for (var i = 0; i <= 4; i++) {
      var tt = t0 + (t1 - t0) * i / 4;
      var d = new Date(tt);
      var lab = S.range <= 864e5 ? pad(d.getHours()) + ':' + pad(d.getMinutes()) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      var xt = svgEl('text', { x: X(tt), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle' });
      xt.textContent = lab; svg.appendChild(xt);
    }

    // Series lines and points
    series.forEach(function (s) {
      var dStr = s.pts.map(function (p, j) {
        return (j ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p[key]).toFixed(1);
      }).join(' ');
      if (s.pts.length > 1) {
        svg.appendChild(svgEl('path', { d: dStr, fill: 'none', stroke: s.color, 'stroke-width': 2 }));
      }
      s.pts.forEach(function (p, j) {
        var bad = (key === 'temp' ? tBad(p.temp) : pBad(p.ph));
        svg.appendChild(svgEl('circle', {
          cx: X(p.t), cy: Y(p[key]), r: 3,
          fill: bad ? '#C8361F' : s.color,
          stroke: '#FFFFFF', 'stroke-width': 1
        }));
      });

      var legSpan = document.createElement('span');
      var legDot = document.createElement('i'); legDot.style.background = s.color;
      legSpan.appendChild(legDot); legSpan.appendChild(document.createTextNode(s.loc));
      legend.appendChild(legSpan);
    });

    var safeLegend = document.createElement('span'); safeLegend.className = 'muted';
    safeLegend.textContent = 'Green band = safe range';
    legend.appendChild(safeLegend);

    host.appendChild(svg);
  }

  /* Reading Modals */
  function openReadingModal() {
    var dl = $('#r-locs'); dl.textContent = '';
    var locs = Object.keys(groupReadingsBySensor());
    locs.forEach(function (l) { var opt = document.createElement('option'); opt.value = l; dl.appendChild(opt); });

    $('#r-loc').value = locs[0] || 'Tank 1';
    $('#r-time').value = nowLocalInput();
    $('#r-temp').value = '';
    $('#r-ph').value = '';
    $('#reading-modal').hidden = false;
    $('#r-temp').focus();
  }

  async function saveReading() {
    var loc = $('#r-loc').value.trim();
    var time = $('#r-time').value;
    var temp = $('#r-temp').value !== '' ? parseFloat($('#r-temp').value) : null;
    var ph = $('#r-ph').value !== '' ? parseFloat($('#r-ph').value) : null;

    if (!loc) { toast('Enter sensor or location name.'); $('#r-loc').focus(); return; }
    if (!time) { toast('Pick time.'); return; }
    if (temp === null && ph === null) { toast('Enter temperature or pH.'); return; }
    if (ph !== null && (ph < 0 || ph > 14)) { toast('pH must be between 0 and 14.'); return; }

    try {
      await window.CrabApi.addReading({
        time: new Date(time).toISOString(),
        temp: temp,
        ph: ph,
        source: loc
      });
      await loadData();
      $('#reading-modal').hidden = true;
      renderAll();
      toast('Reading recorded');
    } catch (err) {
      toast('Could not save reading: ' + err.message);
    }
  }

  /* CSV Import for Readings */
  function parseCsvText(text) {
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim().length > 0; });
    if (lines.length < 2) return [];
    var header = lines[0].split(',').map(function (h) { return h.trim().toLowerCase(); });

    var iT = header.indexOf('time'); if (iT === -1) iT = header.indexOf('date');
    var iS = header.indexOf('sensor'); if (iS === -1) iS = header.indexOf('source');
    var iTemp = header.indexOf('temp');
    var iPh = header.indexOf('ph');

    var out = [];
    for (var i = 1; i < lines.length; i++) {
      var cols = lines[i].split(',').map(function (c) { return c.trim().replace(/^"|"$/g, ''); });
      var t = cols[iT] || new Date().toISOString();
      var s = (iS !== -1 && cols[iS]) ? cols[iS] : 'Imported';
      var temp = (iTemp !== -1 && cols[iTemp]) ? parseFloat(cols[iTemp]) : null;
      var ph = (iPh !== -1 && cols[iPh]) ? parseFloat(cols[iPh]) : null;
      if (temp !== null || ph !== null) {
        out.push({ time: t, source: s, temp: temp, ph: ph });
      }
    }
    return out;
  }

  function initMonitorControls() {
    var flowToggle = $('#ctrl-flow-toggle');
    var flowVal = $('#ctrl-flow-val');
    var flowStatus = $('#ctrl-flow-status');
    var flowPresets = document.querySelectorAll('#ctrl-flow-presets .chip');
    var currentFlowLevel = 'Medium';

    function syncFlowUI() {
      var on = flowToggle ? flowToggle.checked : true;
      if (flowVal) flowVal.textContent = on ? currentFlowLevel : 'Off';
      if (flowStatus) {
        flowStatus.textContent = on ? ('Running · ' + currentFlowLevel) : 'Pump Stopped';
        flowStatus.className = 'control-status-pill ' + (on ? 'active' : '');
      }
      flowPresets.forEach(function (btn) {
        btn.setAttribute('aria-pressed', on && btn.getAttribute('data-flow') === currentFlowLevel ? 'true' : 'false');
      });
    }

    if (flowToggle) {
      flowToggle.addEventListener('change', function () {
        syncFlowUI();
        if (getIotConfig()) sendIotCommand('flow', { on: flowToggle.checked, level: currentFlowLevel });
        toast(flowToggle.checked ? 'Water circulation pump started (' + currentFlowLevel + ')' : 'Water circulation pump stopped');
      });
    }
    flowPresets.forEach(function (btn) {
      btn.addEventListener('click', function () {
        currentFlowLevel = btn.getAttribute('data-flow') || 'Medium';
        if (flowToggle && !flowToggle.checked) flowToggle.checked = true;
        syncFlowUI();
        if (getIotConfig()) sendIotCommand('flow', { on: true, level: currentFlowLevel });
        toast('Water flow set to ' + currentFlowLevel);
      });
    });

    // 2. Crab Box Jet Cleaning
    var btnStartClean = $('#btn-start-cleaning');
    var btnStopClean = $('#btn-stop-cleaning');
    var cleanStatus = $('#ctrl-clean-status');
    var cleanPct = $('#ctrl-clean-pct');
    var cleanWrap = $('#ctrl-clean-progress-wrap');
    var cleanBar = $('#ctrl-clean-progress-bar');

    function resetCleanUI() {
      if (cleanPct) cleanPct.textContent = '0%';
      if (cleanBar) cleanBar.style.width = '0%';
      if (cleanStatus) {
        cleanStatus.textContent = 'Idle';
        cleanStatus.className = 'control-status-pill';
      }
      if (btnStartClean) btnStartClean.disabled = false;
      if (btnStopClean) btnStopClean.disabled = true;
    }

    if (btnStartClean && btnStopClean) {
      btnStartClean.addEventListener('click', function () {
        if (liveTelemetryStream.cleanTimer) return;
        var pct = 0;
        btnStartClean.disabled = true;
        btnStopClean.disabled = false;
        if (cleanWrap) cleanWrap.hidden = false;
        if (cleanBar) cleanBar.style.width = '0%';
        if (cleanPct) cleanPct.textContent = '0%';
        if (cleanStatus) {
          cleanStatus.textContent = 'Flushing...';
          cleanStatus.className = 'control-status-pill running';
        }
        if (getIotConfig()) sendIotCommand('clean', { running: true });
        toast('Full box jet cleaning started');
        liveTelemetryStream.cleanTimer = setInterval(function () {
          pct += 10;
          if (cleanBar) cleanBar.style.width = pct + '%';
          if (cleanPct) cleanPct.textContent = pct + '%';
          if (pct >= 100) {
            clearInterval(liveTelemetryStream.cleanTimer);
            liveTelemetryStream.cleanTimer = null;
            if (cleanStatus) {
              cleanStatus.textContent = 'Completed';
              cleanStatus.className = 'control-status-pill active';
            }
            if (getIotConfig()) sendIotCommand('clean', { running: false });
            toast('Full box jet cleaning completed');
            setTimeout(resetCleanUI, 1500);
          }
        }, 350);
      });

      btnStopClean.addEventListener('click', function () {
        if (liveTelemetryStream.cleanTimer) {
          clearInterval(liveTelemetryStream.cleanTimer);
          liveTelemetryStream.cleanTimer = null;
        }
        if (getIotConfig()) sendIotCommand('clean', { running: false });
        resetCleanUI();
        toast('Box jet cleaning stopped');
      });
    }

    // 4. Aeration & Dissolved Oxygen
    var airToggle = $('#ctrl-air-toggle');
    var airModeLabel = $('#ctrl-air-mode-label');
    var airStatus = $('#ctrl-air-status');
    var airModes = document.querySelectorAll('#ctrl-air-modes .chip');
    var currentAirMode = 'Standard';

    function syncAirUI() {
      var on = airToggle ? airToggle.checked : true;
      if (airModeLabel) airModeLabel.textContent = on ? currentAirMode : 'Off';
      if (airStatus) {
        airStatus.textContent = on ? ('Active · ' + currentAirMode) : 'Aerator Off';
        airStatus.className = 'control-status-pill ' + (on ? 'active' : '');
      }
      airModes.forEach(function (btn) {
        btn.setAttribute('aria-pressed', on && btn.getAttribute('data-mode') === currentAirMode ? 'true' : 'false');
      });
    }

    if (airToggle) {
      airToggle.addEventListener('change', function () {
        syncAirUI();
        if (getIotConfig()) sendIotCommand('air', { on: airToggle.checked, mode: currentAirMode });
        toast(airToggle.checked ? 'Aeration enabled (' + currentAirMode + ')' : 'Aeration turned off');
      });
    }
    airModes.forEach(function (btn) {
      btn.addEventListener('click', function () {
        currentAirMode = btn.getAttribute('data-mode') || 'Standard';
        if (airToggle && !airToggle.checked) airToggle.checked = true;
        syncAirUI();
        if (getIotConfig()) sendIotCommand('air', { on: true, mode: currentAirMode });
        toast('Aeration mode: ' + currentAirMode);
      });
    });

    // 5. Crab Box Water Level
    var levelVal = $('#ctrl-level-val');
    var levelStatus = $('#ctrl-level-status');
    var levelPresets = document.querySelectorAll('#ctrl-level-presets .chip');
    var currentWaterLevel = 'Medium';

    function syncLevelUI() {
      if (levelVal) levelVal.textContent = currentWaterLevel;
      if (levelStatus) levelStatus.textContent = currentWaterLevel;
      levelPresets.forEach(function (btn) {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-level') === currentWaterLevel ? 'true' : 'false');
      });
    }

    levelPresets.forEach(function (btn) {
      btn.addEventListener('click', function () {
        currentWaterLevel = btn.getAttribute('data-level') || 'Medium';
        syncLevelUI();
        if (getIotConfig()) sendIotCommand('level', { level: currentWaterLevel });
        toast('Crab box water level set to ' + currentWaterLevel);
      });
    });
  }

  /* ---------- Info & Community Chat ---------- */
  var INFO_CHAT_KEY = 'crab_community_chat_v2';
  var INFO_DM_KEY = 'crab_personal_chat_v2';
  var INFO_NICK_KEY = 'crab_chat_nickname_v1';
  var INFO_SEEN_KEY = 'crab_chat_seen_v1';
  var INFO_BLOCKED_KEY = 'crab_chat_blocked_v1';
  var pendingChatReport = null;
  var selectedChatRepReason = 'Spam or promotion';
  var infoChatMode = 'community';
  var infoChatFilter = 'All';
  var activeDmPeerId = '';
  var dmMobileScreen = 'list'; // 'list' | 'chat' on mobile
  var chatUnreadState = { comm: 0, dmTotal: 0, dmByPeer: {} };
  var chatUnreadTimer = null;
  var unreadAnchorCommId = null;
  var unreadJumpedComm = false;
  var unreadAnchorDmByPeer = {};
  var unreadJumpedDm = {};

  function setDmMobileScreen(screen) {
    dmMobileScreen = (screen === 'chat') ? 'chat' : 'list';
    var panel = $('#info-panel-personal');
    if (panel) panel.setAttribute('data-mob-dm', dmMobileScreen);
  }

  function isViewingDmConversation(peerId) {
    if (S.tab !== 'info' || infoChatMode !== 'personal' || activeDmPeerId !== peerId) return false;
    if (window.innerWidth <= 768 && dmMobileScreen !== 'chat') return false;
    return true;
  }

  function captureCommUnreadAnchor() {
    if (unreadAnchorCommId !== null) return;
    if ((chatUnreadState.comm || 0) > 0) {
      unreadAnchorCommId = loadChatSeen().commId || 0;
      unreadJumpedComm = false;
    }
  }

  function captureDmUnreadAnchor(peerId) {
    if (!peerId) return;
    if (unreadAnchorDmByPeer[peerId] !== undefined) return;
    var hasU = chatUnreadState.dmByPeer && chatUnreadState.dmByPeer[peerId] && chatUnreadState.dmByPeer[peerId].count > 0;
    if (hasU) {
      var seen = loadChatSeen();
      unreadAnchorDmByPeer[peerId] = parseInt(seen.dm[peerId] || '0', 10) || 0;
      unreadJumpedDm[peerId] = false;
    }
  }

  function resetChatUnreadAnchors() {
    unreadAnchorCommId = null;
    unreadJumpedComm = false;
    unreadAnchorDmByPeer = {};
    unreadJumpedDm = {};
  }

  function scrollChatToEl(feedEl, targetEl) {
    if (!feedEl || !targetEl) return;
    requestAnimationFrame(function () {
      if (feedEl.scrollHeight > feedEl.clientHeight + 4) {
        feedEl.scrollTop = Math.max(0, targetEl.offsetTop - 16);
      } else {
        try { targetEl.scrollIntoView({ behavior: 'auto', block: 'center' }); } catch (e) {}
      }
    });
  }

  function scrollChatToBottom(feedEl) {
    if (!feedEl) return;
    requestAnimationFrame(function () {
      if (feedEl.scrollHeight > feedEl.clientHeight + 4) {
        feedEl.scrollTop = feedEl.scrollHeight;
      } else {
        var maxY = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight) - window.innerHeight;
        if (maxY > 0) window.scrollTo({ top: maxY, behavior: 'auto' });
      }
    });
  }

  function loadChatSeen() {
    try {
      var parsed = JSON.parse(localStorage.getItem(INFO_SEEN_KEY) || 'null');
      if (parsed && typeof parsed === 'object') {
        return {
          commId: parseInt(parsed.commId || '0', 10) || 0,
          dm: (parsed.dm && typeof parsed.dm === 'object') ? parsed.dm : {}
        };
      }
    } catch (e) {}
    return { commId: 0, dm: {} };
  }

  function saveChatSeen(seen) {
    try { localStorage.setItem(INFO_SEEN_KEY, JSON.stringify(seen)); } catch (e) {}
  }

  function fmtUnreadBadge(n) {
    var count = parseInt(n, 10) || 0;
    return count > 99 ? '99+' : String(count);
  }

  function renderChatBadges() {
    var comm = Math.max(0, chatUnreadState.comm || 0);
    var dm = Math.max(0, chatUnreadState.dmTotal || 0);
    var total = comm + dm;

    var navBadge = $('#chat-nav-badge');
    if (navBadge) {
      navBadge.hidden = total <= 0;
      navBadge.textContent = fmtUnreadBadge(total);
    }
    var commBadge = $('#chat-comm-badge');
    if (commBadge) {
      commBadge.hidden = comm <= 0;
      commBadge.textContent = fmtUnreadBadge(comm);
    }
    var dmBadge = $('#chat-dm-badge');
    if (dmBadge) {
      dmBadge.hidden = dm <= 0;
      dmBadge.textContent = fmtUnreadBadge(dm);
    }
  }

  function markCommunitySeen(maxId) {
    if (!maxId || maxId <= 0) return;
    var seen = loadChatSeen();
    if (maxId > seen.commId) {
      seen.commId = maxId;
      saveChatSeen(seen);
    }
    chatUnreadState.comm = 0;
    renderChatBadges();
  }

  function markDmSeen(peerId, maxId) {
    if (!peerId) return;
    var seen = loadChatSeen();
    var prev = parseInt(seen.dm[peerId] || '0', 10) || 0;
    if (maxId && maxId > prev) {
      seen.dm[peerId] = maxId;
      saveChatSeen(seen);
    }
    if (chatUnreadState.dmByPeer && chatUnreadState.dmByPeer[peerId]) {
      chatUnreadState.dmTotal = Math.max(0, (chatUnreadState.dmTotal || 0) - (chatUnreadState.dmByPeer[peerId].count || 0));
      delete chatUnreadState.dmByPeer[peerId];
      renderChatBadges();
    }
  }

  var dmContacts = [];

  var infoDmMessages = (function () {
    try {
      var saved = JSON.parse(localStorage.getItem(INFO_DM_KEY) || 'null');
      if (saved && typeof saved === 'object') return saved;
    } catch (e) {}
    return {};
  })();
  var infoChatMessages = (function () {
    try {
      var saved = JSON.parse(localStorage.getItem(INFO_CHAT_KEY) || 'null');
      if (Array.isArray(saved)) return saved;
    } catch (e) {}
    return [];
  })();

  var CHAT_SERVER_BASE = 'https://chat.bmaker.in';
  var chatPollTimer = null;
  var chatLiveCommunityLoaded = false;

  function cleanChatNickname(raw) {
    var s = String(raw || '').replace(/[\u0000-\u001F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    if (s.length < 2) return '';
    return s;
  }

  function getChatNickname() {
    try { return cleanChatNickname(localStorage.getItem(INFO_NICK_KEY) || ''); }
    catch (e) { return ''; }
  }

  function syncChatNickUI() {
    var nick = getChatNickname();
    var text = nick || 'Set nickname';
    var l1 = $('#chat-nick-label');
    var l2 = $('#chat-dm-nick-label');
    var l3 = $('#chat-dm-list-nick-label');
    if (l1) l1.textContent = text;
    if (l2) l2.textContent = text;
    if (l3) l3.textContent = text;
  }

  function openChatNickModal() {
    var modal = $('#chat-nick-modal');
    var inp = $('#chat-nick-input');
    var err = $('#chat-nick-err');
    if (!modal || !inp) return;
    inp.value = getChatNickname();
    if (err) { err.hidden = true; err.textContent = ''; }
    modal.hidden = false;
    setTimeout(function () { try { inp.focus(); } catch (e) {} }, 60);
  }

  function pushChatProfile() {
    var me = getMyChatIdentity();
    if (!me.deviceId || !me.name) return;
    chatFetch('/api/chat/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: me.deviceId, displayName: me.name })
    }).catch(function () {});
  }

  function getMyChatIdentity() {
    var devId = (window.CrabLicense && window.CrabLicense.getDeviceId) ? window.CrabLicense.getDeviceId() : '';
    var nick = getChatNickname();
    return { deviceId: devId, name: nick };
  }

  function getBlockedChatMap() {
    try {
      var raw = JSON.parse(localStorage.getItem(INFO_BLOCKED_KEY) || '{}');
      return (raw && typeof raw === 'object') ? raw : {};
    } catch (e) { return {}; }
  }

  function isChatUserBlocked(deviceId) {
    if (!deviceId) return false;
    var map = getBlockedChatMap();
    return !!map[String(deviceId).toUpperCase()];
  }

  function syncBlockedChatBadge() {
    var map = getBlockedChatMap();
    var count = Object.keys(map).length;
    var btn = $('#chat-blocked-btn');
    var cntEl = $('#chat-blocked-cnt');
    if (cntEl) cntEl.textContent = String(count);
    if (btn) btn.hidden = count === 0;
  }

  function blockChatUser(deviceId, displayName) {
    var key = String(deviceId || '').trim().toUpperCase();
    if (!key) return;
    var map = getBlockedChatMap();
    map[key] = { deviceId: key, name: displayName || key, blockedAt: new Date().toISOString() };
    try { localStorage.setItem(INFO_BLOCKED_KEY, JSON.stringify(map)); } catch (e) {}
    if (activeDmPeerId === key || (activeDmPeerId && activeDmPeerId.toUpperCase() === key)) {
      activeDmPeerId = '';
      setDmMobileScreen('list');
    }
    syncBlockedChatBadge();
    renderInfoChat();
    checkChatUnread();
  }

  function unblockChatUser(deviceId) {
    var key = String(deviceId || '').trim().toUpperCase();
    var map = getBlockedChatMap();
    delete map[key];
    try { localStorage.setItem(INFO_BLOCKED_KEY, JSON.stringify(map)); } catch (e) {}
    syncBlockedChatBadge();
    renderBlockedUsersList();
    renderInfoChat();
    checkChatUnread();
  }

  function renderBlockedUsersList() {
    var host = $('#chat-blk-list');
    if (!host) return;
    host.textContent = '';
    var map = getBlockedChatMap();
    var keys = Object.keys(map);
    if (!keys.length) {
      var em = document.createElement('div');
      em.className = 'muted';
      em.style.fontSize = '13px';
      em.textContent = 'No blocked users.';
      host.appendChild(em);
      return;
    }
    keys.forEach(function (k) {
      var rec = map[k];
      var row = document.createElement('div');
      row.className = 'chat-blk-row';
      var info = document.createElement('div');
      info.innerHTML = '<strong>' + dashEsc(rec.name || k) + '</strong><div class="muted" style="font-size:11px">' + dashEsc(k) + '</div>';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn small';
      btn.textContent = 'Unblock';
      btn.addEventListener('click', function () {
        unblockChatUser(k);
        toast('Unblocked ' + (rec.name || k));
      });
      row.appendChild(info);
      row.appendChild(btn);
      host.appendChild(row);
    });
  }

  function openBlockedUsersModal() {
    var modal = $('#chat-blocked-modal');
    if (!modal) return;
    renderBlockedUsersList();
    modal.hidden = false;
  }

  function openReportChatModal(payload) {
    var modal = $('#chat-report-modal');
    if (!modal) return;
    pendingChatReport = payload || null;
    selectedChatRepReason = 'Spam or promotion';
    if ($('#chat-rep-sub')) {
      $('#chat-rep-sub').textContent = 'Reporting ' + ((payload && payload.targetName) || 'user') + ' (' + ((payload && payload.targetDeviceId) || '') + ')';
    }
    var quoteEl = $('#chat-rep-quote');
    if (quoteEl) {
      var qTxt = (payload && payload.messageText) ? payload.messageText : '';
      quoteEl.textContent = qTxt;
      quoteEl.hidden = !qTxt;
    }
    if ($('#chat-rep-note')) $('#chat-rep-note').value = '';
    if ($('#chat-rep-also-block')) $('#chat-rep-also-block').checked = true;
    document.querySelectorAll('#chat-rep-chips button[data-rep-reason]').forEach(function (b, idx) {
      b.setAttribute('aria-pressed', idx === 0 ? 'true' : 'false');
    });
    modal.hidden = false;
  }

  async function submitChatReport() {
    if (!pendingChatReport) return;
    var modal = $('#chat-report-modal');
    var btn = $('#chat-rep-submit');
    var note = $('#chat-rep-note') ? $('#chat-rep-note').value.trim() : '';
    var reason = selectedChatRepReason + (note ? (' — ' + note) : '');
    var alsoBlock = $('#chat-rep-also-block') ? $('#chat-rep-also-block').checked : false;
    var me = getMyChatIdentity();
    if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
    try {
      await chatFetch('/api/chat/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: me.deviceId || 'ANON',
          targetDeviceId: pendingChatReport.targetDeviceId || '',
          targetName: pendingChatReport.targetName || '',
          messageId: pendingChatReport.messageId || null,
          messageType: pendingChatReport.messageType || 'community',
          messageText: pendingChatReport.messageText || '',
          reason: reason
        })
      }).catch(function () {});
      if (alsoBlock && pendingChatReport.targetDeviceId) {
        blockChatUser(pendingChatReport.targetDeviceId, pendingChatReport.targetName);
      }
      if (modal) modal.hidden = true;
      toast(alsoBlock ? 'Report submitted & user blocked' : 'Report submitted to moderators');
    } finally {
      pendingChatReport = null;
      if (btn) { btn.disabled = false; btn.textContent = 'Submit Report'; }
    }
  }

  function fmtChatTime(iso) {
    if (!iso) return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  async function chatFetch(url, opts) {
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var t = ctrl ? setTimeout(function () { ctrl.abort(); }, 4500) : null;
    try {
      var merged = Object.assign({}, opts || {});
      if (ctrl) merged.signal = ctrl.signal;
      return await fetch(CHAT_SERVER_BASE + url, merged);
    } finally {
      if (t) clearTimeout(t);
    }
  }

  async function syncCommunityFromServer(forceScrollBottom) {
    try {
      var res = await chatFetch('/api/chat/community?topic=All');
      if (!res.ok) return;
      var data = await res.json();
      var me = getMyChatIdentity().deviceId;
      if (Array.isArray(data.messages)) {
        var prevLen = infoChatMessages.length;
        chatLiveCommunityLoaded = true;
        infoChatMessages = data.messages.map(function (m) {
          return {
            id: m.id,
            deviceId: m.deviceId,
            author: m.authorName || m.deviceId,
            topic: m.topic || 'General',
            text: m.text || '',
            time: fmtChatTime(m.createdAt),
            mine: !!me && m.deviceId === me
          };
        });
        try { localStorage.setItem(INFO_CHAT_KEY, JSON.stringify(infoChatMessages)); } catch (e) {}
        if (S.tab === 'info' && infoChatMode === 'community') {
          var maxCommId = infoChatMessages.reduce(function (mx, m) { return Math.max(mx, Number(m.id) || 0); }, 0);
          if (maxCommId > 0) markCommunitySeen(maxCommId);
          renderInfoChat(!forceScrollBottom && prevLen === infoChatMessages.length);
        }
      }
    } catch (e) {}
  }

  async function checkChatUnread() {
    try {
      var me = getMyChatIdentity().deviceId;
      var seen = loadChatSeen();
      var qs = '/api/chat/unread?me=' + encodeURIComponent(me || '') +
        '&commAfter=' + encodeURIComponent(seen.commId || 0) +
        '&dmAfter=' + encodeURIComponent(JSON.stringify(seen.dm || {}));
      var res = await chatFetch(qs);
      if (!res.ok) return;
      var data = await res.json();
      var peerMap = {};
      if (Array.isArray(data.dmByPeer)) {
        data.dmByPeer.forEach(function (p) {
          if (p && p.deviceId && !isChatUserBlocked(p.deviceId)) peerMap[p.deviceId] = p;
        });
      }
      var commU = Number(data.commUnread) || 0;
      if (S.tab === 'info' && infoChatMode === 'community') commU = 0;
      var dmTot = 0;
      Object.keys(peerMap).forEach(function (pid) {
        if (isViewingDmConversation(pid)) {
          delete peerMap[pid];
        } else {
          dmTot += (Number(peerMap[pid].count) || 0);
        }
      });
      chatUnreadState = {
        comm: commU,
        dmTotal: dmTot,
        dmByPeer: peerMap
      };
      renderChatBadges();
      if (S.tab === 'info' && infoChatMode === 'personal') {
        renderPersonalChat(true);
      }
    } catch (e) {}
  }

  function startChatUnreadMonitor() {
    if (chatUnreadTimer) return;
    checkChatUnread();
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && S.tab !== 'info') checkChatUnread();
    });
    chatUnreadTimer = setInterval(function () {
      if (document.hidden || S.tab === 'info') return;
      checkChatUnread();
    }, 15000);
  }

  async function syncMembersFromServer() {
    try {
      var me = getMyChatIdentity();
      if (!me.deviceId) return;
      var res = await chatFetch('/api/chat/members?me=' + encodeURIComponent(me.deviceId));
      if (!res.ok) return;
      var data = await res.json();
      if (Array.isArray(data.members) && data.members.length) {
        dmContacts = data.members.map(function (m) {
          return {
            id: m.deviceId,
            deviceId: m.deviceId,
            name: m.displayName || m.deviceId,
            role: 'Farm Member · ' + m.deviceId
          };
        });
        if (!dmContacts.some(function (c) { return c.id === activeDmPeerId; })) {
          activeDmPeerId = dmContacts[0].id;
        }
        if (S.tab === 'info' && infoChatMode === 'personal') renderPersonalChat();
      }
    } catch (e) {}
  }

  async function syncDmFromServer(peerDeviceId, forceScrollBottom) {
    try {
      var me = getMyChatIdentity().deviceId;
      if (!me || !peerDeviceId || !/^CRAB-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(peerDeviceId)) return;
      var res = await chatFetch('/api/chat/dm?me=' + encodeURIComponent(me) + '&peer=' + encodeURIComponent(peerDeviceId));
      if (!res.ok) return;
      var data = await res.json();
      if (Array.isArray(data.messages)) {
        var prevLen = (infoDmMessages[peerDeviceId] || []).length;
        infoDmMessages[peerDeviceId] = data.messages.map(function (m) {
          return {
            id: m.id,
            author: m.fromDeviceId === me ? 'You' : (m.fromName || m.fromDeviceId),
            text: m.text || '',
            time: fmtChatTime(m.createdAt),
            mine: m.fromDeviceId === me
          };
        });
        try { localStorage.setItem(INFO_DM_KEY, JSON.stringify(infoDmMessages)); } catch (e) {}
        if (isViewingDmConversation(peerDeviceId)) {
          var maxDmId = (infoDmMessages[peerDeviceId] || []).reduce(function (mx, m) { return Math.max(mx, Number(m.id) || 0); }, 0);
          if (maxDmId > 0) markDmSeen(peerDeviceId, maxDmId);
          renderPersonalChat(!forceScrollBottom && prevLen === infoDmMessages[peerDeviceId].length);
        }
      }
    } catch (e) {}
  }

  function startChatPolling() {
    stopChatPolling();
    syncChatNickUI();
    var me = getMyChatIdentity();
    if (me.deviceId && me.name) {
      pushChatProfile();
    }
    syncCommunityFromServer();
    syncMembersFromServer();
    if (activeDmPeerId) syncDmFromServer(activeDmPeerId);
    checkChatUnread();
    chatPollTimer = setInterval(function () {
      if (S.tab !== 'info' || document.hidden) return;
      checkChatUnread();
      if (infoChatMode === 'community') syncCommunityFromServer();
      else {
        syncMembersFromServer();
        if (activeDmPeerId) syncDmFromServer(activeDmPeerId);
      }
    }, 5000);
  }

  function stopChatPolling() {
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
  }

  function renderInfoChat(skipScrollOverride) {
    var feed = $('#info-chat-feed');
    if (!feed) return;
    feed.textContent = '';

    var list = infoChatMessages.filter(function (m) {
      if (isChatUserBlocked(m.deviceId)) return false;
      return infoChatFilter === 'All' || m.topic === infoChatFilter;
    });

    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '20px';
      empty.style.textAlign = 'center';
      empty.textContent = 'No messages in this topic yet. Start the discussion!';
      feed.appendChild(empty);
      return;
    }

    var unreadDividerEl = null;
    var hasCommAnchor = unreadAnchorCommId !== null;
    var commUnreadCount = hasCommAnchor
      ? list.filter(function (m) { return !m.mine && Number(m.id) > unreadAnchorCommId; }).length
      : 0;
    var commDividerInserted = false;

    list.forEach(function (m) {
      if (hasCommAnchor && commUnreadCount > 0 && !commDividerInserted && !m.mine && Number(m.id) > unreadAnchorCommId) {
        commDividerInserted = true;
        unreadDividerEl = document.createElement('div');
        unreadDividerEl.className = 'chat-unread-divider';
        var sepSpan = document.createElement('span');
        sepSpan.textContent = commUnreadCount + (commUnreadCount === 1 ? ' Unread Message' : ' Unread Messages');
        unreadDividerEl.appendChild(sepSpan);
        feed.appendChild(unreadDividerEl);
      }

      var msg = document.createElement('div');
      msg.className = 'info-chat-msg' + (m.mine ? ' mine' : '');

      var meta = document.createElement('div');
      meta.className = 'info-chat-msg-meta';

      var author = document.createElement('span');
      author.className = 'info-chat-author';
      author.textContent = m.author;

      var tag = document.createElement('span');
      tag.className = 'info-chat-topic-tag';
      tag.setAttribute('data-topic', m.topic || 'General');
      tag.textContent = m.topic;

      var time = document.createElement('span');
      time.textContent = m.time;

      meta.appendChild(author);
      meta.appendChild(tag);
      meta.appendChild(time);

      if (!m.mine) {
        var actWrap = document.createElement('span');
        actWrap.className = 'info-chat-msg-actions';

        var dmBtn = document.createElement('button');
        dmBtn.type = 'button';
        dmBtn.className = 'info-chat-dm-btn';
        dmBtn.textContent = '💬 Message';
        dmBtn.title = 'Send personal message to ' + m.author;
        dmBtn.addEventListener('click', function () {
          openPersonalChatWith(m.author, m.deviceId);
        });
        actWrap.appendChild(dmBtn);

        var repBtn = document.createElement('button');
        repBtn.type = 'button';
        repBtn.className = 'info-chat-act-btn';
        repBtn.textContent = '⚑ Report';
        repBtn.title = 'Report message';
        repBtn.addEventListener('click', function () {
          openReportChatModal({
            targetDeviceId: m.deviceId,
            targetName: m.author,
            messageId: m.id,
            messageType: 'community',
            messageText: m.text
          });
        });
        actWrap.appendChild(repBtn);

        if (m.deviceId) {
          var blkBtn = document.createElement('button');
          blkBtn.type = 'button';
          blkBtn.className = 'info-chat-act-btn danger';
          blkBtn.textContent = '⊘ Block';
          blkBtn.title = 'Block ' + m.author;
          blkBtn.addEventListener('click', function () {
            if (!confirm('Block ' + m.author + '? Messages from this user will be hidden.')) return;
            blockChatUser(m.deviceId, m.author);
            toast('Blocked ' + m.author);
          });
          actWrap.appendChild(blkBtn);
        }

        meta.appendChild(actWrap);
      }

      var text = document.createElement('div');
      text.className = 'info-chat-text';
      text.textContent = m.text;

      msg.appendChild(meta);
      msg.appendChild(text);
      feed.appendChild(msg);
    });

    if (S.tab === 'info' && infoChatMode === 'community') {
      if (unreadDividerEl && !unreadJumpedComm) {
        unreadJumpedComm = true;
        scrollChatToEl(feed, unreadDividerEl);
      } else if (!skipScrollOverride) {
        scrollChatToBottom(feed);
      }
    }
    renderPersonalChat(skipScrollOverride);
  }

  function renderPersonalChat(skipScrollOverride) {
    var contactsEl = $('#info-dm-contacts');
    var feedEl = $('#info-dm-feed');
    var peerNameEl = $('#info-dm-peer-name');
    var peerRoleEl = $('#info-dm-peer-role');
    if (!contactsEl || !feedEl) return;

    var visibleContacts = dmContacts.filter(function (c) { return !isChatUserBlocked(c.deviceId || c.id); });
    var activePeer = visibleContacts.find(function (c) { return c.id === activeDmPeerId; }) || visibleContacts[0] || null;
    if (activePeer) activeDmPeerId = activePeer.id;
    var dmRepBtn = $('#info-dm-report-btn');
    var dmBlkBtn = $('#info-dm-block-btn');
    if (dmRepBtn) dmRepBtn.hidden = !activePeer;
    if (dmBlkBtn) dmBlkBtn.hidden = !activePeer;
    if (!activePeer) {
      if (peerNameEl) peerNameEl.textContent = 'No members online yet';
      if (peerRoleEl) peerRoleEl.textContent = 'Other licensed users will appear here once they open Chat';
      contactsEl.textContent = '';
      var noC = document.createElement('div');
      noC.className = 'muted';
      noC.style.padding = '12px';
      noC.style.fontSize = '12.5px';
      noC.textContent = 'No other users yet.';
      contactsEl.appendChild(noC);
      feedEl.textContent = '';
      var noM = document.createElement('div');
      noM.className = 'muted';
      noM.style.padding = '20px';
      noM.style.textAlign = 'center';
      noM.textContent = 'No direct messages yet. Tap Message on a Community post or wait for other farmers to join.';
      feedEl.appendChild(noM);
      return;
    }
    if (peerNameEl) peerNameEl.textContent = activePeer.name;
    if (peerRoleEl) peerRoleEl.textContent = activePeer.role;

    // Ensure any unread sender not yet in dmContacts appears in the contact list
    Object.keys(chatUnreadState.dmByPeer || {}).forEach(function (pid) {
      var uInfo = chatUnreadState.dmByPeer[pid];
      if (!uInfo) return;
      if (!dmContacts.some(function (c) { return c.id === pid; })) {
        dmContacts.unshift({
          id: pid,
          deviceId: pid,
          name: uInfo.name || pid,
          role: 'Farm Member · ' + pid
        });
      }
    });

    var sortedContacts = visibleContacts.slice().sort(function (a, b) {
      var ua = (chatUnreadState.dmByPeer && chatUnreadState.dmByPeer[a.id]) ? chatUnreadState.dmByPeer[a.id].count : 0;
      var ub = (chatUnreadState.dmByPeer && chatUnreadState.dmByPeer[b.id]) ? chatUnreadState.dmByPeer[b.id].count : 0;
      if (ub !== ua) return ub - ua;
      return 0;
    });

    contactsEl.textContent = '';
    sortedContacts.forEach(function (c) {
      var thread = infoDmMessages[c.id] || [];
      var lastMsg = thread.length ? thread[thread.length - 1].text : 'No messages yet';
      var unreadCount = (chatUnreadState.dmByPeer && chatUnreadState.dmByPeer[c.id]) ? (chatUnreadState.dmByPeer[c.id].count || 0) : 0;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'info-dm-contact' + (c.id === activeDmPeerId ? ' active' : '');

      var av = document.createElement('span');
      av.className = 'dm-avatar';
      av.textContent = (c.name || '?').trim().charAt(0).toUpperCase();

      var body = document.createElement('span');
      body.className = 'dm-contact-body';

      var topRow = document.createElement('span');
      topRow.className = 'info-dm-contact-top';

      var nm = document.createElement('span');
      nm.className = 'info-dm-contact-name';
      nm.textContent = c.name;
      topRow.appendChild(nm);

      if (unreadCount > 0) {
        var uBadge = document.createElement('span');
        uBadge.className = 'dm-unread-badge';
        uBadge.textContent = fmtUnreadBadge(unreadCount);
        topRow.appendChild(uBadge);
      }

      var sub = document.createElement('span');
      sub.className = 'info-dm-contact-sub';
      sub.textContent = lastMsg;

      body.appendChild(topRow);
      body.appendChild(sub);

      var chev = document.createElement('span');
      chev.className = 'dm-contact-chev';
      chev.setAttribute('aria-hidden', 'true');
      chev.textContent = '›';

      btn.appendChild(av);
      btn.appendChild(body);
      btn.appendChild(chev);
      btn.addEventListener('click', function () {
        unreadAnchorDmByPeer = {};
        unreadJumpedDm = {};
        captureDmUnreadAnchor(c.id);
        activeDmPeerId = c.id;
        setDmMobileScreen('chat');
        renderPersonalChat();
        syncDmFromServer(c.id);
      });
      contactsEl.appendChild(btn);
    });

    feedEl.textContent = '';
    var msgs = infoDmMessages[activeDmPeerId] || [];
    if (!msgs.length) {
      var empty = document.createElement('div');
      empty.className = 'muted';
      empty.style.padding = '20px';
      empty.style.textAlign = 'center';
      empty.textContent = 'Start a private conversation with ' + activePeer.name + '.';
      feedEl.appendChild(empty);
      return;
    }

    var dmDividerEl = null;
    var dmAnchor = (activeDmPeerId && unreadAnchorDmByPeer[activeDmPeerId] !== undefined)
      ? unreadAnchorDmByPeer[activeDmPeerId]
      : null;
    var dmUnreadCount = (dmAnchor !== null)
      ? msgs.filter(function (m) { return !m.mine && Number(m.id) > dmAnchor; }).length
      : 0;
    var dmDividerInserted = false;

    msgs.forEach(function (m) {
      if (dmAnchor !== null && dmUnreadCount > 0 && !dmDividerInserted && !m.mine && Number(m.id) > dmAnchor) {
        dmDividerInserted = true;
        dmDividerEl = document.createElement('div');
        dmDividerEl.className = 'chat-unread-divider';
        var dmSepSpan = document.createElement('span');
        dmSepSpan.textContent = dmUnreadCount + (dmUnreadCount === 1 ? ' Unread Message' : ' Unread Messages');
        dmDividerEl.appendChild(dmSepSpan);
        feedEl.appendChild(dmDividerEl);
      }

      var msg = document.createElement('div');
      msg.className = 'info-chat-msg' + (m.mine ? ' mine' : '');

      var meta = document.createElement('div');
      meta.className = 'info-chat-msg-meta';
      var author = document.createElement('span');
      author.className = 'info-chat-author';
      author.textContent = m.author;
      var time = document.createElement('span');
      time.textContent = m.time;
      meta.appendChild(author);
      meta.appendChild(time);
      if (!m.mine && activePeer) {
        var dmMsgRep = document.createElement('button');
        dmMsgRep.type = 'button';
        dmMsgRep.className = 'info-chat-act-btn';
        dmMsgRep.style.marginLeft = 'auto';
        dmMsgRep.textContent = '⚑ Report';
        dmMsgRep.addEventListener('click', function () {
          openReportChatModal({
            targetDeviceId: activePeer.deviceId || activePeer.id,
            targetName: activePeer.name,
            messageId: m.id,
            messageType: 'dm',
            messageText: m.text
          });
        });
        meta.appendChild(dmMsgRep);
      }

      var text = document.createElement('div');
      text.className = 'info-chat-text';
      text.textContent = m.text;

      msg.appendChild(meta);
      msg.appendChild(text);
      feedEl.appendChild(msg);
    });
    if (isViewingDmConversation(activeDmPeerId)) {
      if (dmDividerEl && activeDmPeerId && !unreadJumpedDm[activeDmPeerId]) {
        unreadJumpedDm[activeDmPeerId] = true;
        scrollChatToEl(feedEl, dmDividerEl);
      } else if (!skipScrollOverride) {
        scrollChatToBottom(feedEl);
      }
    }
  }

  function switchInfoChatMode(mode, dmScreen) {
    infoChatMode = mode || 'community';
    var modeBtns = document.querySelectorAll('#info-mode-tabs .chip');
    var commPanel = $('#info-panel-community');
    var dmPanel = $('#info-panel-personal');
    modeBtns.forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-chat-mode') === infoChatMode ? 'true' : 'false');
    });
    if (commPanel) commPanel.hidden = (infoChatMode !== 'community');
    if (dmPanel) dmPanel.hidden = (infoChatMode !== 'personal');
    if (infoChatMode === 'community') {
      unreadAnchorDmByPeer = {};
      unreadJumpedDm = {};
      captureCommUnreadAnchor();
      if (infoChatMessages.length) {
        var maxCommId = infoChatMessages.reduce(function (mx, m) { return Math.max(mx, Number(m.id) || 0); }, 0);
        if (maxCommId > 0) markCommunitySeen(maxCommId);
      }
    } else if (infoChatMode === 'personal') {
      unreadAnchorCommId = null;
      unreadJumpedComm = false;
      setDmMobileScreen(dmScreen || 'list');
      if (isViewingDmConversation(activeDmPeerId)) {
        captureDmUnreadAnchor(activeDmPeerId);
        if ((infoDmMessages[activeDmPeerId] || []).length) {
          var maxDmId = infoDmMessages[activeDmPeerId].reduce(function (mx, m) { return Math.max(mx, Number(m.id) || 0); }, 0);
          if (maxDmId > 0) markDmSeen(activeDmPeerId, maxDmId);
        }
      }
    }
  }

  function openPersonalChatWith(authorName, peerDeviceId) {
    var lookupId = peerDeviceId || ('peer-' + authorName.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    var existing = dmContacts.find(function (c) { return c.id === lookupId || c.name === authorName; });
    if (!existing) {
      existing = {
        id: lookupId,
        deviceId: peerDeviceId || null,
        name: authorName,
        role: peerDeviceId ? ('Farm Member · ' + peerDeviceId) : 'Community Member'
      };
      dmContacts.unshift(existing);
    }
    activeDmPeerId = existing.id;
    captureDmUnreadAnchor(existing.id);
    switchInfoChatMode('personal', 'chat');
    renderPersonalChat();
    if (peerDeviceId) syncDmFromServer(peerDeviceId);
    var dmInput = $('#info-dm-input');
    if (dmInput) dmInput.focus();
  }

  function initInfoChat() {
    syncChatNickUI();
    syncBlockedChatBadge();
    if ($('#chat-blocked-btn')) {
      $('#chat-blocked-btn').addEventListener('click', openBlockedUsersModal);
    }
    if ($('#chat-blk-close')) {
      $('#chat-blk-close').addEventListener('click', function () {
        if ($('#chat-blocked-modal')) $('#chat-blocked-modal').hidden = true;
      });
    }
    if ($('#chat-rep-cancel')) {
      $('#chat-rep-cancel').addEventListener('click', function () {
        if ($('#chat-report-modal')) $('#chat-report-modal').hidden = true;
      });
    }
    if ($('#chat-rep-submit')) {
      $('#chat-rep-submit').addEventListener('click', submitChatReport);
    }
    document.querySelectorAll('#chat-rep-chips button[data-rep-reason]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectedChatRepReason = btn.getAttribute('data-rep-reason') || 'Spam or promotion';
        document.querySelectorAll('#chat-rep-chips button[data-rep-reason]').forEach(function (b) {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
      });
    });
    if ($('#info-dm-report-btn')) {
      $('#info-dm-report-btn').addEventListener('click', function () {
        var peer = dmContacts.find(function (c) { return c.id === activeDmPeerId; });
        if (!peer) return;
        openReportChatModal({
          targetDeviceId: peer.deviceId || peer.id,
          targetName: peer.name,
          messageId: null,
          messageType: 'dm',
          messageText: ''
        });
      });
    }
    if ($('#info-dm-block-btn')) {
      $('#info-dm-block-btn').addEventListener('click', function () {
        var peer = dmContacts.find(function (c) { return c.id === activeDmPeerId; });
        if (!peer) return;
        if (!confirm('Block ' + peer.name + '? All messages from this user will be hidden.')) return;
        blockChatUser(peer.deviceId || peer.id, peer.name);
        toast('Blocked ' + peer.name);
      });
    }
    var nickForm = $('#chat-nick-form');
    var nickInput = $('#chat-nick-input');
    var nickErr = $('#chat-nick-err');
    var nickCancel = $('#chat-nick-cancel');
    var nickEdit1 = $('#chat-nick-edit-btn');
    var nickEdit2 = $('#chat-dm-nick-edit-btn');
    var nickEdit3 = $('#chat-dm-list-nick-btn');
    var dmBackBtn = $('#info-dm-back');
    var nickModal = $('#chat-nick-modal');

    if (nickEdit1) nickEdit1.addEventListener('click', function () { openChatNickModal(); });
    if (nickEdit2) nickEdit2.addEventListener('click', function () { openChatNickModal(); });
    if (nickEdit3) nickEdit3.addEventListener('click', function () { openChatNickModal(); });
    if (dmBackBtn) {
      dmBackBtn.addEventListener('click', function () {
        unreadAnchorDmByPeer = {};
        unreadJumpedDm = {};
        setDmMobileScreen('list');
        renderPersonalChat();
        checkChatUnread();
      });
    }
    if (nickCancel) {
      nickCancel.addEventListener('click', function () {
        if (nickModal) nickModal.hidden = true;
      });
    }
    var nickSave = $('#chat-nick-save');
    if (nickForm && nickInput) {
      nickForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var cleaned = cleanChatNickname(nickInput.value);
        if (!cleaned) {
          if (nickErr) {
            nickErr.textContent = 'Please enter a nickname (2–24 characters).';
            nickErr.hidden = false;
          }
          nickInput.focus();
          return;
        }
        var me = getMyChatIdentity();
        if (!me.deviceId) {
          if (nickErr) {
            nickErr.textContent = 'Active device license required before setting a chat nickname.';
            nickErr.hidden = false;
          }
          return;
        }
        if (nickErr) { nickErr.hidden = true; nickErr.textContent = ''; }
        if (nickSave) { nickSave.disabled = true; nickSave.textContent = 'Checking...'; }
        try {
          var res = await chatFetch('/api/chat/profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: me.deviceId, displayName: cleaned })
          });
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            if (nickErr) {
              nickErr.textContent = data.error || 'Could not save nickname.';
              nickErr.hidden = false;
            }
            nickInput.focus();
            return;
          }
          try { localStorage.setItem(INFO_NICK_KEY, cleaned); } catch (err) {}
          syncChatNickUI();
          if (nickModal) nickModal.hidden = true;
          toast('Nickname saved: ' + cleaned);
        } catch (err) {
          if (nickErr) {
            nickErr.textContent = 'Connect to the internet to check & save your nickname.';
            nickErr.hidden = false;
          }
        } finally {
          if (nickSave) { nickSave.disabled = false; nickSave.textContent = 'Save & Continue'; }
        }
      });
    }

    var modeBtns = document.querySelectorAll('#info-mode-tabs .chip');

    modeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchInfoChatMode(btn.getAttribute('data-chat-mode') || 'community');
        renderInfoChat();
      });
    });

    var dmForm = $('#info-dm-form');
    var dmInput = $('#info-dm-input');
    if (dmForm && dmInput) {
      dmForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var txt = (dmInput.value || '').trim();
        if (!txt) return;
        var me = getMyChatIdentity();
        if (!me.name) {
          openChatNickModal();
          return;
        }
        var peerId = activeDmPeerId;
        if (!me.deviceId || !/^CRAB-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(peerId)) {
          toast('Select a farm member to message');
          return;
        }
        dmInput.value = '';

        try {
          var res = await chatFetch('/api/chat/dm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fromDeviceId: me.deviceId,
              toDeviceId: peerId,
              fromName: me.name,
              text: txt
            })
          });
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            toast(data.error || 'Could not send message');
            return;
          }
          await syncDmFromServer(peerId, true);
        } catch (err) {
          toast('Offline — could not send message');
        }
      });
    }
    var filters = document.querySelectorAll('#info-chat-filters .chip');
    filters.forEach(function (btn) {
      btn.addEventListener('click', function () {
        infoChatFilter = btn.getAttribute('data-topic') || 'All';
        filters.forEach(function (b) {
          b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
        });
        renderInfoChat();
      });
    });

    var form = $('#info-chat-form');
    var input = $('#info-chat-input');
    var topicSel = $('#info-chat-topic');
    if (topicSel) syncCustomSelect(topicSel, { compact: true, openUp: true });
    if (form && input) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        var txt = (input.value || '').trim();
        if (!txt) return;
        var topic = topicSel ? topicSel.value : 'General';
        var me = getMyChatIdentity();
        if (!me.name) {
          openChatNickModal();
          return;
        }
        input.value = '';

        try {
          var res = await chatFetch('/api/chat/community', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              deviceId: me.deviceId,
              authorName: me.name,
              topic: topic,
              text: txt
            })
          });
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            toast(data.error || 'Could not post message');
            return;
          }
          await syncCommunityFromServer(true);
        } catch (err) {
          toast('Offline — connect to internet to post in Community Chat');
        }
      });
    }
  }

  function initThemeToggle() {
    var THEME_KEY = 'crab_theme';
    var lightBtn = $('#s-theme-light');
    var darkBtn = $('#s-theme-dark');

    function applyTheme(isNight) {
      document.body.classList.toggle('theme-night', isNight);
      if (lightBtn) lightBtn.setAttribute('aria-pressed', isNight ? 'false' : 'true');
      if (darkBtn) darkBtn.setAttribute('aria-pressed', isNight ? 'true' : 'false');
    }

    var saved = false;
    try { saved = localStorage.getItem(THEME_KEY) === 'night'; } catch (e) {}
    applyTheme(saved);

    if (lightBtn) {
      lightBtn.addEventListener('click', function () {
        applyTheme(false);
        try { localStorage.setItem(THEME_KEY, 'day'); } catch (e) {}
      });
    }
    if (darkBtn) {
      darkBtn.addEventListener('click', function () {
        applyTheme(true);
        try { localStorage.setItem(THEME_KEY, 'night'); } catch (e) {}
      });
    }
  }

  /* ---------- 5. SETTINGS & USER MODALS ---------- */
  function syncSettingsLogoPreview(url) {
    var prev = $('#s-logo-preview');
    var clr = $('#s-logo-clear');
    if (!prev || !clr) return;
    if (url) {
      prev.src = url;
      prev.hidden = false;
      clr.hidden = false;
    } else {
      prev.removeAttribute('src');
      prev.hidden = true;
      clr.hidden = true;
    }
  }

  var draftBoxFormatMode = 'same_prefix';

  function refreshBoxFormatPreview() {
    var cnt = Math.max(1, Math.min(1000, parseInt($('#s-count') && $('#s-count').value, 10) || (S.settings.box_count || 40)));
    var fmtRaw = $('#s-box-format') ? $('#s-box-format').value : '';
    var gSize = Math.max(1, Math.min(500, parseInt($('#s-box-group-size') && $('#s-box-group-size').value, 10) || 50));
    var parsed = parseBoxFormat(fmtRaw);
    var hasFmt = !!parsed;
    var hasPrefix = !!(parsed && parsed.prefix);

    if ($('#s-box-style-wrap')) $('#s-box-style-wrap').hidden = !hasFmt;
    if ($('#s-box-group-wrap')) $('#s-box-group-wrap').hidden = !(hasPrefix && draftBoxFormatMode === 'per_group');
    if ($('#s-fmt-same')) $('#s-fmt-same').setAttribute('aria-pressed', draftBoxFormatMode === 'same_prefix' ? 'true' : 'false');
    if ($('#s-fmt-group')) $('#s-fmt-group').setAttribute('aria-pressed', draftBoxFormatMode === 'per_group' ? 'true' : 'false');

    var sameCfg = { box_format: fmtRaw, box_format_mode: 'same_prefix', box_group_size: gSize };
    var grpCfg = { box_format: fmtRaw, box_format_mode: 'per_group', box_group_size: gSize };
    var curCfg = { box_format: fmtRaw, box_format_mode: draftBoxFormatMode, box_group_size: gSize };

    if ($('#s-fmt-same-sub')) {
      $('#s-fmt-same-sub').textContent = fmtBoxNo(1, sameCfg) + ', ' + fmtBoxNo(2, sameCfg) + ' … ' + fmtBoxNo(cnt, sameCfg);
    }
    if ($('#s-fmt-group-sub')) {
      var gEnd = Math.min(gSize, cnt);
      $('#s-fmt-group-sub').textContent = fmtBoxNo(1, grpCfg) + '–' + fmtBoxNo(gEnd, grpCfg) +
        (cnt > gSize ? ', ' + fmtBoxNo(gSize + 1, grpCfg) + '…' : '');
    }

    var samples = [1, 2, 3];
    if (cnt > gSize) samples.push(gSize, gSize + 1);
    if (cnt > 10) samples.push(cnt);
    var seen = {}, out = [];
    samples.forEach(function (n) {
      if (n <= cnt && !seen[n]) {
        seen[n] = true;
        out.push(fmtBoxNo(n, curCfg));
      }
    });
    if ($('#s-box-preview')) $('#s-box-preview').textContent = out.join(', ');
  }

  function openSettingsModal() {
    $('#s-count').value = S.settings.box_count || 40;
    draftBoxFormatMode = S.settings.box_format_mode === 'per_group' ? 'per_group' : 'same_prefix';
    if ($('#s-box-format')) $('#s-box-format').value = S.settings.box_format || '';
    if ($('#s-box-group-size')) $('#s-box-group-size').value = S.settings.box_group_size || 50;
    refreshBoxFormatPreview();
    S.draftLogoUrl = S.settings.logo_url || '';
    syncSettingsLogoPreview(S.draftLogoUrl);
    if ($('#s-logo-file')) $('#s-logo-file').value = '';
    if ($('#s-lic-info') && window.CrabLicense) {
      window.CrabLicense.checkStatus().then(function (st) {
        var el = $('#s-lic-info');
        if (!el) return;
        if (st.valid && st.payload) {
          el.textContent = 'Device: ' + window.CrabLicense.getDeviceId() + ' · Valid until ' + fmtDate((st.payload.e || '').slice(0, 10));
        } else {
          el.textContent = 'Device: ' + window.CrabLicense.getDeviceId() + ' · ' + (st.reason || 'Inactive');
        }
      });
    }
    if (typeof renderCloudSyncSettings === 'function') renderCloudSyncSettings();
    $('#settings').hidden = false;
  }

  async function saveSettings() {
    var count = parseInt($('#s-count').value, 10);
    if (isNaN(count) || count < 1 || count > 1000) {
      toast('Enter box count from 1 to 1000.');
      $('#s-count').focus(); return;
    }

    var boxFmt = $('#s-box-format') ? $('#s-box-format').value.trim().slice(0, 10) : '';
    var grpSize = parseInt($('#s-box-group-size') && $('#s-box-group-size').value, 10);
    if (isNaN(grpSize) || grpSize < 1 || grpSize > 500) grpSize = 50;

    if ($('#s-server-url')) {
      window.CrabApi.setServerUrl($('#s-server-url').value);
    }

    try {
      var updated = await window.CrabApi.updateSettings({
        app_title: 'Crab Farm',
        farm_name: '',
        logo_url: S.draftLogoUrl || '',
        box_count: count,
        box_format: boxFmt,
        box_format_mode: draftBoxFormatMode,
        box_group_size: grpSize,
        temp_min: S.settings.temp_min !== undefined ? S.settings.temp_min : 26,
        temp_max: S.settings.temp_max !== undefined ? S.settings.temp_max : 32,
        ph_min: S.settings.ph_min !== undefined ? S.settings.ph_min : 7.5,
        ph_max: S.settings.ph_max !== undefined ? S.settings.ph_max : 8.5
      });
      S.settings = updated;
      S.boxRangeIdx = 0;
      $('#settings').hidden = true;
      renderAll();
      toast('Settings saved');
    } catch (err) {
      toast('Could not save settings: ' + err.message);
    }
  }

  async function showMainApp() {
    $('#main-app').hidden = false;
    renderAll();
    await loadData();
    renderAll();
    route();
    startChatUnreadMonitor();
    if (typeof startCloudSyncLoop === 'function') startCloudSyncLoop();
  }

  /* ---------- CSV Export Client Trigger ---------- */
  function triggerExport(type) {
    window.location.href = '/api/export/' + type;
  }

  /* ---------- Global Routing and Render ---------- */

  /* ---------- Dashboard View (Charts & Mortality Analytics) ---------- */
  function dashEsc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function dashCutoffYmd(range) {
    if (!range || range === 'all') return '';
    var days = range === '7d' ? 6 : (range === '30d' ? 29 : 182);
    return ymdOf(new Date(Date.now() - days * 864e5));
  }

  function dashFmtShortMoney(v) {
    var abs = Math.abs(v || 0);
    var sign = v < 0 ? '-' : '';
    if (abs >= 100000) return sign + '₹' + (abs / 100000).toFixed(1).replace(/\.0$/, '') + 'L';
    if (abs >= 1000) return sign + '₹' + (abs / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return sign + '₹' + Math.round(abs);
  }

  function dashBucketLabel(key, byMonth) {
    if (!key) return '';
    if (byMonth) {
      var p = key.split('-').map(Number);
      if (p.length >= 2 && !isNaN(p[0])) {
        return new Date(p[0], p[1] - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
      }
      return key;
    }
    var d = key.split('-').map(Number);
    if (d.length >= 3 && !isNaN(d[0])) {
      return new Date(d[0], d[1] - 1, d[2]).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    }
    return key;
  }

  function dashShouldUseMonthly(dates, range) {
    if (range === '7d' || range === '30d') return false;
    var months = {};
    dates.forEach(function (d) { if (d) months[String(d).slice(0, 7)] = true; });
    return Object.keys(months).length > 1;
  }

  function renderDashboard() {
    var range = S.dashRange || 'all';
    var cutoff = dashCutoffYmd(range);

    document.querySelectorAll('#dash-range-chips button[data-dash-range]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-dash-range') === range ? 'true' : 'false');
    });

    var filteredProfits = (S.profits || []).filter(function (r) {
      var d = String(r.harvest_date || '').slice(0, 10);
      return !cutoff || (d && d >= cutoff);
    });

    var filteredHarvests = (S.harvests || []).filter(function (h) {
      var d = String(h.harvest_date || '').slice(0, 10);
      return !cutoff || (d && d >= cutoff);
    });

    var filteredDead = (S.deadLogs || []).filter(function (dl) {
      var d = String(dl.dead_date || dl.stock_date || '').slice(0, 10);
      return !cutoff || !d || d >= cutoff;
    }).slice().sort(function (a, b) {
      return String(b.dead_date || '').localeCompare(String(a.dead_date || '')) || ((b.id || 0) - (a.id || 0));
    });

    var filteredInv = (S.inventory || []).filter(function (c) {
      var d = String(c.date || '').slice(0, 10);
      return !cutoff || !d || d >= cutoff;
    });

    var totalRev = 0, totalCost = 0, totalProfit = 0;
    filteredProfits.forEach(function (r) {
      var sp = r.selling_price || 0;
      var bp = r.buying_price || 0;
      var pr = (r.profit !== null && r.profit !== undefined) ? r.profit : (sp - bp);
      totalRev += sp;
      totalCost += bp;
      totalProfit += pr;
    });

    var deadCount = filteredDead.length;
    var deadLoss = 0;
    filteredDead.forEach(function (dl) {
      if (typeof dl.cost === 'number' && !isNaN(dl.cost)) deadLoss += dl.cost;
    });

    var activeInBoxes = Object.keys(S.boxes || {}).filter(function (k) {
      var b = S.boxes[k];
      return b && b.status !== 'empty' && b.status !== 'dead';
    }).length;
    var inStockCount = (S.inventory || []).filter(function (c) { return c.status === 'stock'; }).length;
    var survivedPool = activeInBoxes + inStockCount + filteredProfits.length;
    var totalOutcome = survivedPool + deadCount;
    var survivalPct = totalOutcome > 0 ? Math.round((survivedPool / totalOutcome) * 100) : 100;
    var survivalStr = totalOutcome > 0 ? (survivalPct + '%') : '–';
    var marginSub = totalRev > 0 ? (Math.round((totalProfit / totalRev) * 100) + '% margin') : '';

    strip('#dash-stats', [
      ['Revenue', fmtMoney(totalRev), ''],
      ['Net profit', fmtMoney(totalProfit), marginSub],
      ['Dead crabs', deadCount, ''],
      ['Mortality loss', fmtMoney(deadLoss), ''],
      ['Survival rate', survivalStr, '']
    ]);

    var dMob = $('#dash-stats-mob');
    if (dMob) {
      dMob.innerHTML =
        '<div class="msc-grid">' +
          '<div class="msc-m"><span class="mv">' + dashEsc(fmtMoney(totalRev)) + '</span><span class="mk">Revenue</span></div>' +
          '<div class="msc-m"><span class="mv">' + dashEsc(fmtMoney(totalProfit)) + '</span><span class="mk">Net profit</span></div>' +
          '<div class="msc-m"><span class="mv">' + deadCount + '</span><span class="mk">Dead crabs</span></div>' +
        '</div>' +
        '<div class="msc-foot">' +
          '<span>Mortality loss <strong>' + dashEsc(fmtMoney(deadLoss)) + '</strong></span>' +
          '<span>Survival <strong>' + dashEsc(survivalStr) + '</strong></span>' +
        '</div>';
    }

    var revSub = $('#dash-rev-sub');
    if (revSub) {
      revSub.textContent = filteredProfits.length
        ? (filteredProfits.length + ' harvested crab' + (filteredProfits.length === 1 ? '' : 's') + ' · Cost ' + fmtMoney(totalCost))
        : 'Harvest sales vs. crab cost';
    }

    // 1. Revenue, Cost & Net Profit Grouped Bar Chart (Pure SVG with exact ₹ labels & Zoom)
    var revBox = $('#dash-rev-chart');
    var revDetail = $('#dash-rev-detail');
    if (revBox) {
      var revDates = filteredProfits.map(function (r) { return String(r.harvest_date || '').slice(0, 10); }).filter(Boolean);
      var useMonthlyRev = dashShouldUseMonthly(revDates, range);
      var revBucketsMap = {};
      filteredProfits.forEach(function (r) {
        var d = String(r.harvest_date || '').slice(0, 10);
        if (!d) return;
        var k = useMonthlyRev ? d.slice(0, 7) : d;
        if (!revBucketsMap[k]) revBucketsMap[k] = { key: k, rev: 0, cost: 0, profit: 0 };
        var sp = r.selling_price || 0;
        var bp = r.buying_price || 0;
        var pr = (r.profit !== null && r.profit !== undefined) ? r.profit : (sp - bp);
        revBucketsMap[k].rev += sp;
        revBucketsMap[k].cost += bp;
        revBucketsMap[k].profit += pr;
      });
      var zoom = Number(S.dashRevZoom) || 1;
      var revSeries = Object.keys(revBucketsMap).sort().slice(zoom > 1 ? -16 : -10).map(function (k) { return revBucketsMap[k]; });

      document.querySelectorAll('#dash-rev-zoom button[data-zoom]').forEach(function (zb) {
        var zv = parseFloat(zb.getAttribute('data-zoom'));
        zb.classList.toggle('active', Math.abs(zv - zoom) < 0.01);
      });

      if (!revSeries.length) {
        revBox.innerHTML = '<div class="dash-empty">No harvest revenue data recorded in this period yet.</div>';
        if (revDetail) revDetail.hidden = true;
      } else {
        var maxVal = 1;
        revSeries.forEach(function (b) {
          maxVal = Math.max(maxVal, b.rev, b.cost, Math.abs(b.profit));
        });
        var stepPerGroup = Math.round(112 * zoom);
        var svgW = Math.max(Math.round(520 * zoom), revSeries.length * stepPerGroup + 76);
        var svgH = Math.round(240 + (zoom - 1) * 32);
        var padL = 56, padR = 26, padT = 54, padB = 34;
        var plotW = svgW - padL - padR;
        var plotH = svgH - padT - padB;
        var baseY = padT + plotH;
        var groupW = plotW / revSeries.length;
        var barGap = Math.max(6, Math.round(8 * zoom));
        var barW = Math.min(34, Math.max(12, Math.floor((groupW - barGap * 3) / 3)));
        var lblFont = zoom >= 2 ? 11 : 10;

        if (!S.dashRevSel || !revSeries.some(function (b) { return b.key === S.dashRevSel; })) {
          S.dashRevSel = revSeries[revSeries.length - 1].key;
        }

        var svgParts = ['<svg width="' + svgW + '" height="' + svgH + '" viewBox="0 0 ' + svgW + ' ' + svgH + '" style="width:' + svgW + 'px;height:' + svgH + 'px" role="img" aria-label="Revenue cost and net profit chart">'];
        [0, 0.5, 1].forEach(function (t) {
          var y = Math.round((baseY - t * plotH) * 10) / 10;
          var tickVal = maxVal * t;
          svgParts.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (svgW - padR) + '" y2="' + y + '" stroke="rgba(148,163,184,0.28)" stroke-dasharray="' + (t === 0 ? '' : '3 3') + '"/>');
          svgParts.push('<text x="' + (padL - 6) + '" y="' + (y + 3) + '" text-anchor="end" font-size="10" fill="#64748b">' + dashEsc(dashFmtShortMoney(tickVal)) + '</text>');
        });

        revSeries.forEach(function (b, idx) {
          var gx = padL + idx * groupW;
          var cx = gx + groupW / 2;
          var isSel = S.dashRevSel === b.key;
          if (isSel) {
            svgParts.push('<rect x="' + Math.round(gx + 4) + '" y="' + (padT - 8) + '" width="' + Math.round(groupW - 8) + '" height="' + (plotH + 10) + '" rx="8" fill="rgba(2,132,199,0.08)" stroke="rgba(2,132,199,0.28)"/>');
          }
          var vals = [
            { val: b.rev, clr: '#0284c7', lbl: 'Revenue', txtClr: '#0369a1' },
            { val: b.cost, clr: '#94a3b8', lbl: 'Cost', txtClr: '#64748b' },
            { val: Math.max(0, b.profit), clr: b.profit >= 0 ? '#16a34a' : '#ef4444', lbl: 'Profit', raw: b.profit, txtClr: b.profit >= 0 ? '#15803d' : '#dc2626' }
          ];
          var totalBarsW = barW * 3 + barGap * 2;
          var startX = cx - totalBarsW / 2;
          vals.forEach(function (item, j) {
            var h = item.val > 0 ? Math.max(3, Math.round((item.val / maxVal) * plotH)) : 0;
            var x = Math.round(startX + j * (barW + barGap));
            var y = baseY - h;
            var exactVal = item.raw !== undefined ? item.raw : item.val;
            var exactTxt = (exactVal < 0 ? '-' : '') + fmtMoney(Math.abs(exactVal));
            if (h > 0) {
              svgParts.push(
                '<rect x="' + x + '" y="' + y + '" width="' + barW + '" height="' + h + '" rx="3" fill="' + item.clr + '">' +
                  '<title>' + dashEsc(dashBucketLabel(b.key, useMonthlyRev) + ' ' + item.lbl + ': ' + exactTxt) + '</title>' +
                '</rect>'
              );
            }
            var lx = Math.round(x + barW / 2);
            var ly = Math.max(14, y - 5);
            svgParts.push(
              '<text x="' + lx + '" y="' + ly + '" text-anchor="start" font-size="' + lblFont + '" font-weight="700" fill="' + item.txtClr + '" transform="rotate(-35 ' + lx + ' ' + ly + ')">' +
                dashEsc(exactTxt) +
              '</text>'
            );
          });
          svgParts.push('<text x="' + Math.round(cx) + '" y="' + (baseY + 18) + '" text-anchor="middle" font-size="10.5" font-weight="' + (isSel ? '700' : '500') + '" fill="' + (isSel ? '#0284c7' : '#64748b') + '">' + dashEsc(dashBucketLabel(b.key, useMonthlyRev)) + '</text>');
          svgParts.push('<rect class="dash-rev-hit" data-bucket="' + dashEsc(b.key) + '" x="' + Math.round(gx) + '" y="' + padT + '" width="' + Math.round(groupW) + '" height="' + (plotH + 24) + '" fill="transparent" style="cursor:pointer"/>');
        });
        svgParts.push('</svg>');
        revBox.innerHTML = svgParts.join('');

        revBox.querySelectorAll('.dash-rev-hit').forEach(function (hit) {
          hit.addEventListener('click', function () {
            S.dashRevSel = hit.getAttribute('data-bucket');
            renderDashboard();
          });
        });

        var selB = revSeries.find(function (b) { return b.key === S.dashRevSel; });
        if (revDetail && selB) {
          revDetail.hidden = false;
          var pStr = (selB.profit < 0 ? '-' : '') + fmtMoney(Math.abs(selB.profit));
          revDetail.innerHTML =
            '<strong>' + dashEsc(dashBucketLabel(selB.key, useMonthlyRev)) + ':</strong>' +
            '<span style="color:#0284c7">Revenue <strong>' + dashEsc(fmtMoney(selB.rev)) + '</strong></span>' +
            '<span style="color:#64748b">Cost <strong>' + dashEsc(fmtMoney(selB.cost)) + '</strong></span>' +
            '<span style="color:' + (selB.profit >= 0 ? '#16a34a' : '#dc2626') + '">Profit <strong>' + dashEsc(pStr) + '</strong></span>';
        }
      }
    }

    // 2. Dead Crabs Subtitle, Survival Donut Ring, Trend Bars & Records List
    var deadSub = $('#dash-dead-sub');
    if (deadSub) {
      deadSub.textContent = deadCount
        ? (deadCount + ' dead crab' + (deadCount === 1 ? '' : 's') + ' · ' + fmtMoney(deadLoss) + ' mortality loss (kept permanently)')
        : 'Permanent mortality history (kept even after clearing boxes)';
    }

    var donutBox = $('#dash-survival-donut');
    if (donutBox) {
      var r = 42;
      var circ = 2 * Math.PI * r;
      var deadFrac = totalOutcome > 0 ? (deadCount / totalOutcome) : 0;
      var deadArc = Math.round(deadFrac * circ * 10) / 10;
      donutBox.innerHTML =
        '<svg width="120" height="120" viewBox="0 0 120 120" role="img" aria-label="Crab survival rate">' +
          '<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="#16a34a" stroke-width="14"/>' +
          (deadArc > 0 ? '<circle cx="60" cy="60" r="' + r + '" fill="none" stroke="#ef4444" stroke-width="14" stroke-dasharray="' + deadArc + ' ' + circ.toFixed(1) + '" transform="rotate(-90 60 60)"/>' : '') +
          '<text x="60" y="57" text-anchor="middle" font-size="20" font-weight="800" fill="currentColor">' + dashEsc(survivalStr) + '</text>' +
          '<text x="60" y="73" text-anchor="middle" font-size="10.5" fill="#64748b">Survival</text>' +
        '</svg>' +
        '<div class="dash-donut-legend">' +
          '<span><i style="background:#16a34a"></i>Alive/Sold (' + survivedPool + ')</span>' +
          '<span><i style="background:#ef4444"></i>Dead (' + deadCount + ')</span>' +
        '</div>';
    }

    var deadChartBox = $('#dash-dead-chart');
    if (deadChartBox) {
      var deadDates = filteredDead.map(function (dl) { return String(dl.dead_date || dl.stock_date || '').slice(0, 10); }).filter(Boolean);
      var useMonthlyDead = dashShouldUseMonthly(deadDates, range);
      var deadMap = {};
      filteredDead.forEach(function (dl) {
        var d = String(dl.dead_date || dl.stock_date || '').slice(0, 10);
        if (!d) return;
        var k = useMonthlyDead ? d.slice(0, 7) : d;
        if (!deadMap[k]) deadMap[k] = { key: k, count: 0, cost: 0 };
        deadMap[k].count += 1;
        if (typeof dl.cost === 'number' && !isNaN(dl.cost)) deadMap[k].cost += dl.cost;
      });
      var deadSeries = Object.keys(deadMap).sort().slice(-8).map(function (k) { return deadMap[k]; });

      if (!deadSeries.length) {
        deadChartBox.innerHTML = '<div class="dash-empty">No crab deaths recorded in this period.</div>';
      } else {
        var maxDead = 1;
        deadSeries.forEach(function (b) { if (b.count > maxDead) maxDead = b.count; });
        var dW = Math.max(320, deadSeries.length * 54 + 40);
        var dH = 165;
        var dPadL = 26, dPadR = 12, dPadT = 20, dPadB = 28;
        var dPlotW = dW - dPadL - dPadR;
        var dPlotH = dH - dPadT - dPadB;
        var dBaseY = dPadT + dPlotH;
        var dStep = dPlotW / deadSeries.length;
        var dBarW = Math.min(28, Math.max(12, Math.floor(dStep * 0.56)));

        var dSvg = ['<svg viewBox="0 0 ' + dW + ' ' + dH + '" role="img" aria-label="Dead crabs over time">'];
        dSvg.push('<line x1="' + dPadL + '" y1="' + dBaseY + '" x2="' + (dW - dPadR) + '" y2="' + dBaseY + '" stroke="rgba(148,163,184,0.35)"/>');
        deadSeries.forEach(function (b, idx) {
          var cx = dPadL + idx * dStep + dStep / 2;
          var h = Math.max(5, Math.round((b.count / maxDead) * dPlotH));
          var x = Math.round(cx - dBarW / 2);
          var y = dBaseY - h;
          dSvg.push(
            '<rect x="' + x + '" y="' + y + '" width="' + dBarW + '" height="' + h + '" rx="4" fill="#ef4444">' +
              '<title>' + dashEsc(dashBucketLabel(b.key, useMonthlyDead) + ': ' + b.count + ' dead (' + fmtMoney(b.cost) + ' loss)') + '</title>' +
            '</rect>'
          );
          dSvg.push('<text x="' + Math.round(cx) + '" y="' + (y - 5) + '" text-anchor="middle" font-size="10.5" font-weight="700" fill="#ef4444">' + b.count + '</text>');
          dSvg.push('<text x="' + Math.round(cx) + '" y="' + (dBaseY + 16) + '" text-anchor="middle" font-size="10" fill="#64748b">' + dashEsc(dashBucketLabel(b.key, useMonthlyDead)) + '</text>');
        });
        dSvg.push('</svg>');
        deadChartBox.innerHTML = dSvg.join('');
      }
    }

    var deadListEl = $('#dash-dead-list');
    if (deadListEl) {
      if (!filteredDead.length) {
        deadListEl.innerHTML = '<div class="dash-empty">No dead crab records in this period.</div>';
      } else {
        deadListEl.innerHTML = filteredDead.slice(0, 15).map(function (dl) {
          var boxLabel = dl.box_no ? (typeof fmtBoxNo === 'function' ? fmtBoxNo(dl.box_no) : dl.box_no) : '?';
          var titleParts = ['Box ' + boxLabel];
          if (dl.batch_no) titleParts.push('Batch ' + dl.batch_no);
          if (dl.cleared) titleParts.push('Box Cleared');
          var metaParts = [];
          if (dl.dead_date) metaParts.push('Died ' + fmtDate(dl.dead_date));
          if (dl.stock_date) metaParts.push('Stocked ' + fmtDate(dl.stock_date));
          if (dl.notes) metaParts.push(dl.notes);
          return (
            '<div class="dash-dead-row">' +
              '<div class="dash-dead-row-main">' +
                '<div class="dash-dead-row-title">' + dashEsc(titleParts.join(' · ')) + '</div>' +
                '<div class="dash-dead-row-meta">' + dashEsc(metaParts.join(' · ') || dl.species || 'Mortality record') + '</div>' +
              '</div>' +
              '<div class="dash-dead-row-val">' +
                '<span class="dash-dead-cost">' + dashEsc(typeof dl.cost === 'number' ? '-' + fmtMoney(dl.cost) : 'No cost') + '</span>' +
                '<span class="dash-dead-wt">' + dashEsc(dl.weight_g ? fmtKg(dl.weight_g) + ' kg' : '') + '</span>' +
              '</div>' +
            '</div>'
          );
        }).join('');
      }
    }

    // 3. Top Buyers Ranked Bars (case-insensitive grouping)
    var buyersEl = $('#dash-buyers-rank');
    if (buyersEl) {
      var buyersMap = {};
      filteredHarvests.forEach(function (h) {
        var name = normPartyName(h.buyer) || 'Direct / Unspecified';
        var key = name.toLowerCase();
        var netW = Math.max(0, (h.total_weight_g || 0) - (h.rejected_weight_g || 0));
        var rev = Math.round(harvestLotRevenue(h));
        if (!buyersMap[key]) buyersMap[key] = { name: name, revenue: 0, weightG: 0, lots: 0 };
        else buyersMap[key].name = pickBetterPartyCase(buyersMap[key].name, name);
        buyersMap[key].revenue += rev;
        buyersMap[key].weightG += netW;
        buyersMap[key].lots += 1;
      });
      var buyersTop = Object.keys(buyersMap).map(function (k) { return buyersMap[k]; }).sort(function (a, b) {
        return (b.revenue - a.revenue) || (b.weightG - a.weightG);
      }).slice(0, 5);

      if (!buyersTop.length) {
        buyersEl.innerHTML = '<div class="dash-empty">No harvest lots recorded in this period.</div>';
      } else {
        var maxBuyerRev = Math.max(1, buyersTop[0].revenue || buyersTop[0].weightG || 1);
        buyersEl.innerHTML = buyersTop.map(function (b) {
          var score = buyersTop[0].revenue > 0 ? b.revenue : b.weightG;
          var pct = Math.max(6, Math.round((score / maxBuyerRev) * 100));
          return (
            '<div class="dash-rank-item">' +
              '<div class="dash-rank-top">' +
                '<span class="dash-rank-name">' + dashEsc(b.name) + '</span>' +
                '<span class="dash-rank-val">' + dashEsc(fmtMoney(b.revenue)) + '</span>' +
              '</div>' +
              '<div class="dash-rank-track"><div class="dash-rank-fill" style="width:' + pct + '%;background:linear-gradient(90deg,#0284c7,#38bdf8)"></div></div>' +
              '<div class="dash-rank-sub"><span>' + b.lots + ' lot' + (b.lots === 1 ? '' : 's') + '</span><span>' + (b.weightG / 1000).toFixed(2) + ' kg sold</span></div>' +
            '</div>'
          );
        }).join('');
      }
    }

    // 4. Top Suppliers Ranked Bars (case-insensitive grouping, linked with Dead Crab mortality per batch_no)
    var suppliersEl = $('#dash-suppliers-rank');
    if (suppliersEl) {
      var deadBatches = {};
      (S.deadLogs || []).forEach(function (dl) {
        if (dl.batch_no) {
          var bn = String(dl.batch_no).toLowerCase();
          deadBatches[bn] = (deadBatches[bn] || 0) + 1;
        }
      });

      var supMap = {};
      filteredInv.forEach(function (c) {
        var name = normPartyName(c.seller) || 'Direct Supplier';
        var key = name.toLowerCase();
        if (!supMap[key]) supMap[key] = { name: name, crabs: 0, weightG: 0, cost: 0, dead: 0, seenBatches: {} };
        else supMap[key].name = pickBetterPartyCase(supMap[key].name, name);
        supMap[key].crabs += 1;
        supMap[key].weightG += (c.weight_g || 0);
        if (typeof c.price === 'number') supMap[key].cost += c.price;
        if (c.batch_no) {
          var bn = String(c.batch_no).toLowerCase();
          if (!supMap[key].seenBatches[bn] && deadBatches[bn]) {
            supMap[key].dead += deadBatches[bn];
            supMap[key].seenBatches[bn] = true;
          }
        }
      });
      var supTop = Object.keys(supMap).map(function (k) { return supMap[k]; }).sort(function (a, b) {
        return (b.crabs - a.crabs) || (b.cost - a.cost);
      }).slice(0, 5);

      if (!supTop.length) {
        suppliersEl.innerHTML = '<div class="dash-empty">No supplier deliveries in this period.</div>';
      } else {
        var maxSupCrabs = Math.max(1, supTop[0].crabs);
        suppliersEl.innerHTML = supTop.map(function (sp) {
          var pct = Math.max(6, Math.round((sp.crabs / maxSupCrabs) * 100));
          var survPct = Math.max(0, Math.round(((sp.crabs - sp.dead) / sp.crabs) * 100));
          return (
            '<div class="dash-rank-item">' +
              '<div class="dash-rank-top">' +
                '<span class="dash-rank-name">' + dashEsc(sp.name) + '</span>' +
                '<span class="dash-rank-val">' + sp.crabs + ' crab' + (sp.crabs === 1 ? '' : 's') + '</span>' +
              '</div>' +
              '<div class="dash-rank-track"><div class="dash-rank-fill" style="width:' + pct + '%;background:linear-gradient(90deg,#10b981,#34d399)"></div></div>' +
              '<div class="dash-rank-sub"><span>' + (sp.weightG / 1000).toFixed(2) + ' kg · ' + dashEsc(fmtMoney(sp.cost)) + '</span><span>' + survPct + '% survival' + (sp.dead ? ' (' + sp.dead + ' dead)' : '') + '</span></div>' +
            '</div>'
          );
        }).join('');
      }
    }
  }

  function renderAll() {
    renderHeader();
    renderDashboard();
    renderBoxesGrid();
    renderInventoryTable();
    renderHarvestTable();
    renderMonitor();
    renderParameters();
  }

  function route() {
    var h = location.hash.replace('#', '');
    S.tab = (TABS.indexOf(h) >= 0) ? h : 'boxes'; // Defaults to Boxes!
    if (S.tab !== 'parameters') S.lastTab = S.tab;

    if (S.tab !== 'boxes') {
      S.q = '';
      S.filter = 'all';
      if ($('#search')) $('#search').value = '';
    }

    TABS.forEach(function (t) {
      var view = $('#view-' + t);
      if (view) view.hidden = (t !== S.tab);
    });

    document.querySelectorAll('#tabs a').forEach(function (a) {
      if (a.getAttribute('data-tab') === S.tab) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });

    var heroMeta = {
      dashboard: ['Dashboard', 'Revenue, mortality & farm insights'],
      boxes: ['Boxes', 'Crab farm overview'],
      inventory: ['Inventory', 'Stock & deliveries'],
      harvest: ['Harvest', 'Lots & batch profit'],
      monitor: ['Monitor', 'Water quality & controls'],
      info: ['Chat', 'Community & messages'],
      parameters: ['Parameters', 'System targets & formulas']
    };
    var hm = heroMeta[S.tab] || heroMeta.boxes;
    var hh = $('.mob-hero-h');
    var hs = $('.mob-hero-sub');
    if (hh) hh.textContent = hm[0];
    if (hs) hs.textContent = hm[1];

    var btnParams = $('#btn-params');
    if (btnParams) {
      btnParams.hidden = (S.tab !== 'dashboard' && S.tab !== 'parameters');
      btnParams.setAttribute('aria-pressed', S.tab === 'parameters' ? 'true' : 'false');
    }
    syncIotHeaderBtn();

    if (S.tab === 'dashboard') renderDashboard();
    else if (S.tab === 'boxes') renderBoxesGrid();
    else if (S.tab === 'inventory') renderInventoryTable();
    else if (S.tab === 'harvest') renderHarvestTable();
    else if (S.tab === 'monitor') {
      renderMonitor();
      if (getIotConfig()) {
        fetchIotState();
        startIotPolling();
      }
    }
    else if (S.tab === 'info') {
      // WhatsApp-style jump: open directly to unread Personal DM if only DMs are unread, else Community
      if (chatUnreadState.dmTotal > 0 && chatUnreadState.comm === 0) {
        var unreadPeers = Object.values(chatUnreadState.dmByPeer || {})
          .filter(function (p) { return p && p.count > 0; })
          .sort(function (a, b) { return (b.latestId || 0) - (a.latestId || 0); });
        if (unreadPeers.length) {
          var topPeer = unreadPeers[0];
          if (!dmContacts.some(function (c) { return c.id === topPeer.deviceId; })) {
            dmContacts.unshift({
              id: topPeer.deviceId,
              deviceId: topPeer.deviceId,
              name: topPeer.name || topPeer.deviceId,
              role: 'Farm Member · ' + topPeer.deviceId
            });
          }
          activeDmPeerId = topPeer.deviceId;
          captureDmUnreadAnchor(topPeer.deviceId);
          switchInfoChatMode('personal', 'chat');
        }
      } else if (chatUnreadState.comm > 0) {
        switchInfoChatMode('community');
      } else if (infoChatMode === 'community') {
        captureCommUnreadAnchor();
      } else if (infoChatMode === 'personal') {
        setDmMobileScreen('list');
      }
      renderInfoChat();
      startChatPolling();
      if (!getChatNickname()) openChatNickModal();
    }
    else if (S.tab === 'parameters') renderParameters();
    if (S.tab !== 'monitor') {
      stopIotPolling();
    }
    if (S.tab !== 'info') {
      stopChatPolling();
      resetChatUnreadAnchors();
    }
  }

  /* ---------- Data Loader ---------- */
  async function loadData() {
    try {
      var [settings, species, boxes, inv, dels, harvests, profits, deadLogs, readings] = await Promise.all([
        window.CrabApi.getSettings().catch(function () { return S.settings; }),
        window.CrabApi.getSpecies().catch(function () { return S.species.map(function (n, i) { return { id: i, name: n }; }); }),
        window.CrabApi.getBoxes().catch(function () { return []; }),
        window.CrabApi.getInventory('all').catch(function () { return []; }),
        window.CrabApi.getDeliveries().catch(function () { return []; }),
        window.CrabApi.getHarvests().catch(function () { return []; }),
        window.CrabApi.getProfit().catch(function () { return []; }),
        (window.CrabApi.getDeadLogs ? window.CrabApi.getDeadLogs() : Promise.resolve([])).catch(function () { return []; }),
        window.CrabApi.getReadings().catch(function () { return []; })
      ]);

      if (settings) S.settings = settings;
      if (species && species.length) S.species = species.map(function (s) { return s.name; });

      var bMap = {};
      (boxes || []).forEach(function (b) { bMap[b.box_no] = b; });
      S.boxes = bMap;

      S.inventory = inv || [];
      S.deliveries = dels || [];
      S.harvests = harvests || [];
      S.profits = profits || [];
      S.deadLogs = deadLogs || [];
      S.profitPage = 1; // reset to first page on fresh data load
      S.readings = readings || [];

      window.CrabApi.notifyStatus('synced');
    } catch (err) {
      window.CrabApi.notifyStatus('offline', err.message);
    }
  }

  /* ---------- Event Wiring ---------- */
  function initEvents() {
    // Header actions
    if ($('#btn-download-apk')) {
      $('#btn-download-apk').addEventListener('click', function () {
        if ($('#app-download-modal')) $('#app-download-modal').hidden = false;
      });
    }
    if ($('#app-dl-close')) {
      $('#app-dl-close').addEventListener('click', function () {
        if ($('#app-download-modal')) $('#app-download-modal').hidden = true;
      });
    }
    if ($('#btn-params')) {
      $('#btn-params').addEventListener('click', function () {
        if (S.tab === 'parameters') {
          location.hash = '#' + (S.lastTab || 'boxes');
        } else {
          S.lastTab = S.tab || 'boxes';
          location.hash = '#parameters';
        }
      });
    }
    document.querySelectorAll('#dash-range-chips button[data-dash-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        S.dashRange = btn.getAttribute('data-dash-range') || 'all';
        renderDashboard();
      });
    });
    var dashZoomSteps = [1, 1.5, 2, 3];
    document.querySelectorAll('#dash-rev-zoom button[data-zoom]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        S.dashRevZoom = parseFloat(btn.getAttribute('data-zoom')) || 1;
        renderDashboard();
      });
    });
    if ($('#dash-rev-zout')) {
      $('#dash-rev-zout').addEventListener('click', function () {
        var idx = dashZoomSteps.indexOf(Number(S.dashRevZoom) || 1);
        S.dashRevZoom = dashZoomSteps[Math.max(0, (idx === -1 ? 0 : idx) - 1)];
        renderDashboard();
      });
    }
    if ($('#dash-rev-zin')) {
      $('#dash-rev-zin').addEventListener('click', function () {
        var idx = dashZoomSteps.indexOf(Number(S.dashRevZoom) || 1);
        S.dashRevZoom = dashZoomSteps[Math.min(dashZoomSteps.length - 1, (idx === -1 ? 0 : idx) + 1)];
        renderDashboard();
      });
    }
    $('#btn-settings').addEventListener('click', openSettingsModal);
    $('#s-cancel').addEventListener('click', function () { $('#settings').hidden = true; });
    $('#s-save').addEventListener('click', saveSettings);
    if ($('#s-count')) $('#s-count').addEventListener('input', refreshBoxFormatPreview);
    if ($('#s-box-format')) $('#s-box-format').addEventListener('input', refreshBoxFormatPreview);
    if ($('#s-box-group-size')) $('#s-box-group-size').addEventListener('input', refreshBoxFormatPreview);
    if ($('#s-fmt-same')) {
      $('#s-fmt-same').addEventListener('click', function () {
        draftBoxFormatMode = 'same_prefix';
        refreshBoxFormatPreview();
      });
    }
    if ($('#s-fmt-group')) {
      $('#s-fmt-group').addEventListener('click', function () {
        draftBoxFormatMode = 'per_group';
        refreshBoxFormatPreview();
      });
    }
    if ($('#s-logo-pick')) {
      $('#s-logo-pick').addEventListener('click', function () { $('#s-logo-file').click(); });
    }
    if ($('#s-logo-clear')) {
      $('#s-logo-clear').addEventListener('click', function () {
        S.draftLogoUrl = '';
        if ($('#s-logo-file')) $('#s-logo-file').value = '';
        syncSettingsLogoPreview('');
      });
    }
    if ($('#s-logo-file')) {
      $('#s-logo-file').addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        if (file.size > 2 * 1024 * 1024) {
          toast('Logo image must be under 2 MB.');
          return;
        }
        var reader = new FileReader();
        reader.onload = function (ev) {
          var dataUrl = ev.target && ev.target.result ? String(ev.target.result) : '';
          if (!dataUrl) return;
          if (file.type === 'image/svg+xml' || dataUrl.length < 120000) {
            S.draftLogoUrl = dataUrl;
            syncSettingsLogoPreview(dataUrl);
            return;
          }
          var img = new Image();
          img.onload = function () {
            var maxW = 800, maxH = 160;
            var scale = Math.min(1, maxW / (img.width || 1), maxH / (img.height || 1));
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            var ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            var resized = canvas.toDataURL('image/png');
            S.draftLogoUrl = resized;
            syncSettingsLogoPreview(resized);
          };
          img.src = dataUrl;
        };
        reader.readAsDataURL(file);
      });
    }

    // Boxes View
    $('#search').addEventListener('input', function (e) {
      S.q = e.target.value;
      renderBoxesGrid();
    });
    if ($('#box-range')) {
      $('#box-range').addEventListener('change', function (e) {
        S.boxRangeIdx = parseInt(e.target.value, 10) || 0;
        renderBoxesGrid();
      });
    }
    $('#exp-boxes') && $('#exp-boxes').addEventListener('click', function () {});

    // Box Sheet
    $('#sheet-close').addEventListener('click', closeBoxSheet);
    $('#btn-cancel').addEventListener('click', closeBoxSheet);
    $('#scrim').addEventListener('click', closeBoxSheet);
    $('#btn-save').addEventListener('click', saveBox);
    if ($('#dc-cancel')) {
      $('#dc-cancel').addEventListener('click', function () {
        if ($('#dead-confirm-modal')) $('#dead-confirm-modal').hidden = true;
      });
    }
    if ($('#dc-keep')) {
      $('#dc-keep').addEventListener('click', function () {
        if (S.draftBox) commitSaveBox(S.draftBox, false);
      });
    }
    if ($('#dc-clear')) {
      $('#dc-clear').addEventListener('click', function () {
        if (S.draftBox) commitSaveBox(S.draftBox, true);
      });
    }
    $('#btn-del').addEventListener('click', deleteBox);
    $('#btn-bmove').addEventListener('click', openMoveBoxModal);
    $('#bm-cancel').addEventListener('click', function () { $('#bmove-modal').hidden = true; });
    $('#bm-save').addEventListener('click', saveBoxMove);

    document.querySelectorAll('#seg button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        S.draftBox.status = btn.getAttribute('data-status');
        setBoxSheetStatusUI();
        if (S.draftBox.status === 'harvest' && !$('#f-size').value) {
          var curG = S.draftBox.weights && S.draftBox.weights.length
            ? Number(S.draftBox.weights[S.draftBox.weights.length - 1].weight_g)
            : (kgToG($('#f-w0') && $('#f-w0').value) || Number(S.draftBox.initial_weight_g) || 0);
          var suggested = suggestCrabSizeGrade(curG);
          if (suggested) setSizeSelectValue($('#f-size'), suggested);
          else renderSizeDropdown($('#f-size'), $('#f-size-dd'));
        }
      });
    });

    $('#btn-weigh').addEventListener('click', function () {
      var g = kgToG($('#w-g').value);
      var d = $('#w-date').value || today();
      if (!g || g <= 0) { toast('Enter valid weight in kg.'); $('#w-g').focus(); return; }
      S.draftBox.weights.push({ weighed_on: d, weight_g: g });
      $('#w-g').value = '';
      renderBoxGrowthLog();
    });

    // Inventory View
    $('#btn-isub-crabs').addEventListener('click', function () {
      S.iSubTab = 'crabs';
      renderInventoryTable();
    });
    $('#btn-isub-deliv').addEventListener('click', function () {
      S.iSubTab = 'deliv';
      renderInventoryTable();
    });

    $('#btn-del-selected-inv').addEventListener('click', async function () {
      var ids = Object.keys(S.iSel).filter(function (id) { return S.iSel[id]; });
      if (ids.length === 0) return;
      if (!confirm('Are you sure you want to delete ' + ids.length + ' selected crab(s) from inventory?')) return;

      var deletedCount = 0;
      var failedCount = 0;
      for (var i = 0; i < ids.length; i++) {
        try {
          await window.CrabApi.removeInventoryCrab(parseInt(ids[i], 10));
          deletedCount++;
        } catch (e) {
          failedCount++;
        }
      }
      S.iSel = {};
      await loadData();
      renderInventoryTable();
      if (failedCount > 0) {
        toast('Deleted ' + deletedCount + ' crab(s), ' + failedCount + ' failed.');
      } else {
        toast('Deleted ' + deletedCount + ' crab(s).');
      }
    });

    $('#btn-receive').addEventListener('click', openReceiveModal);
    setupPartyAutocomplete($('#rc-seller'), $('#rc-seller-toggle'), $('#rc-seller-menu'), 'seller');
    setupPartyAutocomplete($('#h-buyer'), $('#h-buyer-toggle'), $('#h-buyer-menu'), 'buyer');
    $('#rc-cancel').addEventListener('click', function () { $('#receive-modal').hidden = true; });
    $('#rc-save').addEventListener('click', saveReceiveCrabs);
    $('#rc-count').addEventListener('input', function () {
      var n = parseInt($('#rc-count').value, 10);
      if (n >= 1 && n <= 100) {
        syncReceiveRows(n);
        renderReceiveCards();
      }
    });
    $('#rc-applyprice').addEventListener('click', function () {
      var p = $('#rc-priceall').value;
      if (p === '') { toast('Enter a price to apply to all.'); return; }
      RC.rows.forEach(function (r) { r.price = p; });
      renderReceiveCards();
    });

    $('#i-all').addEventListener('change', function () {
      selectAllVisibleInventory($('#i-all').checked);
    });
    $('#btn-move').addEventListener('click', openMoveToBoxesModal);
    $('#mv-cancel').addEventListener('click', function () { $('#move-modal').hidden = true; });
    $('#mv-save').addEventListener('click', saveMoveToBoxes);
    if ($('#exp-inv')) $('#exp-inv').addEventListener('click', function () {});

    // Crab Edit
    $('#cr-cancel').addEventListener('click', function () { $('#crab-modal').hidden = true; });
    $('#cr-save').addEventListener('click', saveEditCrab);
    $('#cr-del').addEventListener('click', deleteCrab);

    // Harvest View
    $('#btn-hsub-lots').addEventListener('click', function () {
      S.hSubTab = 'lots';
      renderHarvestTable();
    });
    $('#btn-hsub-profit').addEventListener('click', function () {
      S.hSubTab = 'profit';
      renderHarvestTable();
    });

    $('#h-all').addEventListener('change', function () {
      var checked = $('#h-all').checked;
      var allLots = S.harvests || [];
      if (checked) {
        allLots.forEach(function (h) { S.hSelLots[h.id] = true; });
      } else {
        S.hSelLots = {};
      }
      renderHarvestTable();
    });

    $('#btn-del-selected-harvest').addEventListener('click', async function () {
      var ids = Object.keys(S.hSelLots).filter(function (id) { return S.hSelLots[id]; });
      if (ids.length === 0) return;
      if (!confirm('Are you sure you want to delete ' + ids.length + ' selected harvest lot(s)?')) return;

      var deletedCount = 0;
      var failedCount = 0;
      for (var i = 0; i < ids.length; i++) {
        try {
          await window.CrabApi.deleteHarvest(parseInt(ids[i], 10));
          deletedCount++;
        } catch (e) {
          failedCount++;
        }
      }
      S.hSelLots = {};
      await loadData();
      renderHarvestTable();
      if (failedCount > 0) {
        toast('Deleted ' + deletedCount + ' harvest lot(s), ' + failedCount + ' failed.');
      } else {
        toast('Deleted ' + deletedCount + ' harvest lot(s).');
      }
    });

    $('#btn-log-harvest').addEventListener('click', function () { openHarvestModal(null); });
    $('#h-cancel').addEventListener('click', function () { $('#harvest-modal').hidden = true; });
    $('#h-save').addEventListener('click', saveHarvest);
    $('#h-del').addEventListener('click', deleteHarvest);
    if ($('#exp-harvest')) $('#exp-harvest').addEventListener('click', function () {});

    var hPickAll = $('#h-pick-all');
    if (hPickAll) {
      hPickAll.addEventListener('click', function () {
        getEligibleHarvestBoxes().forEach(function (b) { S.hSel[b.box_no] = true; });
        renderHarvestBoxPicker();
        syncHarvestWeightLive();
      });
    }
    $('#h-none').addEventListener('click', function () {
      S.hSel = {};
      S.hItemState = {};
      S.hSizePricing = {};
      renderHarvestBoxPicker();
      syncHarvestWeightLive();
    });

    $('#h-g').addEventListener('input', function () {
      S.hWTouched = true;
      renderSizePricingRows();
      calcHarvestLive();
    });
    $('#h-rej-count').addEventListener('input', function () {
      S.hRejTouched = true;
      renderSizePricingRows();
      calcHarvestLive();
    });
    $('#h-rej-g').addEventListener('input', function () {
      S.hRejTouched = true;
      renderSizePricingRows();
      calcHarvestLive();
    });
    if ($('#h-rej-size')) {
      $('#h-rej-size').addEventListener('change', function () {
        S.hRejTouched = true;
        renderSizePricingRows();
        calcHarvestLive();
      });
    }
    if ($('#h-box-search')) {
      $('#h-box-search').addEventListener('input', function (e) {
        S.hBoxQuery = e.target.value || '';
        renderHarvestBoxPicker();
      });
    }
    if ($('#h-view-toggle')) {
      $('#h-view-toggle').addEventListener('click', function () {
        var emptyBoxes = S.hEditId ? getEmptyBoxNumbers(null) : [];
        var all = collectHarvestDisplayList(!!S.hEditId, emptyBoxes);
        var curCompact = (S.hViewMode === 'compact') || (S.hViewMode === 'auto' && all.length > 8);
        S.hViewMode = curCompact ? 'cards' : 'compact';
        renderHarvestBoxPicker();
      });
    }
    if ($('#h-bulk-toggle')) {
      $('#h-bulk-toggle').addEventListener('click', function () {
        var bar = $('#h-bulk-bar');
        if (!bar) return;
        var nextHidden = !bar.hidden;
        bar.hidden = nextHidden;
        $('#h-bulk-toggle').setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
        $('#h-bulk-toggle').classList.toggle('is-active', !nextHidden);
      });
    }
    if ($('#h-box-filters')) {
      $('#h-box-filters').querySelectorAll('button[data-hf]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          S.hBoxFilter = btn.getAttribute('data-hf') || 'all';
          renderHarvestBoxPicker();
        });
      });
    }
    if ($('#h-bulk-apply-sz')) {
      $('#h-bulk-apply-sz').addEventListener('click', function () {
        var sz = $('#h-bulk-size') ? $('#h-bulk-size').value : '';
        if (!sz) return;
        var emptyBoxes = S.hEditId ? getEmptyBoxNumbers(null) : [];
        var all = collectHarvestDisplayList(!!S.hEditId, emptyBoxes);
        var filtered = filterHarvestDisplayList(all);
        var cntVal = parseInt($('#h-bulk-count') ? $('#h-bulk-count').value : '', 10);
        // If a count N is specified, prefer unsized crabs first so splitting 60 XXL + 25 XL + 15 L takes 3 taps!
        var pool = filtered;
        if (!isNaN(cntVal) && cntVal > 0) {
          var unsized = filtered.filter(function (e) { return !e.size || e.size === 'Ungraded'; });
          pool = (unsized.length ? unsized : filtered).slice(0, cntVal);
        }
        pool.forEach(function (e) {
          if (!S.hEditId) S.hSel[e.box_no] = true;
          if (!S.hItemState[e.key]) {
            S.hItemState[e.key] = { box_no: e.box_no, item_id: e.item_id, outcome: e.outcome || 'accepted', return_box_no: e.return_box_no };
          }
          S.hItemState[e.key].size = sz;
        });
        if ($('#h-bulk-count')) $('#h-bulk-count').value = '';
        renderHarvestBoxPicker();
        syncHarvestWeightLive();
        toast('Updated ' + pool.length + ' crab' + (pool.length === 1 ? '' : 's') + ' to ' + shortSizeCode(sz));
      });
    }
    document.querySelectorAll('#h-bulk-bar button[data-bulk-out]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var outVal = btn.getAttribute('data-bulk-out') || 'accepted';
        var emptyBoxes = S.hEditId ? getEmptyBoxNumbers(null) : [];
        var all = collectHarvestDisplayList(!!S.hEditId, emptyBoxes);
        var filtered = filterHarvestDisplayList(all);
        var cntVal = parseInt($('#h-bulk-count') ? $('#h-bulk-count').value : '', 10);
        var pool = (!isNaN(cntVal) && cntVal > 0) ? filtered.slice(0, cntVal) : filtered;
        pool.forEach(function (e) {
          if (!S.hEditId) S.hSel[e.box_no] = true;
          if (!S.hItemState[e.key]) {
            S.hItemState[e.key] = { box_no: e.box_no, item_id: e.item_id, size: e.size, return_box_no: e.return_box_no };
          }
          S.hItemState[e.key].outcome = outVal;
        });
        S.hRejTouched = false;
        renderHarvestBoxPicker();
        syncHarvestWeightLive();
        toast('Updated ' + pool.length + ' crab' + (pool.length === 1 ? '' : 's'));
      });
    });
    if ($('#h-rej-price')) $('#h-rej-price').addEventListener('input', calcHarvestLive);
    document.querySelectorAll('#h-rej-chips button[data-reason]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var r = btn.getAttribute('data-reason') || '';
        var inp = $('#h-rej-reason');
        if (!inp) return;
        inp.value = inp.value && inp.value.indexOf(r) === -1 ? (inp.value + ', ' + r) : r;
      });
    });

    $('#h-attach').addEventListener('click', function () {
      if (!S.hEditId) {
        toast('Save harvest first to attach files, or attach to existing harvests.');
      }
      $('#h-file').click();
    });

    $('#h-file').addEventListener('change', async function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;

      if (file.size > 20 * 1024 * 1024) {
        toast('File is larger than 20 MB.'); return;
      }

      if (S.hEditId) {
        try {
          var res = await window.CrabApi.uploadHarvestFile(S.hEditId, file);
          S.hFiles.push(res);
          renderHarvestFiles();
          toast('Document uploaded');
        } catch (err) {
          toast('Upload failed: ' + err.message);
        }
      } else {
        toast('Please save harvest before uploading document attachments.');
      }
    });

    // Monitor View
    if ($('#btn-iot-hdr')) $('#btn-iot-hdr').addEventListener('click', openIotPairModal);
    if ($('#iot-modal-refresh')) $('#iot-modal-refresh').addEventListener('click', function () { fetchIotState(true); });
    if ($('#iot-pair-cancel')) $('#iot-pair-cancel').addEventListener('click', function () { $('#iot-pair-modal').hidden = true; });
    if ($('#iot-pair-form')) {
      $('#iot-pair-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var iotId = ($('#iot-id-input') ? $('#iot-id-input').value : '').trim().toUpperCase();
        var pin = ($('#iot-pin-input') ? $('#iot-pin-input').value : '').trim();
        var urlBase = ($('#iot-url-input') ? $('#iot-url-input').value : '').trim() || DEFAULT_IOT_SERVER;
        urlBase = urlBase.replace(/\/+$/, '');
        var errEl = $('#iot-pair-err');
        var saveBtn = $('#iot-pair-save');
        if (!iotId || !pin) {
          if (errEl) { errEl.textContent = 'Enter both Controller ID and Pairing PIN.'; errEl.hidden = false; }
          return;
        }
        if (errEl) errEl.hidden = true;
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Connecting...'; }
        try {
          var resp = await fetch(urlBase + '/api/iot/pair', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: getIotDeviceId(), iotId: iotId, pairPin: pin })
          });
          var data = await resp.json().catch(function () { return {}; });
          if (!resp.ok) throw new Error(data.error || ('Failed (' + resp.status + ')'));

          var cfg = getIotConfig() || { devices: [], activeIotId: 'ALL' };
          var resId = data.iotId || iotId;
          var existingIdx = cfg.devices.findIndex(function (x) { return x.iotId === resId; });
          var item = { iotId: resId, serverBase: urlBase, name: data.name || resId, roleLabel: data.roleLabel || '', modules: Array.isArray(data.modules) ? data.modules : [] };
          if (existingIdx >= 0) cfg.devices[existingIdx] = item;
          else cfg.devices.push(item);
          if (!cfg.activeIotId) cfg.activeIotId = 'ALL';
          saveIotConfig(cfg);
          iotStatesById[resId] = data;
          applyIotStatesAndRefresh(cfg);
          if ($('#iot-id-input')) $('#iot-id-input').value = suggestNextIotId(cfg);
          if ($('#iot-pin-input')) $('#iot-pin-input').value = '';
          startIotPolling();
          toast('Connected to ' + resId);
        } catch (err) {
          if (errEl) { errEl.textContent = err && err.message ? err.message : 'Could not connect'; errEl.hidden = false; }
        } finally {
          if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Connect'; }
        }
      });
    }
    var bootIotCfg = getIotConfig();
    if (bootIotCfg) {
      var cachedMap = loadIotCache();
      Object.keys(cachedMap).forEach(function (k) {
        if (cachedMap[k]) { cachedMap[k].online = false; iotStatesById[k] = cachedMap[k]; }
      });
      fetchIotState();
    }
    if ($('#btn-add-reading')) $('#btn-add-reading').addEventListener('click', openReadingModal);
    if ($('#r-cancel')) $('#r-cancel').addEventListener('click', function () { $('#reading-modal').hidden = true; });
    if ($('#r-save')) $('#r-save').addEventListener('click', saveReading);
    if ($('#btn-import')) $('#btn-import').addEventListener('click', function () { $('#file-import').click(); });
    if ($('#exp-readings')) $('#exp-readings').addEventListener('click', function () { triggerExport('readings'); });

    initMonitorControls();
    initInfoChat();
    initThemeToggle();

    if ($('#file-import')) $('#file-import').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;

      var reader = new FileReader();
      reader.onload = async function () {
        var readings = parseCsvText(String(reader.result || ''));
        if (!readings.length) {
          toast('No valid readings found in CSV.'); return;
        }
        try {
          var res = await window.CrabApi.importReadings(readings);
          await loadData();
          renderMonitor();
          var impCnt = (res && res.imported !== undefined) ? res.imported : (res && res.count ? res.count : readings.length);
          toast('Imported ' + impCnt + ' readings from CSV');
        } catch (err) {
          toast('Import failed: ' + err.message);
        }
      };
      reader.readAsText(f);
    });

    // Escape Key Handler for all modals
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var modalIds = ['#chat-report-modal', '#chat-blocked-modal', '#dead-confirm-modal', '#reading-modal', '#move-modal', '#crab-modal', '#receive-modal', '#harvest-modal', '#settings', '#bmove-modal'];
        for (var i = 0; i < modalIds.length; i++) {
          if (!$(modalIds[i]).hidden) { $(modalIds[i]).hidden = true; return; }
        }
        if (S.openBoxNo !== null) closeBoxSheet();
      }
    });

    // Initialize Sex button pickers for box sheet and crab edit
    boxSexPicker = setupSexPicker($('#f-sex-seg'), '', function (v) {
      if (S.draftBox) S.draftBox.sex = v;
    });
    crabSexPicker = setupSexPicker($('#cr-sex-seg'), '', function (v) {});

    // Listen to API status changes
    window.CrabApi.onStatusChange(function () {
      renderHeader();
    });

    // Routing
    window.addEventListener('hashchange', route);
  }

  /* ---------- Dynamic Parameters Section ---------- */
  var paramTargetCount = 30;
  var paramCustomEdited = false;

  function fmtNum(val, decimals) {
    var d = (typeof decimals === 'number') ? decimals : 1;
    var n = Number(val);
    if (!isFinite(n)) return '0';
    return n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: 0 });
  }

  function deltaBadge(val, baseVal, unit) {
    var diff = val - baseVal;
    if (Math.abs(diff) < 0.001) return '<span class="param-delta same">Baseline (30 crabs)</span>';
    var sign = diff > 0 ? '+' : '';
    var cls = diff > 0 ? 'up' : 'down';
    return '<span class="param-delta ' + cls + '">' + sign + fmtNum(diff, 2) + ' ' + unit + ' vs 30-crab base</span>';
  }

  function getStockedCrabCount() {
    var boxes = S.boxes || {};
    var count = 0;
    Object.keys(boxes).forEach(function (k) {
      var b = boxes[k];
      if (b && b.status && b.status !== 'dead') count++;
    });
    return count;
  }

  function renderParameters() {
    var input = $('#param-crab-count');
    if (!input) return;

    var crabs = Math.max(1, parseInt(input.value, 10) || 30);
    paramTargetCount = crabs;
    var scale = crabs / 30;
    var waterL = crabs * (1000 / 30); // 1000L per 30 crabs

    var badge = $('#param-scale-badge');
    if (badge) {
      badge.textContent = scale.toFixed(2) + '× Baseline (' + crabs + ' crabs · ' + fmtNum(waterL, 0) + ' L)';
    }

    var banner = $('#param-delta-banner');
    if (banner) {
      if (crabs === 30) {
        banner.innerHTML = '<strong>At 30-crab baseline:</strong> Using standard 1,000 L system (6,000 LPH pump, 90 LPM aeration, 300 L mechanical + 600 L bio filter, 10–15 kg MBBR).';
      } else {
        var dir = crabs > 30 ? 'Increasing' : 'Decreasing';
        var pct = Math.round((scale - 1) * 100);
        var pctStr = (pct > 0 ? '+' : '') + pct + '%';
        banner.innerHTML = '<strong>' + dir + ' to ' + crabs + ' crabs (' + pctStr + '):</strong> Update Tank Volume to <strong>' + fmtNum(waterL, 0) + ' L</strong>, Pump to <strong>' + fmtNum(crabs * 200, 0) + ' LPH</strong>, Aeration to <strong>' + fmtNum(crabs * 3, 0) + ' LPM</strong>, Bio Filter to <strong>' + fmtNum(scale * 600, 0) + ' L</strong>, and MBBR to <strong>' + fmtNum(scale * 10, 1) + '–' + fmtNum(scale * 15, 1) + ' kg</strong>.';
      }
    }

    // 1. Equipment & Filtration
    var eqGrid = $('#param-equipment-grid');
    if (eqGrid) {
      var pumpLph = crabs * 200; // 6000 LPH / 30 crabs = 200 LPH/crab (SunSun JTP 5800)
      var pumpW = scale * 75;
      var airLpm = crabs * 3; // 3 LPM per crab
      var motorLpm = scale * 60; // 60 LPM 60W motor baseline
      var mechL = scale * 300;
      var mechUnitL = scale * 210;
      var bioL = scale * 600;
      var mbbrMin = scale * 10;
      var mbbrMax = scale * 15;
      var uvW = scale * 25;
      var uvLph = scale * 1000;

      eqGrid.innerHTML = [
        '<div class="param-card"><span class="param-card-label">Water Volume</span><span class="param-card-val">' + fmtNum(waterL, 0) + ' L</span><span class="param-card-sub">Baseline: 1,000 L / 30 crabs (~33.3 L/crab)</span>' + deltaBadge(waterL, 1000, 'L') + '</div>',
        '<div class="param-card"><span class="param-card-label">Submersible Pump</span><span class="param-card-val">' + fmtNum(pumpLph, 0) + ' LPH</span><span class="param-card-sub">~' + fmtNum(pumpW, 0) + ' W · 200 LPH/crab (e.g. SunSun JTP 5800)</span>' + deltaBadge(pumpLph, 6000, 'LPH') + '</div>',
        '<div class="param-card"><span class="param-card-label">Aeration Required</span><span class="param-card-val">' + fmtNum(airLpm, 0) + ' LPM</span><span class="param-card-sub">3 L/min/crab (Motor base: ' + fmtNum(motorLpm, 0) + ' LPM · ' + fmtNum(scale * 60, 0) + ' W)</span>' + deltaBadge(airLpm, 90, 'LPM') + '</div>',
        '<div class="param-card"><span class="param-card-label">Mechanical Filter</span><span class="param-card-val">' + fmtNum(mechL, 0) + ' L</span><span class="param-card-sub">Multi-stage bio-sponge &amp; mesh (' + fmtNum(mechUnitL, 0) + ' L unit, clean weekly)</span>' + deltaBadge(mechL, 300, 'L') + '</div>',
        '<div class="param-card"><span class="param-card-label">Biological Filter</span><span class="param-card-val">' + fmtNum(bioL, 0) + ' L</span><span class="param-card-sub">Baseline: 600 L / 30 crabs</span>' + deltaBadge(bioL, 600, 'L') + '</div>',
        '<div class="param-card"><span class="param-card-label">MBBR Media</span><span class="param-card-val">' + fmtNum(mbbrMin, 1) + '–' + fmtNum(mbbrMax, 1) + ' kg</span><span class="param-card-sub">Baseline: 10–15 kg (or half crab biomass)</span>' + deltaBadge(mbbrMin, 10, 'kg') + '</div>',
        '<div class="param-card"><span class="param-card-label">UV Filter</span><span class="param-card-val">' + fmtNum(uvW, 0) + ' W · ' + fmtNum(uvLph, 0) + ' LPH</span><span class="param-card-sub">Baseline: 25 W · 1,000 LPH / 30 crabs</span>' + deltaBadge(uvLph, 1000, 'LPH') + '</div>'
      ].join('');
    }

    // 2. Water Quality Targets & Regulation
    var wqVol = $('#param-wq-vol');
    var wqVolTh = $('#param-wq-vol-th');
    if (wqVol) wqVol.textContent = fmtNum(waterL, 0) + ' L';
    if (wqVolTh) wqVolTh.textContent = fmtNum(waterL, 0) + ' L';

    var wqBody = $('#param-wq-body');
    if (wqBody) {
      var nahco3 = scale * 100;
      var vinegar = scale * 80;
      var bacteria = scale * 10;
      wqBody.innerHTML = [
        '<tr><td><strong>pH</strong></td><td>8.0 – 8.8</td><td>Increase 1 unit: <code>NaHCO3</code><br>Decrease 1 unit: <code>Vinegar</code></td><td><strong>' + fmtNum(nahco3, 0) + ' g</strong> NaHCO3<br><strong>' + fmtNum(vinegar, 0) + ' ml</strong> Vinegar</td></tr>',
        '<tr><td><strong>Salinity</strong></td><td>5 – 30 ppt (Ideal: 15 ppt)</td><td>Artificial Sea Water mix</td><td>See Salting section below</td></tr>',
        '<tr><td><strong>Alkalinity</strong></td><td>180 ppm</td><td><code>NaHCO3</code></td><td>Buffer with NaHCO3</td></tr>',
        '<tr><td><strong>Ammonia</strong></td><td>0.01 ppm</td><td>Biological Filtration, MBBR</td><td><strong>' + fmtNum(mbbrMin, 1) + '–' + fmtNum(mbbrMax, 1) + ' kg</strong> MBBR (½ crab biomass)</td></tr>',
        '<tr><td><strong>Nitrate</strong></td><td>15 ppm</td><td>Nitrification Bacteria</td><td><strong>' + fmtNum(bacteria, 1) + ' g</strong> bacteria</td></tr>',
        '<tr><td><strong>Nitrite</strong></td><td>10 ppm</td><td>Nitrification Bacteria</td><td><strong>' + fmtNum(bacteria, 1) + ' g</strong> bacteria</td></tr>',
        '<tr><td><strong>Turbidity</strong></td><td>200</td><td>Coagulant + Mechanical filter</td><td>Clean sponges weekly</td></tr>',
        '<tr><td><strong>Dissolved Oxygen</strong></td><td>6 ppm</td><td>Continuous Aeration (3 LPM/crab)</td><td><strong>' + fmtNum(airLpm, 0) + ' LPM</strong> total</td></tr>',
        '<tr><td><strong>Temperature</strong></td><td>26 – 30 °C</td><td>Chiller or Heater</td><td>Maintain stable temp</td></tr>'
      ].join('');
    }

    // 3. Water Making Flow (pH Check -> Chlorination -> Dechlorination -> Salting)
    var flowGrid = $('#param-water-flow-grid');
    if (flowGrid) {
      var bleachG = scale * 100;
      var bucketL = scale * 10;
      flowGrid.innerHTML = [
        '<div class="params-info-item"><strong>Step 1 · pH Check (Target: 8.0 – 8.8)</strong>Increase 1 unit: <strong>' + fmtNum(nahco3, 0) + ' g NaHCO3</strong> (100 g / 1,000 L)<br>Decrease 1 unit: <strong>' + fmtNum(vinegar, 0) + ' ml Vinegar</strong> (80 ml / 1,000 L)</div>',
        '<div class="params-info-item"><strong>Step 2 · Chlorination</strong>Use <strong>' + fmtNum(bleachG, 0) + ' g</strong> bleaching powder (65% active chlorine) in ' + fmtNum(waterL, 0) + ' L. Dissolve in <strong>' + fmtNum(bucketL, 1) + ' L</strong> water, filter through fine cloth, aerate, rest <strong>12–24 hrs</strong>.</div>',
        '<div class="params-info-item"><strong>Step 3 · Dechlorination</strong>Use <strong>Sodium Thiosulfate (1.6 mg per mg chlorine)</strong>. Mix &amp; aerate for <strong>2–4 hrs</strong>. Confirm <strong>0 ppm</strong> chlorine before adding crabs.</div>',
        '<div class="params-info-item"><strong>Step 4 · Salting (Artificial Sea Water)</strong>Mix <strong>' + fmtNum(scale * 1.5, 2) + ' kg</strong> MgSO4, <strong>' + fmtNum(scale * 1.2, 2) + ' kg</strong> MgCl2, <strong>' + fmtNum(scale * 300, 0) + ' g</strong> KCl, <strong>' + fmtNum(scale * 500, 0) + ' g</strong> CaCl2, <strong>' + fmtNum(scale * 15, 2) + ' kg</strong> NaCl. Wait <strong>4 days</strong>.</div>'
      ].join('');
    }

    // 4. Salting (Artificial Sea Water)
    var saltGrid = $('#param-salting-grid');
    if (saltGrid) {
      var mgso4 = scale * 1.5;
      var mgcl2 = scale * 1.2;
      var kcl = scale * 300;
      var cacl2 = scale * 500;
      var nacl = scale * 15;
      saltGrid.innerHTML = [
        '<div class="param-card"><span class="param-card-label">MgSO4 (Magnesium Sulphate)</span><span class="param-card-val">' + fmtNum(mgso4, 2) + ' kg</span><span class="param-card-sub">Base: 1.5 kg / 1,000 L</span></div>',
        '<div class="param-card"><span class="param-card-label">MgCl2 (Magnesium Chloride)</span><span class="param-card-val">' + fmtNum(mgcl2, 2) + ' kg</span><span class="param-card-sub">Base: 1.2 kg / 1,000 L</span></div>',
        '<div class="param-card"><span class="param-card-label">KCl (Potassium Chloride)</span><span class="param-card-val">' + fmtNum(kcl, 0) + ' g</span><span class="param-card-sub">Base: 300 g / 1,000 L</span></div>',
        '<div class="param-card"><span class="param-card-label">CaCl2 (Calcium Chloride)</span><span class="param-card-val">' + fmtNum(cacl2, 0) + ' g</span><span class="param-card-sub">Base: 500 g / 1,000 L</span></div>',
        '<div class="param-card"><span class="param-card-label">NaCl (Sodium Chloride)</span><span class="param-card-val">' + fmtNum(nacl, 2) + ' kg</span><span class="param-card-sub">Base: 15 kg / 1,000 L · Wait 4 days after mixing</span></div>'
      ].join('');
    }

    // 4. Chlorination & Dechlorination
    var chlCard = $('#param-chlorine-card');
    if (chlCard) {
      var bleachG = scale * 100;
      var bucketL = scale * 10;
      chlCard.innerHTML = [
        '<div class="params-info-item"><strong>1. Chlorination Dosage</strong>Use <strong>' + fmtNum(bleachG, 0) + ' g</strong> of bleaching powder (65% active chlorine) for ' + fmtNum(waterL, 0) + ' L. Dissolve in <strong>' + fmtNum(bucketL, 1) + ' L</strong> water, filter through fine cloth, pour into tank while aerating, and rest <strong>12–24 hours</strong>.</div>',
        '<div class="params-info-item"><strong>2. Dechlorination</strong>Use <strong>Sodium Thiosulfate (1.6 mg per mg of chlorine)</strong>. Add while aerating for <strong>2–4 hours</strong>.</div>',
        '<div class="params-info-item"><strong>3. Final Testing</strong>Ensure chlorine levels are <strong>0 ppm</strong> before introducing mud crabs.</div>'
      ].join('');
    }

    // 5. Quarantine & Mechanical Filter
    var qCard = $('#param-quarantine-card');
    if (qCard) {
      qCard.innerHTML = [
        '<div class="params-info-item"><strong>Crab Quarantine</strong><strong>1 pinch</strong> in <strong>10 L</strong> water (<strong>2 ppm</strong> = 2 mg in 1 L).</div>',
        '<div class="params-info-item"><strong>Mechanical Filter Setup</strong>Volume: <strong>' + fmtNum(scale * 210, 0) + ' L</strong> multi-stage filter (bio-sponge, mesh layers, fine screens) compatible with 5,000+ LPH pump. Clean filter sponges <strong>weekly</strong>.</div>'
      ].join('');
    }
  }

  function initParametersEvents() {
    var input = $('#param-crab-count');
    var dec = $('#param-dec');
    var inc = $('#param-inc');
    var useStocked = $('#param-use-stocked');
    var useBoxes = $('#param-use-boxes');

    if (input) {
      input.addEventListener('input', function () {
        paramCustomEdited = true;
        renderParameters();
      });
    }
    if (dec) {
      dec.addEventListener('click', function () {
        paramCustomEdited = true;
        if (input) input.value = Math.max(1, (parseInt(input.value, 10) || 30) - 5);
        renderParameters();
      });
    }
    if (inc) {
      inc.addEventListener('click', function () {
        paramCustomEdited = true;
        if (input) input.value = Math.min(5000, (parseInt(input.value, 10) || 30) + 5);
        renderParameters();
      });
    }
    if (useStocked) {
      useStocked.addEventListener('click', function () {
        paramCustomEdited = true;
        if (input) input.value = Math.max(1, getStockedCrabCount() || 1);
        renderParameters();
      });
    }
    if (useBoxes) {
      useBoxes.addEventListener('click', function () {
        paramCustomEdited = true;
        var totalBoxes = (S.settings && S.settings.box_count) ? Number(S.settings.box_count) : 30;
        if (input) input.value = Math.max(1, totalBoxes);
        renderParameters();
      });
    }
    document.querySelectorAll('[data-param-count]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        paramCustomEdited = true;
        if (input) input.value = btn.getAttribute('data-param-count');
        renderParameters();
      });
    });
  }

  async function downloadText(filename, content, mimeType) {
    var fsPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    var isNative = window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
    if (isNative && fsPlugin && typeof fsPlugin.writeFile === 'function') {
      var attempts = [
        { dir: 'DOCUMENTS', path: 'CrabFarm/' + filename, label: 'Documents/CrabFarm/' + filename },
        { dir: 'EXTERNAL', path: filename, label: 'App Storage/' + filename },
        { dir: 'DATA', path: filename, label: 'Internal Storage/' + filename }
      ];
      var lastErr = null;
      for (var i = 0; i < attempts.length; i++) {
        try {
          await fsPlugin.writeFile({
            path: attempts[i].path,
            data: content,
            directory: attempts[i].dir,
            encoding: 'utf8',
            recursive: true
          });
          return attempts[i].label;
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error('Could not write backup file');
    }
    var blob = new Blob([content], { type: mimeType || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
    return filename;
  }

  async function downloadJsonBackup() {
    try {
      var json = await window.CrabApi.exportBackupJson();
      var d = new Date();
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      var stamp = today() + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
      var fname = 'crab-farm-backup-' + stamp + '.json';
      var savedTo = await downloadText(fname, json, 'application/json');
      toast('Backup saved: ' + savedTo);
    } catch (err) {
      toast('Backup failed: ' + (err && err.message ? err.message : String(err)));
    }
  }

  function showLicenseView(status) {
    $('#main-app').hidden = true;
    var lv = $('#view-license');
    if (!lv) return;
    lv.hidden = false;

    if ($('#lic-device-id')) $('#lic-device-id').value = window.CrabLicense.getDeviceId();
    var titleEl = $('#lic-title');
    var msgEl = $('#lic-msg');
    var metaEl = $('#lic-meta');

    if (status && (status.expired || status.clockTampered || status.blocked)) {
      if (titleEl) titleEl.textContent = status.blocked ? 'Workspace Access Suspended' : 'Workspace Access Expired';
      if (msgEl) msgEl.textContent = (status && status.reason) ? status.reason : 'Please contact your farm administrator.';
      if ($('#btn-lic-activate')) $('#btn-lic-activate').textContent = 'Enter updated key';
      if (metaEl) metaEl.textContent = 'Your saved farm data is safe on this device.';
    } else {
      if (titleEl) titleEl.textContent = 'Farm Workspace Activation';
      if (msgEl) msgEl.textContent = (status && status.reason) ? status.reason : 'Provide your Device ID to your farm administrator to receive your organization access key.';
      if ($('#btn-lic-activate')) $('#btn-lic-activate').textContent = 'Activate Workspace';
      if (metaEl) metaEl.textContent = 'Your saved farm data is safe on this device.';
    }
  }

  async function syncOnlineLicenseBackground() {
    if (!window.CrabLicense) return;
    try {
      await window.CrabLicense.checkOnlineUpdate();
      var stAfter = await window.CrabLicense.checkStatus();
      var licView = $('#view-license');
      var wasLocked = licView && !licView.hidden;
      if (!stAfter.valid) {
        showLicenseView(stAfter);
      } else if (wasLocked || $('#main-app').hidden) {
        if (licView) licView.hidden = true;
        await showMainApp();
      }
    } catch (e) {}
  }

  async function enforceLicenseGate(isStartup) {
    if (!window.CrabLicense) return true;
    // Always verify local saved license FIRST so app startup is instant (no 20-60s network wait)
    var st = await window.CrabLicense.checkStatus();
    if (isStartup) {
      // Check online server silently in the background for remote block/renewal
      setTimeout(function () { syncOnlineLicenseBackground(); }, 300);
      if (!st.valid) {
        showLicenseView(st);
        return false;
      }
      var licViewStart = $('#view-license');
      if (licViewStart) licViewStart.hidden = true;
      return true;
    }

    // Background / resume checks: sync online silently (4s timeout) then enforce status
    try {
      await window.CrabLicense.checkOnlineUpdate();
    } catch (e) {}
    st = await window.CrabLicense.checkStatus();
    if (!st.valid) {
      showLicenseView(st);
      return false;
    }
    var licView = $('#view-license');
    var wasLocked = licView && !licView.hidden;
    if (licView) licView.hidden = true;
    if (wasLocked || $('#main-app').hidden) {
      await showMainApp();
    }
    return true;
  }

  // Initial startup
  async function startApp() {
    initEvents();
    initParametersEvents();

    // License UI events
    if ($('#btn-lic-copy')) {
      $('#btn-lic-copy').addEventListener('click', async function () {
        var id = window.CrabLicense.getDeviceId();
        try {
          await navigator.clipboard.writeText(id);
          toast('Device ID copied: ' + id);
        } catch (e) {
          if ($('#lic-device-id')) { $('#lic-device-id').select(); document.execCommand('copy'); }
          toast('Device ID: ' + id);
        }
      });
    }
    if ($('#btn-lic-activate')) {
      $('#btn-lic-activate').addEventListener('click', async function () {
        var code = $('#lic-code-input') ? $('#lic-code-input').value.trim() : '';
        if (!code) { toast('Paste your access key first.'); return; }
        var res = await window.CrabLicense.activate(code);
        if (!res.valid) {
          if (res.blocked && $('#lic-code-input')) $('#lic-code-input').value = '';
          toast(res.reason || 'Invalid access key');
          showLicenseView(res);
          return;
        }
        if ($('#lic-code-input')) $('#lic-code-input').value = '';
        toast('Workspace activated until ' + fmtDate((res.payload.e || '').slice(0, 10)));
        if ($('#view-license')) $('#view-license').hidden = true;
        await showMainApp();
      });
    }
    if ($('#btn-lic-backup')) {
      $('#btn-lic-backup').addEventListener('click', downloadJsonBackup);
    }
    if ($('#s-lic-manage')) {
      $('#s-lic-manage').addEventListener('click', async function () {
        $('#settings').hidden = true;
        var st = await window.CrabLicense.checkStatus();
        showLicenseView(st);
      });
    }
    if ($('#s-backup-export')) {
      $('#s-backup-export').addEventListener('click', downloadJsonBackup);
    }
    if ($('#btn-sync-join')) {
      $('#btn-sync-join').addEventListener('click', joinCloudSync);
    }
    if ($('#btn-sync-now')) {
      $('#btn-sync-now').addEventListener('click', function () { syncCloudNow(true); });
    }
    if ($('#btn-sync-leave')) {
      $('#btn-sync-leave').addEventListener('click', leaveCloudSync);
    }
    if ($('#s-backup-import')) {
      $('#s-backup-import').addEventListener('click', function () {
        if ($('#s-backup-file')) $('#s-backup-file').click();
      });
    }
    if ($('#s-backup-file')) {
      $('#s-backup-file').addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        var r = new FileReader();
        r.onload = async function (ev) {
          try {
            await window.CrabApi.importBackupJson(String(ev.target.result || ''));
            await loadData();
            renderAll();
            toast('Backup restored successfully');
          } catch (err) {
            toast('Restore failed: ' + err.message);
          }
        };
        r.readAsText(file);
      });
    }

    var splashStartedAt = Date.now();
    var licOk = await enforceLicenseGate(true);
    if (licOk) {
      await showMainApp();
    }

    // Fade out animated launch splash smoothly (minimum ~1.05s for polished feel)
    var splashEl = $('#app-splash');
    if (splashEl) {
      var elapsed = Date.now() - splashStartedAt;
      var waitMs = Math.max(0, 1050 - elapsed);
      setTimeout(function () {
        splashEl.classList.add('faded');
        setTimeout(function () {
          if (splashEl.parentNode) splashEl.parentNode.removeChild(splashEl);
        }, 500);
      }, waitMs);
    }

    // App updates are managed by Google Play on Play Store builds.
    async function runUpdateCheck() { return; }

    // Re-check license & clock tamper on resume and every 60s
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        enforceLicenseGate();
        if (getCloudSyncCfg()) syncCloudNow(false);
      }
    });
    setInterval(function () {
      enforceLicenseGate();
      window.CrabApi.checkConnection();
      if (getIotConfig()) fetchIotState();
    }, 60000);
  }

  /* ---------- Multi-Phone Cloud Team Sync ---------- */
  var SYNC_CFG_KEY = 'crab_cloud_sync_v1';
  var DEFAULT_SYNC_SERVER = 'https://sync.bmaker.in';
  var cloudSyncTimer = null;
  var cloudSyncPushDebounce = null;
  var cloudSyncBusy = false;

  function getCloudSyncCfg() {
    try {
      var raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && p.farmId) ? p : null;
    } catch (e) { return null; }
  }

  function saveCloudSyncCfg(cfg) {
    try {
      if (!cfg) localStorage.removeItem(SYNC_CFG_KEY);
      else localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
    } catch (e) {}
  }

  function renderCloudSyncSettings() {
    var stEl = $('#s-sync-status');
    var disEl = $('#s-sync-disconnected');
    var conEl = $('#s-sync-connected');
    var errEl = $('#sync-err');
    if (errEl) errEl.hidden = true;
    var cfg = getCloudSyncCfg();
    var outCount = (window.CrabApi && window.CrabApi.getSyncOutbox) ? window.CrabApi.getSyncOutbox().length : 0;

    if (!cfg) {
      if (stEl) stEl.textContent = 'Local Only (Offline)';
      if (disEl) disEl.hidden = false;
      if (conEl) conEl.hidden = true;
      if ($('#sync-url') && !$('#sync-url').value) $('#sync-url').value = DEFAULT_SYNC_SERVER;
      return;
    }
    if (disEl) disEl.hidden = true;
    if (conEl) conEl.hidden = false;
    if (stEl) {
      var seatTxt = cfg.deviceCount ? (' · ' + cfg.deviceCount + '/' + (cfg.maxDevices || 4) + ' phones') : '';
      var pendTxt = outCount ? (' · ' + outCount + ' pending') : ' · Synced';
      stEl.textContent = cfg.farmId + (cfg.farmName ? (' (' + cfg.farmName + ')') : '') + seatTxt + pendTxt;
    }
  }

  async function syncCloudNow(showFeedback) {
    var cfg = getCloudSyncCfg();
    if (!cfg || cloudSyncBusy) return;
    var devId = getIotDeviceId();
    if (!devId) return;
    cloudSyncBusy = true;
    var base = String(cfg.serverBase || DEFAULT_SYNC_SERVER).replace(/\/+$/, '');
    try {
      var outbox = window.CrabApi.getSyncOutbox ? window.CrabApi.getSyncOutbox() : [];
      if (outbox.length) {
        var rPush = await fetch(base + '/api/sync/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: devId, farmId: cfg.farmId, label: cfg.label || 'Phone', ops: outbox })
        });
        var dPush = await rPush.json().catch(function () { return {}; });
        if (!rPush.ok) throw new Error(dPush.error || ('Push HTTP ' + rPush.status));
        if (Array.isArray(dPush.ackOpIds) && window.CrabApi.ackSyncOutbox) {
          window.CrabApi.ackSyncOutbox(dPush.ackOpIds);
        }
      }

      var rPull = await fetch(base + '/api/sync/pull?deviceId=' + encodeURIComponent(devId) + '&farmId=' + encodeURIComponent(cfg.farmId) + '&since=' + encodeURIComponent(cfg.lastSeq || 0) + '&t=' + Date.now());
      var dPull = await rPull.json().catch(function () { return {}; });
      if (!rPull.ok) throw new Error(dPull.error || ('Pull HTTP ' + rPull.status));

      var changes = Array.isArray(dPull.changes) ? dPull.changes : [];
      var applied = 0;
      if (changes.length && window.CrabApi.applySyncChanges) {
        applied = await window.CrabApi.applySyncChanges(changes, devId);
      }
      if (typeof dPull.latestSeq === 'number') cfg.lastSeq = dPull.latestSeq;
      if (dPull.farm) {
        cfg.farmName = dPull.farm.name || cfg.farmName;
        cfg.deviceCount = dPull.farm.deviceCount;
        cfg.maxDevices = dPull.farm.maxDevices;
      }
      saveCloudSyncCfg(cfg);

      if (applied > 0) {
        await loadData();
        renderAll();
        if (showFeedback) toast('Synced ' + applied + ' update' + (applied === 1 ? '' : 's') + ' from team');
      } else if (showFeedback) {
        toast('Cloud Sync up to date (' + cfg.farmId + ')');
      }
      renderCloudSyncSettings();
    } catch (err) {
      if (showFeedback) toast('Sync offline: ' + (err && err.message ? err.message : 'Will retry'));
      renderCloudSyncSettings();
    } finally {
      cloudSyncBusy = false;
    }
  }

  async function joinCloudSync() {
    var farmId = ($('#sync-farm-id') ? $('#sync-farm-id').value : '').trim().toUpperCase();
    var pin = ($('#sync-pin') ? $('#sync-pin').value : '').trim();
    var label = ($('#sync-label') ? $('#sync-label').value : '').trim() || 'Phone';
    var urlBase = (($('#sync-url') ? $('#sync-url').value : '') || DEFAULT_SYNC_SERVER).trim().replace(/\/+$/, '');
    var errEl = $('#sync-err');
    var btn = $('#btn-sync-join');
    if (!farmId || !pin) {
      if (errEl) { errEl.textContent = 'Enter both Farm ID and Join PIN.'; errEl.hidden = false; }
      return;
    }
    var devId = getIotDeviceId();
    if (!devId) { toast('Device ID not ready'); return; }
    if (errEl) errEl.hidden = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }
    try {
      var rJoin = await fetch(urlBase + '/api/sync/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: devId, farmId: farmId, joinPin: pin, label: label })
      });
      var dJoin = await rJoin.json().catch(function () { return {}; });
      if (!rJoin.ok) throw new Error(dJoin.error || ('Failed (' + rJoin.status + ')'));

      var nextSeq = dJoin.latestSeq || 0;
      if (dJoin.needsSeed && window.CrabApi.exportSyncSeedOps) {
        var seedOps = await window.CrabApi.exportSyncSeedOps();
        if (seedOps.length) {
          var rSeed = await fetch(urlBase + '/api/sync/seed', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: devId, farmId: farmId, ops: seedOps })
          });
          var dSeed = await rSeed.json().catch(function () { return {}; });
          if (rSeed.ok && typeof dSeed.latestSeq === 'number') nextSeq = dSeed.latestSeq;
        }
      } else {
        var rSnap = await fetch(urlBase + '/api/sync/snapshot?deviceId=' + encodeURIComponent(devId) + '&farmId=' + encodeURIComponent(farmId));
        var dSnap = await rSnap.json().catch(function () { return {}; });
        if (rSnap.ok && Array.isArray(dSnap.records) && window.CrabApi.applySyncSnapshot) {
          await window.CrabApi.applySyncSnapshot(dSnap.records);
          if (typeof dSnap.latestSeq === 'number') nextSeq = dSnap.latestSeq;
        }
      }

      saveCloudSyncCfg({
        farmId: farmId,
        serverBase: urlBase,
        label: label,
        lastSeq: nextSeq,
        farmName: (dJoin.farm && dJoin.farm.name) || '',
        deviceCount: (dJoin.farm && dJoin.farm.deviceCount) || 1,
        maxDevices: (dJoin.farm && dJoin.farm.maxDevices) || 4
      });
      if ($('#sync-pin')) $('#sync-pin').value = '';
      await loadData();
      renderAll();
      renderCloudSyncSettings();
      startCloudSyncLoop();
      toast('Cloud Sync connected to ' + farmId);
    } catch (err) {
      if (errEl) { errEl.textContent = err && err.message ? err.message : 'Could not connect'; errEl.hidden = false; }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Connect Cloud Sync'; }
    }
  }

  async function leaveCloudSync() {
    var cfg = getCloudSyncCfg();
    if (!cfg) return;
    var base = String(cfg.serverBase || DEFAULT_SYNC_SERVER).replace(/\/+$/, '');
    try {
      await fetch(base + '/api/sync/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: getIotDeviceId(), farmId: cfg.farmId })
      });
    } catch (e) {}
    saveCloudSyncCfg(null);
    if (cloudSyncTimer) { clearInterval(cloudSyncTimer); cloudSyncTimer = null; }
    renderCloudSyncSettings();
    toast('Disconnected from Cloud Team Sync (local data kept)');
  }

  function startCloudSyncLoop() {
    if (window.CrabApi && window.CrabApi.onSyncMutation && !startCloudSyncLoop._bound) {
      startCloudSyncLoop._bound = true;
      window.CrabApi.onSyncMutation(function () {
        if (!getCloudSyncCfg()) return;
        if (cloudSyncPushDebounce) clearTimeout(cloudSyncPushDebounce);
        cloudSyncPushDebounce = setTimeout(function () { syncCloudNow(false); }, 500);
      });
    }
    if (!getCloudSyncCfg() || cloudSyncTimer) return;
    syncCloudNow(false);
    cloudSyncTimer = setInterval(function () {
      if (!document.hidden && getCloudSyncCfg()) syncCloudNow(false);
    }, 8000);
  }

  startApp();
})();
