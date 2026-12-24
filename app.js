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
  var dayData = null;      // รายละเอียดรายวันสำหรับหน้าโทรคอนเฟิร์ม
  var saving = {};         // ref ที่กำลังบันทึก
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
  function monthStart(k) { return k.slice(0, 8) + '01'; }
  function monthEnd(k) { var d = fromKey(k); return keyOf(new Date(d.getFullYear(), d.getMonth() + 1, 0)); }
  function addMonths(k, n) { var d = fromKey(k); return keyOf(new Date(d.getFullYear(), d.getMonth() + n, 1)); }
  function thDate(k, opt) { return fromKey(k).toLocaleDateString('th-TH', opt || { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); }
  function nowHM() { var d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  // ---------- การนับ ----------
  function category(it) {
    // it.o = ผลจากชีต All Data ของไฟล์ KPI (มา / ไม่มา) ใช้ก่อนสถานะในชีต CS
    if (it.o === 'มา') return 'done';
    if (it.o === 'ไม่มา') return 'noshow';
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
    // สาขาทั้งหมดจากชีต Dropdown (แสดงแม้ยังไม่มีนัด)
    ((data && data.branchList) || []).forEach(function (x) {
      if (state.brand === 'all' || String(x.b) === String(state.brand)) set[x.br] = x.b;
    });
    (data ? data.items : []).concat(state.view === 'call' && dayData ? dayData.items : []).forEach(function (it) {
      if (state.brand === 'all' || String(it.b) === String(state.brand)) set[it.br] = it.b;
    });
    return Object.keys(set).sort(function (a, b) { return a.localeCompare(b, 'th'); }).map(function (br) { return { br: br, b: set[br] }; });
  }

  // ---------- วาดหน้า ----------
  function render() {
    renderControls();
    if (!data) return;
    var span = state.view === 'week' ? [weekStart(state.date), addDays(weekStart(state.date), 6)] :
      state.view === 'month' ? [monthStart(state.date), monthEnd(state.date)] :
      state.view === 'summary' ? periodRange() : [state.date, state.date];
    var outside = data.from && (span[0] < data.from || span[1] > data.to);
    if (outside) showBanner('ข้อมูลที่ดึงมามีเฉพาะวันที่ ' + thDate(data.from, { day: 'numeric', month: 'short' }) + ' ถึง ' + thDate(data.to, { day: 'numeric', month: 'short', year: 'numeric' }));
    else if (!DEMO) showBanner('');
    var call = state.view === 'call';
    $('gridwrap').classList.toggle('hidden', call);
    $('legend').classList.toggle('hidden', state.view !== 'day' && state.view !== 'week');
    $('monthNote').classList.toggle('hidden', state.view !== 'month');
    $('sumNote').classList.toggle('hidden', state.view !== 'summary');
    $('calllist').classList.toggle('hidden', !call);
    $('onlyBusy').parentNode.classList.toggle('hidden', call || state.view === 'month');
    if (call) renderCall();
    else if (state.view === 'week') renderWeek();
    else if (state.view === 'month') renderMonth();
    else if (state.view === 'summary') renderSummary();
    else renderDay();
  }

  function renderControls() {
    var bs = $('brandSeg');
    var brands = data ? data.brands : [];
    var html = '<button data-brand="all">ทั้งหมด</button>';
    brands.forEach(function (b, i) { html += '<button data-brand="' + i + '">' + esc(b) + '</button>'; });
    if (bs.innerHTML !== html) bs.innerHTML = html;
    Array.prototype.forEach.call(bs.children, function (btn) { btn.classList.toggle('on', btn.dataset.brand === String(state.brand)); });
    Array.prototype.forEach.call($('viewSeg').children, function (btn) { btn.classList.toggle('on', btn.dataset.view === state.view); });
    $('periodSeg').classList.toggle('hidden', state.view !== 'summary');
    Array.prototype.forEach.call($('periodSeg').children, function (btn) { btn.classList.toggle('on', btn.dataset.period === state.period); });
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

  // ---------- รายเดือน (ปฏิทิน) ----------
  function inRange(d) { return !data.from || (d >= data.from && d <= data.to); }
  function thMonth(k) { return thDate(k, { month: 'long', year: 'numeric' }); }
  var SHORT = { day: 'numeric', month: 'short' }, SHORT_Y = { day: 'numeric', month: 'short', year: 'numeric' };

  function renderMonth() {
    var first = monthStart(state.date), last = monthEnd(state.date), tk = todayKey();
    var per = {}, slotCount = {}, brOf = {};
    var total = 0, noshow = 0, fullCount = 0, best = 0, busiest = '-';
    brandItems().forEach(function (it) {
      if (it.d < first || it.d > last) return;
      var p = per[it.d] || (per[it.d] = { n: 0, noshow: 0, brand: {}, full: 0 });
      if (!counts(it)) { p.noshow++; noshow++; return; }
      p.n++; total++;
      p.brand[it.b] = (p.brand[it.b] || 0) + 1;
      brOf[it.br] = true;
      var s = slotOf(it.t);
      if (s === OTHER) return;
      var sk = it.br + '|' + it.d + '|' + s;
      slotCount[sk] = (slotCount[sk] || 0) + 1;
      if (slotCount[sk] === cap(it.br)) { p.full++; fullCount++; }
    });
    Object.keys(per).sort().forEach(function (d) { if (per[d].n > best) { best = per[d].n; busiest = thDate(d, { weekday: 'short', day: 'numeric' }); } });

    $('heading').textContent = 'เดือน' + thMonth(first) + (state.branch ? ' · ' + state.branch : '');
    $('cards').innerHTML = card('นัดหมายทั้งเดือน', total) + card('สาขาที่มีนัด', Object.keys(brOf).length) + card('ช่วงเวลาที่เต็มแล้ว', fullCount) +
      card('วันที่นัดเยอะสุด', busiest + (best ? ' (' + best + ')' : '')) + card('ไม่มาตามนัด', noshow);

    var h = '<thead><tr>';
    for (var i = 0; i < 7; i++) h += '<th>' + thDate(addDays(weekStart(first), i), { weekday: 'long' }) + '</th>';
    h += '<th>รวม</th></tr></thead><tbody>';
    for (var w = weekStart(first); w <= last; w = addDays(w, 7)) {
      var sum = 0;
      h += '<tr>';
      for (var j = 0; j < 7; j++) {
        var d = addDays(w, j), num = '<span class="dnum">' + fromKey(d).getDate() + '</span>';
        if (d < first || d > last) { h += '<td class="out"></td>'; continue; }
        if (!inRange(d)) { h += '<td class="nodata">' + num + '<small>ไม่มีข้อมูล</small></td>'; continue; }
        var p = per[d] || { n: 0, noshow: 0, brand: {}, full: 0 };
        sum += p.n;
        // ยิ่งนัดเยอะ (เทียบกับวันที่เยอะสุดของเดือน) สียิ่งเข้ม
        var heat = p.n ? Math.min(4, Math.ceil(p.n / best * 4)) : 0;
        var split = state.brand === 'all' && !state.branch && p.n
          ? data.brands.map(function (b, bi) { return p.brand[bi] ? '<small>' + esc(b) + ' ' + p.brand[bi] + '</small>' : ''; }).join('') : '';
        h += '<td class="cell h' + heat + (d === tk ? ' istoday' : '') + '" data-d="' + d + '">' + num +
          '<b class="dn">' + (p.n || (isClosed(d) ? 'หยุด' : '–')) + '</b>' + split +
          (p.full ? '<small class="fl">เต็ม ' + p.full + ' ช่วง</small>' : '') +
          (p.noshow ? '<small>ไม่มา ' + p.noshow + '</small>' : '') + '</td>';
      }
      h += '<td class="wsum"><b>' + sum + '</b></td></tr>';
    }
    $('grid').innerHTML = h + '</tbody>';
    $('grid').dataset.mode = 'month';
  }

  // ---------- สรุปรายสาขา ----------
  function periodRange() {
    var k = state.date;
    if (state.period === 'day') return [k, k];
    if (state.period === 'week') { var ws = weekStart(k); return [ws, addDays(ws, 6)]; }
    return [monthStart(k), monthEnd(k)];
  }

  function renderSummary() {
    var r = periodRange(), tk = todayKey();
    $('outcomeErr').textContent = data.outcome && !data.outcome.ok ? ' · ตอนนี้อ่านชีต All Data ไม่ได้ จึงใช้สถานะจากชีต CS ไปก่อน' : '';
    var blank = function () { return { all: 0, wait: 0, late: 0, done: 0, noshow: 0, moved: 0, pending: 0 }; };
    var per = {}, sum = blank();
    brandItems().forEach(function (it) {
      if (it.d < r[0] || it.d > r[1]) return;
      var c = category(it);
      var f = c === 'booked' ? (it.s === MOVED ? 'moved' : it.d < tk ? 'late' : 'wait') : c;
      var p = per[it.br] || (per[it.br] = blank());
      p.all++; p[f]++; sum.all++; sum[f]++;
    });
    var branches = allBranches().filter(function (x) { return !state.branch || x.br === state.branch; });
    var busy = branches.filter(function (x) { return per[x.br]; }).length;
    var rows = branches.filter(function (x) { return !state.onlyBusy || per[x.br]; });
    rows.sort(function (a, b) { return (per[b.br] ? per[b.br].all : 0) - (per[a.br] ? per[a.br].all : 0) || a.br.localeCompare(b.br, 'th'); });

    var label = state.period === 'day' ? thDate(r[0]) : state.period === 'week' ? thDate(r[0], SHORT) + ' – ' + thDate(r[1], SHORT_Y) : 'เดือน' + thMonth(r[0]);
    $('heading').textContent = 'สรุปนัดหมายรายสาขา · ' + label;
    $('cards').innerHTML = card('นัดทั้งหมด', sum.all) + card('สาขาที่มีนัด', busy + ' / ' + branches.length) + card('เข้าใช้บริการแล้ว', sum.done) +
      card('ไม่มาตามนัด', sum.noshow) + card('เลยวันนัด ยังไม่อัปเดตผล', sum.late);
    $('grid').dataset.mode = 'summary';
    if (!rows.length) { $('grid').innerHTML = '<tr><td class="empty">ยังไม่มีนัดหมายในช่วงนี้</td></tr>'; return; }

    var cols = [['wait', 'รอเข้าใช้บริการ'], ['done', 'เข้าใช้บริการแล้ว'], ['noshow', 'ไม่มาตามนัด'], ['moved', 'เลื่อนนัด'], ['pending', 'ยังไม่ได้นัด'], ['late', 'เลยวันนัด<br>ยังไม่อัปเดตผล']];
    var share = function (n) { return sum.all ? Math.round(n / sum.all * 100) + '%' : '–'; };
    var cells = function (p) {
      return '<td class="tot"><b>' + p.all + '</b></td><td>' + share(p.all) + '</td>' + cols.map(function (c) {
        return '<td class="s-' + c[0] + (p[c[0]] ? '' : ' zero') + '">' + (p[c[0]] || '–') + '</td>';
      }).join('');
    };
    var top = per[rows[0].br] ? per[rows[0].br].all : 0;
    $('grid').innerHTML = '<thead><tr><th class="br">สาขา</th><th>นัดทั้งหมด</th><th>สัดส่วน</th>' + cols.map(function (c) { return '<th>' + c[1] + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (x) {
        var p = per[x.br] || blank();
        return '<tr class="sumrow" data-br="' + esc(x.br) + '"><td class="br">' + esc(x.br) + '<small>' + esc(brandName(x.b)) + '</small>' +
          '<i class="bar" style="width:' + (top ? p.all / top * 100 : 0) + '%"></i></td>' + cells(p) + '</tr>';
      }).join('') + '<tr class="total"><td class="br">รวม ' + rows.length + ' สาขา</td>' + cells(sum) + '</tr></tbody>';
  }

  // ---------- หน้าโทรคอนเฟิร์ม ----------
  var MOVED = 'เลื่อนนัด', DONE = 'เข้าใช้บริการแล้ว', NOSHOW = 'ไม่มาตามนัด', WAIT = 'นัดแล้ว-รอเข้าใช้บริการ';

  function renderCall() {
    var k = state.date;
    $('heading').textContent = 'โทรคอนเฟิร์มนัด · ' + thDate(k) + (k === todayKey() ? ' (วันนี้)' : '');
    if (!dayData || dayData.date !== k) {
      $('cards').innerHTML = '';
      $('calllist').innerHTML = '<p class="empty">กำลังโหลดรายชื่อ…</p>';
      return;
    }
    var items = dayData.items.filter(function (it) {
      return (state.brand === 'all' || String(it.b) === String(state.brand)) && (!state.branch || it.br === state.branch);
    });
    var c = { all: items.length, wait: 0, done: 0, noshow: 0, moved: 0, cfok: 0, cfno: 0, cfnone: 0 };
    items.forEach(function (it) {
      if (it.s === DONE) c.done++; else if (it.s === NOSHOW) c.noshow++; else if (it.s === MOVED) c.moved++; else c.wait++;
      if (it.cf === CF_OK) c.cfok++; else if (it.cf === CF_NOANS) c.cfno++; else c.cfnone++;
    });
    $('cards').innerHTML = card('นัดทั้งหมด', c.all) + card('☎ Confirm นัดหมายแล้ว', c.cfok) + card('📵 ไม่รับสาย', c.cfno) + card('ยังไม่ได้โทร', c.cfnone) +
      card('เข้ารับบริการแล้ว', c.done) + card('ไม่มา', c.noshow) + card('เลื่อนนัด', c.moved);
    if (!items.length) { $('calllist').innerHTML = '<p class="empty">ไม่มีนัดหมายในวันนี้</p>'; return; }

    var groups = {};
    items.forEach(function (it) { (groups[it.br] = groups[it.br] || []).push(it); });
    var html = Object.keys(groups).sort(function (a, b) { return a.localeCompare(b, 'th'); }).map(function (br) {
      var list = groups[br].sort(function (a, b) { return (a.t || '99').localeCompare(b.t || '99'); });
      var rows = list.map(function (it) {
        var cls = it.s === DONE ? 'done' : it.s === NOSHOW ? 'noshow' : it.s === MOVED ? 'moved' : '';
        var busy = saving[it.ref] ? ' disabled' : '';
        var btn = function (st, label, a) {
          return '<button class="' + a + (it.s === st ? ' on' : '') + '" data-ref="' + esc(it.ref) + '" data-st="' + esc(st) + '"' + busy + '>' + label + '</button>';
        };
        var phones = String(it.p || '').split(/\s*[\/,]\s*|\s{2,}/).filter(Boolean).map(function (ph) {
          return '<a href="tel:' + esc(ph.replace(/[^0-9+]/g, '')) + '">' + esc(ph) + '</a>';
        }).join('<br>');
        return '<tr class="' + cls + '">' +
          '<td class="tm">' + esc((it.t || '–').replace(':', '.')) + ' น.</td>' +
          '<td><b>' + esc(it.fn || it.n || '-') + '</b><div class="sm">CS: ' + esc(it.st || '-') + '</div></td>' +
          '<td class="ph">' + (phones || '-') + '</td>' +
          '<td>' + esc(it.m || '-') + '<div class="sm">' + esc([it.vin, it.pl].filter(Boolean).join(' · ')) + '</div></td>' +
          '<td>' + esc(it.it || '-') + (it.mi ? '<div class="sm">ไมล์ ' + esc(it.mi) + '</div>' : '') + '</td>' +
          '<td class="nt">' + esc(it.nt || '') + '</td>' +
          '<td>' + cfButtons(it) +
          '<div class="acts"><button class="a-script" data-script="' + esc(it.ref) + '">📜 สคริปต์</button>' + btn(DONE, '✓ มาแล้ว', 'a-done') + btn(NOSHOW, '✗ ไม่มา', 'a-noshow') + btn(MOVED, '↻ เลื่อนนัด', 'a-moved') + '</div>' +
          '<div class="sm">' + esc(it.s || 'นัดแล้ว') + '</div></td></tr>';
      }).join('');
      return '<div class="branchbox"><h3><span>' + esc(br) + '</span><small>' + esc(brandName(list[0].b)) + ' · ' + list.length + ' นัด</small></h3>' +
        '<table class="call"><thead><tr><th>เวลา</th><th>ชื่อ - นามสกุล</th><th>เบอร์โทร</th><th>รุ่นรถ / ตัวถัง / ทะเบียน</th><th>รายการ</th><th>หมายเหตุ</th><th>ผลการโทร</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }).join('');
    $('calllist').innerHTML = html;
  }

  // ---------- ป๊อปอัปสคริปต์โทรคอนเฟิร์ม ----------
  var CALLER_STORE = 'csboard.caller';
  var BRAND_SCRIPT = [
    { name: 'แพนด้ามอเตอร์', color: '#24501a' },   // b = 0 Panda Motor (เขียว)
    { name: 'สานต่อยานยนต์', color: '#8b0000' },   // b = 1 Santormotor (แดง)
  ];

  function openScript(it) {
    var br = BRAND_SCRIPT[it.b] || BRAND_SCRIPT[0];
    var caller = localStorage.getItem(CALLER_STORE) || '';
    var blank = function (v) { return v ? '<b class="fill">' + esc(v) + '</b>' : '<b class="fill empty">........</b>'; };
    var day = thDate(it.d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    var time = it.t ? it.t.replace(':', '.') + ' น.' : '';
    var name = (it.fn || it.n || '').replace(/^คุณ\s*/, '');
    var lines = [
      'สวัสดีค่ะ ' + '<span id="scCaller">' + blank(caller) + '</span>' + ' ติดต่อจากฝ่ายบริการ ' + br.name + 'นะคะ',
      'ขออนุญาตเรียนสายคุณ' + blank(name),
      'ขออนุญาตคอนเฟิร์มนัดหมายเข้ารับบริการเช็คระยะและเปลี่ยนถ่ายน้ำมันเครื่อง ในวันที่ ' + blank(day) + ' ช่วงเวลา ' + blank(time),
      'ลูกค้าคอนเฟิร์มเป็นช่วงวันและเวลาเดิมนะคะ',
      'เอกสารที่จะต้องนำมาจะเป็น สมุดรับประกันการใช้งานรถ แล้วก็ คูปองที่ลงทะเบียนผ่าน LINE เพื่อใช้ยืนยันสิทธิ์ในการเข้ารับบริการ',
      'เมื่อเดินทางถึงสาขา สามารถแจ้งพนักงานหน้าสาขาว่ามีนัดหมายไว้ได้เลยค่ะ',
      'หากมีความประสงค์จะเปลี่ยนวันหรือเวลา สามารถโทรแจ้งล่วงหน้าได้ในเวลาทำการ 09.00-18.00 น. นะคะ',
      'ขอบคุณที่ไว้วางใจใช้บริการ' + br.name,
      'คิดถึงรถ คิดถึง' + br.name + 'ค่ะ',
    ];
    var phones = String(it.p || '').split(/\s*[\/,]\s*|\s{2,}/).filter(Boolean).map(function (ph) {
      return '<a href="tel:' + esc(ph.replace(/[^0-9+]/g, '')) + '">📞 ' + esc(ph) + '</a>';
    }).join(' ');
    $('panelTitle').textContent = 'Script Confirm นัดหมาย · ' + brandName(it.b);
    $('panelBody').innerHTML =
      '<div class="scmeta">' + esc(it.br) + ' · ' + esc(it.m || '') + (phones ? ' · ' + phones : '') +
      (it.nt ? '<div class="scnote">หมายเหตุ: ' + esc(it.nt) + '</div>' : '') + '</div>' +
      '<label class="sccaller">ชื่อผู้โทร (จำไว้ในเครื่องนี้) <input id="scCallerInput" value="' + esc(caller) + '" placeholder="ชื่อของคุณ"></label>' +
      '<div class="script" style="--brand:' + br.color + '">' +
      '<div class="schead">Script Confirm นัดหมาย</div>' +
      lines.map(function (l) { return '<p>' + l + '</p>'; }).join('') + '</div>' +
      '<div class="scacts">' + cfButtons(it) + '</div><div class="acts scacts">' +
      ['เข้าใช้บริการแล้ว|✓ มาแล้ว|a-done', 'ไม่มาตามนัด|✗ ไม่มา|a-noshow', 'เลื่อนนัด|↻ เลื่อนนัด|a-moved'].map(function (x) {
        var p = x.split('|');
        return '<button class="' + p[2] + (it.s === p[0] ? ' on' : '') + '" data-ref="' + esc(it.ref) + '" data-st="' + esc(p[0]) + '">' + p[1] + '</button>';
      }).join('') + '</div>';
    $('panel').classList.remove('hidden');
    $('scCallerInput').oninput = function () {
      var v = this.value.trim();
      localStorage.setItem(CALLER_STORE, v);
      $('scCaller').innerHTML = blank(v);
    };
    Array.prototype.forEach.call($('panelBody').querySelectorAll('.scacts button'), function (b) {
      b.onclick = function () {
        $('panel').classList.add('hidden');
        if (b.dataset.cfref) saveConfirm(it, b.dataset.cf); else onCallAction(b.dataset.ref, b.dataset.st);
      };
    });
  }

  // ---------- ผลโทรคอนเฟิร์มก่อนเข้าใช้บริการ ----------
  var CF_OK = 'Confirm นัดหมาย', CF_NOANS = 'ไม่รับสาย';
  function cfButtons(it) {
    var busy = saving['cf' + it.ref] ? ' disabled' : '';
    var b = function (val, label, cls) {
      return '<button class="' + cls + (it.cf === val ? ' on' : '') + '" data-cfref="' + esc(it.ref) + '" data-cf="' + esc(val) + '"' + busy + '>' + label + '</button>';
    };
    var info = it.cf ? '<span class="cfinfo">' + esc(it.cf) + (it.cfAt ? ' · ' + esc(it.cfAt) + ' น.' : '') + (it.cfBy ? ' · ' + esc(it.cfBy) : '') + '</span>' : '';
    return '<div class="acts cfrow"><span class="cflabel">โทรคอนเฟิร์ม:</span>' + b(CF_OK, '☎ Confirm นัดหมาย', 'c-ok') + b(CF_NOANS, '📵 ไม่รับสาย', 'c-no') + info + '</div>';
  }

  function saveConfirm(it, val) {
    var key = 'cf' + it.ref;
    if (saving[key]) return;
    var before = { cf: it.cf, cfBy: it.cfBy, cfAt: it.cfAt };
    var result = it.cf === val ? '' : val; // กดซ้ำ = ล้างผล
    var caller = localStorage.getItem(CALLER_STORE) || '';
    saving[key] = true;
    it.cf = result; it.cfBy = caller; it.cfAt = nowHM();
    renderCall();
    var done = function (ok, msg, at) {
      delete saving[key];
      if (!ok) { it.cf = before.cf; it.cfBy = before.cfBy; it.cfAt = before.cfAt; toast(msg || 'บันทึกไม่สำเร็จ', true); }
      else { if (at) it.cfAt = at; toast(result ? 'บันทึกแล้ว: ' + (it.fn || it.n) + ' → ' + result : 'ล้างผลโทรคอนเฟิร์มแล้ว'); }
      renderCall();
    };
    if (DEMO) { setTimeout(function () { done(true); }, 300); return; }
    var q = '?key=' + encodeURIComponent(localStorage.getItem(KEY_STORE) || '') + '&action=confirm&ref=' + encodeURIComponent(it.ref) +
      '&result=' + encodeURIComponent(result) + '&caller=' + encodeURIComponent(caller);
    fetch(CFG.API_URL + q, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { done(!!j.ok, j.error, j.at); })
      .catch(function (e) { done(false, 'บันทึกไม่สำเร็จ (' + e.message + ')'); });
  }

  function findItem(ref) {
    var list = dayData ? dayData.items : [];
    for (var i = 0; i < list.length; i++) if (list[i].ref === ref) return list[i];
    return null;
  }

  function onCallAction(ref, st) {
    var it = findItem(ref);
    if (!it || saving[ref]) return;
    if (st === MOVED) { openMove(it); return; }
    // กดปุ่มเดิมซ้ำ = ยกเลิก กลับเป็น "นัดแล้ว-รอเข้าใช้บริการ"
    saveStatus(it, it.s === st ? WAIT : st);
  }

  function openMove(it) {
    $('panelTitle').textContent = 'เลื่อนนัด: ' + (it.fn || it.n);
    var opts = SLOTS.map(function (s) { return '<option value="' + s + '"' + (s === slotOf(it.t) ? ' selected' : '') + '>' + s.replace(':', '.') + ' น.</option>'; }).join('');
    $('panelBody').innerHTML = '<div class="movebox">' +
      '<p>นัดเดิม: ' + esc(thDate(it.d, { weekday: 'short', day: 'numeric', month: 'short' })) + ' เวลา ' + esc((it.t || '-').replace(':', '.')) + ' น. · ' + esc(it.br) + '</p>' +
      '<label>วันที่นัดใหม่</label><input type="date" id="mvDate" value="' + it.d + '">' +
      '<label>เวลานัดใหม่</label><select id="mvTime">' + opts + '</select>' +
      '<p class="sm" style="color:#6b7280">ถ้ายังไม่รู้วันใหม่ ให้กด "ยังไม่ได้วันใหม่" ระบบจะเปลี่ยนแค่สถานะเป็นเลื่อนนัด</p>' +
      '<div class="row"><button class="primary" id="mvSave">บันทึกวันใหม่</button><button id="mvOnly">ยังไม่ได้วันใหม่</button><button id="mvCancel">ยกเลิก</button></div></div>';
    $('panel').classList.remove('hidden');
    $('mvCancel').onclick = function () { $('panel').classList.add('hidden'); };
    $('mvOnly').onclick = function () { $('panel').classList.add('hidden'); saveStatus(it, MOVED); };
    $('mvSave').onclick = function () {
      var d = $('mvDate').value, t = $('mvTime').value;
      if (!d) return;
      $('panel').classList.add('hidden');
      saveStatus(it, MOVED, d, t);
    };
  }

  function saveStatus(it, st, newDate, newTime) {
    var before = { s: it.s, d: it.d, t: it.t };
    saving[it.ref] = true;
    it.s = st;
    renderCall();
    var done = function (ok, msg) {
      delete saving[it.ref];
      if (!ok) { it.s = before.s; toast(msg || 'บันทึกไม่สำเร็จ', true); }
      else {
        toast('บันทึกลงชีตแล้ว: ' + (it.fn || it.n) + ' → ' + st + (newDate ? ' (' + thDate(newDate, { day: 'numeric', month: 'short' }) + ' ' + newTime.replace(':', '.') + ' น.)' : ''));
        if (newDate && newDate !== it.d) { it.d = newDate; it.t = newTime; dayData.items = dayData.items.filter(function (x) { return x !== it; }); }
      }
      renderCall();
    };
    if (DEMO) { setTimeout(function () { done(true); }, 400); return; }
    var q = '?key=' + encodeURIComponent(localStorage.getItem(KEY_STORE) || '') + '&action=set&ref=' + encodeURIComponent(it.ref) + '&status=' + encodeURIComponent(st);
    if (newDate) q += '&date=' + newDate + '&time=' + encodeURIComponent(newTime);
    fetch(CFG.API_URL + q, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { done(!!j.ok, j.error); if (j.ok) { setTimeout(function () { load(true); }, 300); } })
      .catch(function (e) { done(false, 'บันทึกไม่สำเร็จ (' + e.message + ')'); });
  }

  var toastTimer;
  function toast(msg, err) {
    var el = $('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.className = 'toast' + (err ? ' err' : '');
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.display = 'none'; }, err ? 6000 : 3000);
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
    if (DEMO) {
      data = demoData(); lastFetchOk = Date.now();
      if (state.view === 'call' && (!dayData || dayData.date !== state.date)) dayData = demoDay(state.date);
      setStatus('ok'); render(); return;
    }
    var key = localStorage.getItem(KEY_STORE);
    if (!key) { showGate(''); return; }
    fetching = true;
    var callDate = state.view === 'call' ? state.date : null;
    if (callDate && Object.keys(saving).length) { fetching = false; return; }
    var url = CFG.API_URL + '?key=' + encodeURIComponent(key) + (callDate ? '&action=day&date=' + callDate : '') + (force ? '&_=' + Date.now() : '');
    fetch(url, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) {
          if (j.error === 'unauthorized') { localStorage.removeItem(KEY_STORE); showGate('รหัสไม่ถูกต้อง'); return; }
          throw new Error(j.error || 'โหลดข้อมูลไม่สำเร็จ');
        }
        if (callDate) {
          dayData = j;
          if (!data) data = { ok: true, updated: j.updated, from: j.from, to: j.to, brands: j.brands, branchList: j.branchList, items: [] };
          data.updated = j.updated;
        } else data = j;
        lastFetchOk = Date.now();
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
    return { brand: s.brand != null ? s.brand : 'all', view: s.view || 'day', period: s.period || 'month', date: todayKey(), branch: s.branch || '', onlyBusy: s.onlyBusy !== false };
  }
  function saveUi() { localStorage.setItem(UI_STORE, JSON.stringify({ brand: state.brand, view: state.view, period: state.period, branch: state.branch, onlyBusy: state.onlyBusy })); }
  function set(patch) {
    var reload = ('date' in patch && patch.date !== state.date) || ('view' in patch && patch.view !== state.view);
    Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
    saveUi(); render();
    if (reload && (state.view === 'call' || ('view' in patch))) load(true);
  }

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
    var items = [], t0 = todayKey(), dFrom = addMonths(t0, -1), dTo = monthEnd(addMonths(t0, 2));
    for (var k = dFrom; k <= dTo; k = addDays(k, 1)) {
      for (var b = 0; b < 2; b++) br[b].forEach(function (name) {
        var n = Math.floor(rnd() * 9);
        for (var i = 0; i < n; i++) items.push({ b: b, br: name, d: k, t: pick(SLOTS), s: k < t0 ? pick(['เข้าใช้บริการแล้ว', 'ไม่มาตามนัด']) : pick(st.slice(0, 3)), n: pick(names), m: pick(models), it: 'เปลี่ยนถ่ายน้ำมันเครื่อง', st: pick(staff) });
      });
    }
    window.__demo = { ok: true, updated: new Date().toISOString().slice(0, 19), from: dFrom, to: dTo, brands: brands, items: items };
    return window.__demo;
  }

  function demoDay(k) {
    var items = demoData().items.filter(function (it) { return it.d === k; }).map(function (it, i) {
      var x = {}; Object.keys(it).forEach(function (f) { x[f] = it[f]; });
      x.fn = it.n.replace(/ (.)\.$/, ' $1xxxx'); x.p = '08x-xxx-' + (1000 + i); x.vin = 'MLHxxxxxxxx' + (100 + i); x.pl = '';
      x.nt = i % 3 ? 'มีคูปองนมค.ฟรี' : ''; x.ref = 'demo|' + k + '|' + i;
      return x;
    });
    return { ok: true, date: k, items: items };
  }

  // ---------- ปุ่มต่างๆ ----------
  $('brandSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) set({ brand: b.dataset.brand, branch: '' }); });
  $('viewSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) set({ view: b.dataset.view }); });
  $('periodSeg').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) set({ period: b.dataset.period }); });
  function step(n) {
    var unit = state.view === 'summary' ? state.period : state.view;
    set({ date: unit === 'month' ? addMonths(state.date, n) : addDays(state.date, unit === 'week' ? n * 7 : n) });
  }
  $('prev').onclick = function () { step(-1); };
  $('next').onclick = function () { step(1); };
  $('today').onclick = function () { set({ date: todayKey() }); };
  $('datePick').onchange = function () { if (this.value) set({ date: this.value }); };
  $('branchSel').onchange = function () { set({ branch: this.value }); };
  $('onlyBusy').onchange = function () { set({ onlyBusy: this.checked }); };
  $('refreshBtn').onclick = function () { load(true); };
  $('calllist').addEventListener('click', function (e) {
    var cfb = e.target.closest('button[data-cfref]');
    if (cfb) { if (!cfb.disabled) { var ci = findItem(cfb.dataset.cfref); if (ci) saveConfirm(ci, cfb.dataset.cf); } return; }
    var sc = e.target.closest('button[data-script]');
    if (sc) { var it = findItem(sc.dataset.script); if (it) openScript(it); return; }
    var b = e.target.closest('.acts button');
    if (b && !b.disabled) onCallAction(b.dataset.ref, b.dataset.st);
  });
  $('grid').addEventListener('click', function (e) {
    var row = e.target.closest('tr.sumrow');
    if (row) { set({ branch: row.dataset.br, view: state.period }); return; }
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
  // มีเว็บเวอร์ชันใหม่แล้วให้หน้าที่เปิดค้างไว้โหลดใหม่เอง (ไม่โหลดระหว่างเปิดป๊อปอัปหรือกำลังบันทึก)
  function appVersion(html) { var m = /app\.js\?v=(\w+)/.exec(html); return m ? m[1] : ''; }
  var myVersion = appVersion(document.documentElement.innerHTML);
  var seenVersion = '', seenAt = 0;
  function checkVersion() {
    if (document.hidden || !/^https?:/.test(location.protocol)) return;
    fetch(location.pathname, { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
      var v = appVersion(t);
      if (!v || v === myVersion || sessionStorage.getItem('csboard.reloaded') === v) return;
      // รอให้เห็นเวอร์ชันใหม่ครบ 1 นาทีก่อน กันได้ app.js ตัวเก่าตอน GitHub ยังอัปไฟล์ไม่ครบ
      if (v !== seenVersion) { seenVersion = v; seenAt = Date.now(); return; }
      if (Date.now() - seenAt < 55000) return;
      if (Object.keys(saving).length || !$('panel').classList.contains('hidden') || !$('gate').classList.contains('hidden')) return;
      sessionStorage.setItem('csboard.reloaded', v); // โหลดใหม่ครั้งเดียวต่อเวอร์ชัน กันวนซ้ำ
      location.reload();
    }).catch(function () { /* ลองใหม่รอบหน้า */ });
  }
  setInterval(checkVersion, 60000);
  document.addEventListener('visibilitychange', checkVersion);

  // ขึ้นวันใหม่แล้วให้ "วันนี้" เลื่อนตาม ถ้ากำลังดูวันนี้อยู่
  var lastToday = todayKey();
  setInterval(function () { var t = todayKey(); if (t !== lastToday) { if (state.date === lastToday) set({ date: t }); lastToday = t; } }, 60000);
})();
