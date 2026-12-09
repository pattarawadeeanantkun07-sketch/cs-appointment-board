(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var SLOTS = CFG.SLOTS || ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'];
  var OTHER = 'อื่นๆ';
  var KEY_STORE = 'csboard.key';
  var UI_STORE = 'csboard.ui';
  var params = new URLSearchParams(location.search);
  var DEMO = params.has('demo') || !/^https:\/\//.test(CFG.API_URL || '');

  var state = loadUi();
  var data = null;
  var lastFetchOk = 0;
  var fetching = false;

  var $ = function (id) { return document.getElementById(id); };

  // ---------- วันที่ ----------
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function keyOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fromKey(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(k, n) { var d = fromKey(k); d.setDate(d.getDate() + n); return keyOf(d); }
  function todayKey() { return keyOf(new Date()); }
  function weekStart(k) { var d = fromKey(k); var wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return keyOf(d); }
  function thDate(k, opt) { return fromKey(k).toLocaleDateString('th-TH', opt || { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
  function nowHM() { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  // ---------- การนับ ----------
  function category(it) {
    if (it.s === 'เข้าใช้บริการแล้ว') return 'done';
    if (it.s === 'ไม่มาตามนัด') return 'noshow';
    if (it.s === 'ยังไม่ได้นัด') return 'pending';
    return 'booked';
  }
  function counts(it) { return category(it) !== 'noshow'; }
  function slotOf(t) {
    if (!t) return OTHER;
    var s = t.slice(0, 2) + ':00';
    return SLOTS.indexOf(s) >= 0 ? s : OTHER;
  }
  function cap(branch) {
    var m = CFG.BRANCH_CAPACITY || {};
    return m[branch] != null ? m[branch] : (CFG.DEFAULT_CAPACITY || 2);
  }
  function isClosed(k) { return (CFG.CLOSED_WEEKDAYS || []).indexOf(fromKey(k).getDay()) >= 0; }
  function level(n, c) { return n === 0 ? 'free' : n < c ? 'some' : n === c ? 'full' : 'over'; }

  function brandItems() {
    if (!data) return [];
    return data.items.filter(function (it) {
      return (state.brand === 'all' || String(it.b) === String(state.brand)) && (!state.branch || it.br === state.branch);
    });
  }
  function allBranches() {
    var set = {};
    (data ? data.items : []).forEach(function (it) {
      if (state.brand === 'all' || String(it.b) === String(state.brand)) set[it.br] = it.b;
    });
    return Object.keys(set).sort(function (a, b) { return a.localeCompare(b, 'th'); }).map(function (br) { return { br: br, b: set[br] }; });
  }

  // ---------- วาดหน้า ----------
  function render() {
    renderControls();
    if (!data) return;
    var outside = data.from && (state.date < data.from || state.date > data.to);
    if (outside) showBanner('ข้อมูลที่ดึงมามีเฉพาะวันที่ ' + thDate(data.from, { day: 'numeric', month: 'short' }) + ' ถึง ' + thDate(data.to, { day: 'numeric', month: 'short', year: 'numeric' }));
    else if (!DEMO) showBanner('');
    if (state.view === 'week') renderWeek(); else renderDay();
  }

  function renderControls() {
    var bs = $('brandSeg');
    var brands = data ? data.brands : [];
    var html = '<button data-brand="all">ทั้งหมด</button>';
    brands.forEach(function (b, i) { html += '<button data-brand="' + i + '">' + esc(b) + '</button>'; });
    if (bs.innerHTML !== html) bs.innerHTML = html;
    Array.prototype.forEach.call(bs.children, function (btn) { btn.classList.toggle('on', btn.dataset.brand === String(state.brand)); });
    Array.prototype.forEach.call($('viewSeg').children, function (btn) { btn.classList.toggle('on', btn.dataset.view === state.view); });
    $('datePick').value = state.date;
    $('onlyBusy').checked = state.onlyBusy;

    var sel = $('branchSel');
    var opts = '<option value="">ทุกสาขา</option>' + allBranches().map(function (x) {
      return '<option value="' + esc(x.br) + '">' + esc(x.br) + '</option>';
    }).join('');
    if (sel.dataset.sig !== opts) { sel.innerHTML = opts; sel.dataset.sig = opts; }
    sel.value = state.branch || '';
    if (sel.value !== (state.branch || '')) state.branch = '';
  }

  function renderDay() {
    var k = state.date;
    var items = brandItems().filter(function (it) { return it.d === k; });
    var branches = allBranches().filter(function (x) { return !state.branch || x.br === state.branch; });
    var grid = {};
    var hasOther = false;
    items.forEach(function (it) {
      var s = slotOf(it.t);
      if (s === OTHER) hasOther = true;
      var g = grid[it.br] || (grid[it.br] = {});
      var c = g[s] || (g[s] = { n: 0, list: [] });
      c.list.push(it);
      if (counts(it)) c.n++;
    });
    var cols = SLOTS.slice();
    if (hasOther) cols.push(OTHER);

    var closed = isClosed(k);
    var isToday = k === todayKey();
    var hm = nowHM();
    var total = 0, fullSlots = 0, freeSeats = 0, noshow = 0;
    branches.forEach(function (x) {
      var c = cap(x.br);
      SLOTS.forEach(function (s) {
        var n = (grid[x.br] && grid[x.br][s]) ? grid[x.br][s].n : 0;
        if (n >= c) fullSlots++;
        if (!closed && !(isToday && s.slice(0, 2) < hm.slice(0, 2))) freeSeats += Math.max(c - n, 0);
      });
    });
    items.forEach(function (it) { if (counts(it)) total++; else noshow++; });

    $('heading').textContent = thDate(k) + (isToday ? ' (วันนี้)' : '') + (closed ? ' · วันหยุด' : '');
    $('cards').innerHTML =
      card('นัดหมายทั้งหมด', total) + card('ช่วงเวลาที่เต็มแล้ว', fullSlots) +
      card(isToday ? 'ที่ว่างที่ยังเหลือ (หลังจากนี้)' : 'ที่ว่างที่ยังเหลือ', freeSeats) + card('ไม่มาตามนัด', noshow);

    var rows = branches.filter(function (x) { return !state.onlyBusy || grid[x.br]; });
    if (!rows.length) { $('grid').innerHTML = '<tr><td class="empty">ยังไม่มีนัดหมายในวันนี้' + (state.onlyBusy ? ' (เอาเครื่องหมายถูก "เฉพาะสาขาที่มีนัด" ออกเพื่อดูทุกสาขา)' : '') + '</td></tr>'; return; }

    var h = '<thead><tr><th class="br">สาขา</th>' + cols.map(function (s) { return '<th>' + (s === OTHER ? 'ไม่ระบุ/อื่นๆ' : s.replace(':', '.')) + '</th>'; }).join('') + '<th>รวม</th></tr></thead><tbody>';
    var colTotal = {};
    rows.forEach(function (x) {
      var c = cap(x.br), sum = 0;
      h += '<tr><td class="br">' + esc(x.br) + '<small>' + esc(brandName(x.b)) + ' · รับได้ ' + c + ' คัน/ช่วง</small></td>';
      cols.forEach(function (s) {
        var cell = grid[x.br] && grid[x.br][s];
        var n = cell ? cell.n : 0;
        sum += n; colTotal[s] = (colTotal[s] || 0) + n;
        var past = isToday && s !== OTHER && s.slice(0, 2) < hm.slice(0, 2) ? ' past' : '';
        if (s === OTHER) {
          h += '<td class="cell ' + (n ? 'some' : 'free') + '" data-br="' + esc(x.br) + '" data-s="' + s + '">' + (n || '–') + '</td>';
        } else if (closed && !n) {
          h += '<td class="closed">หยุด</td>';
        } else {
          var lv = level(n, c);
          h += '<td class="cell ' + lv + past + '" data-br="' + esc(x.br) + '" data-s="' + s + '">' + (n ? n + '/' + c : 'ว่าง') + '</td>';
        }
      });
      h += '<td><b>' + sum + '</b></td></tr>';
    });
    var grand = 0;
    h += '<tr class="total"><td class="br">รวมทุกสาขา</td>' + cols.map(function (s) { grand += colTotal[s] || 0; return '<td>' + (colTotal[s] || 0) + '</td>'; }).join('') + '<td>' + grand + '</td></tr>';
    $('grid').innerHTML = h + '</tbody>';
    $('grid').dataset.mode = 'day';
    $('grid')._grid = grid;
  }

  function renderWeek() {
    var ws = weekStart(state.date);
    var days = [];
    for (var i = 0; i < 7; i++) days.push(addDays(ws, i));
    var items = brandItems().filter(function (it) { return it.d >= days[0] && it.d <= days[6]; });
    var branches = allBranches().filter(function (x) { return !state.branch || x.br === state.branch; });
    var grid = {}, total = 0, noshow = 0, fullSlotCount = 0;
    var slotCount = {};
    items.forEach(function (it) {
      if (!counts(it)) { noshow++; return; }
      total++;
      var g = grid[it.br] || (grid[it.br] = {});
      g[it.d] = (g[it.d] || 0) + 1;
      var sk = it.br + '|' + it.d + '|' + slotOf(it.t);
      slotCount[sk] = (slotCount[sk] || 0) + 1;
    });
    Object.keys(slotCount).forEach(function (sk) {
      var p = sk.split('|');
      if (p[2] !== OTHER && slotCount[sk] >= cap(p[0])) fullSlotCount++;
    });

    $('heading').textContent = 'สัปดาห์ ' + thDate(days[0], { day: 'numeric', month: 'short' }) + ' – ' + thDate(days[6], { day: 'numeric', month: 'short', year: 'numeric' });
    var busiest = '-', best = 0;
    days.forEach(function (d) {
      var n = items.filter(function (it) { return it.d === d && counts(it); }).length;
      if (n > best) { best = n; busiest = thDate(d, { weekday: 'short', day: 'numeric' }); }
    });
    $('cards').innerHTML = card('นัดหมายทั้งสัปดาห์', total) + card('ช่วงเวลาที่เต็มแล้ว', fullSlotCount) + card('วันที่นัดเยอะสุด', busiest + (best ? ' (' + best + ')' : '')) + card('ไม่มาตามนัด', noshow);

    var rows = branches.filter(function (x) { return !state.onlyBusy || grid[x.br]; });
    if (!rows.length) { $('grid').innerHTML = '<tr><td class="empty">ยังไม่มีนัดหมายในสัปดาห์นี้</td></tr>'; return; }
    var tk = todayKey();
    var h = '<thead><tr><th class="br">สาขา</th>' + days.map(function (d) {
      return '<th class="' + (d === tk ? 'today' : '') + '">' + thDate(d, { weekday: 'short', day: 'numeric', month: 'short' }) + '</th>';
    }).join('') + '<th>รวม</th></tr></thead><tbody>';
    var colTotal = {};
    rows.forEach(function (x) {
      var dayCap = cap(x.br) * SLOTS.length, sum = 0;
      h += '<tr><td class="br">' + esc(x.br) + '<small>' + esc(brandName(x.b)) + ' · รับได้ ' + dayCap + ' คัน/วัน</small></td>';
      days.forEach(function (d) {
        var n = (grid[x.br] && grid[x.br][d]) || 0;
        sum += n; colTotal[d] = (colTotal[d] || 0) + n;
        if (isClosed(d) && !n) { h += '<td class="closed">หยุด</td>'; return; }
        var full = 0;
        SLOTS.forEach(function (s) { if ((slotCount[x.br + '|' + d + '|' + s] || 0) >= cap(x.br)) full++; });
        var lv = level(n, dayCap);
        h += '<td class="cell ' + lv + '" data-d="' + d + '" title="เต็ม ' + full + ' จาก ' + SLOTS.length + ' ช่วงเวลา">' + (n ? n + '<small style="font-weight:400"> /' + dayCap + '</small>' + (full ? '<br><small style="font-weight:400">เต็ม ' + full + ' ช่วง</small>' : '') : 'ว่าง') + '</td>';
      });
      h += '<td><b>' + sum + '</b></td></tr>';
    });
    var grand = 0;
    h += '<tr class="total"><td class="br">รวมทุกสาขา</td>' + days.map(function (d) { grand += colTotal[d] || 0; return '<td>' + (colTotal[d] || 0) + '</td>'; }).join('') + '<td>' + grand + '</td></tr>';
    $('grid').innerHTML = h + '</tbody>';
    $('grid').dataset.mode = 'week';
  }

  function card(k, v) { return '<div class="card"><div class="k">' + k + '</div><div class="v">' + esc(String(v)) + '</div></div>'; }
  function brandName(i) { return data && data.brands[i] || ''; }

  function openCell(br, s) {
    var g = $('grid')._grid || {};
    var cell = g[br] && g[br][s];
    var list = cell ? cell.list.slice() : [];
    list.sort(function (a, b) { return (a.t || '99').localeCompare(b.t || '99'); });
    $('panelTitle').textContent = br + ' · ' + thDate(state.date, { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + (s === OTHER ? 'ไม่ระบุเวลา/อื่นๆ' : 'ช่วง ' + s.replace(':', '.') + ' น.');
    var c = cap(br);
    var n = cell ? cell.n : 0;
    var head = '<p>' + (s === OTHER ? 'นัดที่เวลาไม่อยู่ในช่วงปกติ หรือไม่ได้กรอกเวลา' : 'มีนัด ' + n + ' จาก ' + c + ' คัน ' + (n >= c ? '<b style="color:#b91c1c">(เต็มแล้ว)</b>' : '<b style="color:#15803d">(ว่างอีก ' + (c - n) + ')</b>')) + '</p>';
    var body = list.map(function (it) {
      var cat = category(it);
      var tag = cat === 'done' ? '<span class="tag done">เข้ารับบริการแล้ว</span>' : cat === 'noshow' ? '<span class="tag noshow">ไม่มาตามนัด</span>' : cat === 'pending' ? '<span class="tag pending">' + esc(it.s) + '</span>' : '<span class="tag">' + esc(it.s || 'นัดแล้ว') + '</span>';
      return '<div class="appt"><div class="tm">' + esc((it.t || '–').replace(':', '.')) + '</div>' +
        '<div><b>' + esc(it.n || '(ไม่มีชื่อ)') + '</b>' + tag + '</div>' +
        '<div class="meta">' + esc([it.m, it.it].filter(Boolean).join(' · ') || '-') + '</div>' +
        '<div class="meta">CS ผู้นัด: ' + esc(it.st || '-') + ' · ' + esc(brandName(it.b)) + '</div></div>';
    }).join('');
    $('panelBody').innerHTML = head + (body || '<p class="empty">ยังไม่มีนัดในช่วงนี้</p>');
    $('panel').classList.remove('hidden');
  }

  // ---------- ดึงข้อมูล ----------
  function load(force) {
    if (fetching) return;
    if (DEMO) { data = demoData(); lastFetchOk = Date.now(); setStatus('ok'); render(); return; }
    var key = localStorage.getItem(KEY_STORE);
    if (!key) { showGate(''); return; }
    fetching = true;
    var url = CFG.API_URL + '?key=' + encodeURIComponent(key) + (force ? '&_=' + Date.now() : '');
    fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) {
          if (j.error === 'unauthorized') { localStorage.removeItem(KEY_STORE); showGate('รหัสไม่ถูกต้อง'); return; }
          throw new Error(j.error || 'โหลดข้อมูลไม่สำเร็จ');
        }
        data = j; lastFetchOk = Date.now();
        setStatus('ok');
        render();
      })
      .catch(function (e) {
        setStatus('err', 'ดึงข้อมูลไม่สำเร็จ จะลองใหม่อัตโนมัติ (' + e.message + ')');
      })
      .then(function () { fetching = false; });
  }

  function setStatus(kind, msg) {
    var el = $('status');
    el.className = 'status ' + kind;
    if (msg) { $('statusText').textContent = msg; return; }
    tickStatus();
  }
  function tickStatus() {
    if (!lastFetchOk || $('status').classList.contains('err')) return;
    var sec = Math.round((Date.now() - lastFetchOk) / 1000);
    var sheetTime = data && data.updated ? data.updated.slice(11, 16) + ' น.' : '';
    $('statusText').textContent = (DEMO ? 'ข้อมูลตัวอย่าง · ' : '') + 'ข้อมูลจากชีตเวลา ' + sheetTime + ' · เช็กล่าสุด ' + (sec < 5 ? 'เมื่อสักครู่' : sec + ' วินาทีที่แล้ว') + ' · รีเฟรชเองทุก ' + (CFG.REFRESH_SECONDS || 20) + ' วิ';
  }
  function showBanner(msg) { var b = $('banner'); b.textContent = msg; b.classList.toggle('hidden', !msg); }
  function showGate(err) { $('gate').classList.remove('hidden'); $('gateErr').textContent = err || ''; setTimeout(function () { $('gateInput').focus(); }, 50); }

  // ---------- เก็บค่าหน้าจอ ----------
  function loadUi() {
    var s = {};
    try { s = JSON.parse(localStorage.getItem(UI_STORE) || '{}'); } catch (e) { /* ignore */ }
    return { brand: s.brand != null ? s.brand : 'all', view: s.view || 'day', date: todayKey(), branch: s.branch || '', onlyBusy: s.onlyBusy !== false };
  }
  function saveUi() { localStorage.setItem(UI_STORE, JSON.stringify({ brand: state.brand, view: state.view, branch: state.branch, onlyBusy: state.onlyBusy })); }
  function set(patch) { Object.keys(patch).forEach(function (k) { state[k] = patch[k]; }); saveUi(); render(); }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ---------- ข้อมูลตัวอย่าง (เปิดด้วย ?demo) ----------
  function demoData() {
    if (window.__demo) return window.__demo;
    var brands = ['Panda Motor', 'Santormotor'];
    var br = [['แพนด้า สาขา A', 'แพนด้า สาขา B', 'แพนด้า สาขา C', 'แพนด้า สาขา D'], ['สานต่อ สาขา 1', 'สานต่อ สาขา 2']];
    var names = ['สมชาย ใ.', 'สมหญิง ร.', 'อนันต์ ส.', 'มาลี ท.', 'ประเสริฐ ก.', 'วิภา น.'];
    var models = ['PCX160', 'WAVE125', 'GIORNO+', 'NMAX', 'SCOOPY', 'GRANDFILANO'];
    var staff = ['CS 1', 'CS 2', 'CS 3'];
    var st = ['นัดแล้ว-รอเข้าใช้บริการ', 'นัดแล้ว-รอเข้าใช้บริการ', 'นัดแล้ว-รอเข้าใช้บริการ', 'เข้าใช้บริการแล้ว', 'ไม่มาตามนัด'];
    var seed = 7; var rnd = function () { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    var pick = function (a) { return a[Math.floor(rnd() * a.length)]; };
    var items = [], t0 = todayKey();
    for (var d = -7; d < 21; d++) {
      var k = addDays(t0, d);
      for (var b = 0; b < 2; b++) br[b].forEach(function (name) {
        var n = Math.floor(rnd() * 9);
        for (var i = 0; i < n; i++) items.push({ b: b, br: name, d: k, t: pick(SLOTS), s: d < 0 ? pick(['เข้าใช้บริการแล้ว', 'ไม่มาตามนัด']) : pick(st.slice(0, 3)), n: pick(names), m: pick(models), it: 'เปลี่ยนถ่ายน้ำมันเครื่อง', st: pick(staff) });
      });
    }
    window.__demo = { ok: true, updated: new Date().toISOString().slice(0, 19), from: addDays(t0, -7), to: addDays(t0, 20), brands: brands, items: items };
    return window.__demo;
  }

  // ---------- ปุ่มต่างๆ ----------
  $('brandSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) set({ brand: b.dataset.brand, branch: '' }); });
  $('viewSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) set({ view: b.dataset.view }); });
  $('prev').onclick = function () { set({ date: addDays(state.date, state.view === 'week' ? -7 : -1) }); };
  $('next').onclick = function () { set({ date: addDays(state.date, state.view === 'week' ? 7 : 1) }); };
  $('today').onclick = function () { set({ date: todayKey() }); };
  $('datePick').onchange = function () { if (this.value) set({ date: this.value }); };
  $('branchSel').onchange = function () { set({ branch: this.value }); };
  $('onlyBusy').onchange = function () { set({ onlyBusy: this.checked }); };
  $('refreshBtn').onclick = function () { load(true); };
  $('grid').addEventListener('click', function (e) {
    var td = e.target.closest('td.cell');
    if (!td) return;
    if (td.dataset.d) set({ date: td.dataset.d, view: 'day' });
    else openCell(td.dataset.br, td.dataset.s);
  });
  $('panelClose').onclick = function () { $('panel').classList.add('hidden'); };
  $('panel').addEventListener('click', function (e) { if (e.target === this) this.classList.add('hidden'); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('panel').classList.add('hidden'); });
  function submitGate() {
    var v = $('gateInput').value.trim();
    if (!v) return;
    localStorage.setItem(KEY_STORE, v);
    $('gate').classList.add('hidden');
    load(true);
  }
  $('gateBtn').onclick = submitGate;
  $('gateInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') submitGate(); });

  if (DEMO) showBanner(params.has('demo') ? 'กำลังแสดงข้อมูลตัวอย่าง (ไม่ใช่ข้อมูลจริง)' : 'ยังไม่ได้ใส่ลิงก์ Web app ในไฟล์ config.js จึงแสดงข้อมูลตัวอย่างไปก่อน');
  render();
  load(true);
  setInterval(function () { if (!document.hidden) load(false); }, (CFG.REFRESH_SECONDS || 20) * 1000);
  setInterval(tickStatus, 1000);
  // ขึ้นวันใหม่แล้วให้ "วันนี้" เลื่อนตาม ถ้ากำลังดูวันนี้อยู่
  var lastToday = todayKey();
  setInterval(function () { var t = todayKey(); if (t !== lastToday) { if (state.date === lastToday) set({ date: t }); lastToday = t; } }, 60000);
})();
