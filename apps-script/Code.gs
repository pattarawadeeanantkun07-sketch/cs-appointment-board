/**
 * ตารางนัดหมาย CS — ตัวดึงข้อมูลจาก Google Sheets (Google Apps Script)
 *
 * วิธีใช้: คัดลอกไฟล์นี้ทั้งหมดไปวางใน https://script.google.com (โปรเจกต์ใหม่)
 * แล้วทำตามขั้นตอนใน README.md
 *
 * สคริปต์นี้อ่านชีตรายเดือน (July, August, ... December, January ...) ของทั้ง 2 ไฟล์
 * หยิบเฉพาะแถวที่มี "วันที่นัด" อยู่ในช่วงวันที่กำหนด แล้วส่งออกเป็น JSON ให้หน้าเว็บ
 * - หน้าตารางนัด: ส่งเฉพาะข้อมูลที่จำเป็น ไม่มีเบอร์โทร / เลขตัวถัง และย่อนามสกุลลูกค้า
 * - หน้าโทรคอนเฟิร์ม: ส่งรายละเอียดเต็ม (มีเบอร์โทร) ทีละวัน และบันทึกสถานะนัดหมายกลับลงชีตได้
 */

// ===================== ตั้งค่า (แก้ได้) =====================

// รหัสเข้าดูข้อมูล: ตั้งเองได้ แล้วบอกแอดมินที่ต้องดู (หน้าเว็บจะถามรหัสนี้ครั้งแรก)
const ACCESS_CODE = 'เปลี่ยนเป็นรหัสของคุณ';

// ไฟล์ Google Sheets ที่จะอ่าน (ID คือส่วนกลางของลิงก์ docs.google.com/spreadsheets/d/<ID>/edit)
const SOURCES = [
  { brand: 'Panda Motor', id: 'ใส่-ID-ไฟล์-Panda-Motor' },
  { brand: 'Santormotor', id: 'ใส่-ID-ไฟล์-Santormotor' },
];

// ไฟล์ KPI ที่มีผล มา / ไม่มา ของแต่ละนัด (อ่านอย่างเดียว จับคู่ด้วยเบอร์โทร + วันที่นัด)
const OUTCOME_ID = 'ใส่-ID-ไฟล์-KPI';
const OUTCOME_SHEET = 'All Data';

// ช่วงข้อมูลที่ส่งให้หน้าเว็บ นับเป็นเดือนเต็ม (มุมมองรายเดือนต้องมีข้อมูลครบเดือน)
const MONTHS_BACK = 1;  // เดือนก่อนหน้ากี่เดือน
const MONTHS_AHEAD = 2; // เดือนถัดไปกี่เดือน

// ข้อมูลเก่าได้ไม่เกินกี่วินาที ก่อนจะอ่านชีตใหม่
const CACHE_SECONDS = 45;

// ชีตที่ไม่ต้องอ่าน (เป็นสำเนา/สรุป ซึ่งจะทำให้นับซ้ำ)
const SKIP_SHEETS = ['All Data', 'Appointment', 'Dashboard', 'Dashboard.', 'Dashborad', 'Copy of Dashboard'];

// สถานะที่ไม่ต้องแสดง (ไม่กินคิว)
const SKIP_STATUS = ['ยกเลิก', 'เปลี่ยนถ่ายภายนอก', 'ไม่สะดวกเดินทาง'];

// ชีตและหัวคอลัมน์ที่เก็บรายชื่อสาขาที่ถูกต้อง (บอร์ดแสดงเฉพาะสาขาในรายการนี้)
const BRANCH_SHEET = 'Dropdown';
const BRANCH_HEADER = 'สาขา';

const TZ = 'Asia/Bangkok';

// ===================== ส่วนทำงาน (ไม่ต้องแก้) =====================

function doGet(e) {
  const key = (e && e.parameter && e.parameter.key) || '';
  if (key !== ACCESS_CODE) {
    return json_({ ok: false, error: 'unauthorized' });
  }
  try {
    const action = e.parameter.action || 'list';
    if (action === 'day') return json_(getDay_(e.parameter.date));
    if (action === 'set') return json_(setStatus_(e.parameter));
    if (action === 'confirm') return json_(setConfirm_(e.parameter));
    return json_(publicView_(getData_()));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** กดรันฟังก์ชันนี้ 1 ครั้งในหน้า Apps Script เพื่ออนุญาตสิทธิ์ และทดสอบว่าอ่านข้อมูลได้ */
function testRun() {
  const sh = confirmSheet_(true);
  Logger.log('ไฟล์เก็บผลโทรคอนเฟิร์ม: %s', sh.getParent().getUrl());
  const data = buildData_();
  Logger.log('อ่านได้ทั้งหมด %s นัดหมาย (ช่วง %s ถึง %s)', data.items.length, data.from, data.to);
  Logger.log('ผลมา/ไม่มา จากไฟล์ KPI: %s', JSON.stringify(data.outcome));
  data.sources.forEach(function (s) { Logger.log('%s: %s นัด จากชีต %s', s.brand, s.count, s.sheets.join(', '));
    Logger.log('%s: รายชื่อสาขาจากชีต %s = %s สาขา', s.brand, BRANCH_SHEET, s.branches || 'ไม่พบ (ไม่กรองสาขา)'); });
}

function getData_() {
  return applyRecent_(loadData_());
}

function loadData_() {
  const cache = CacheService.getScriptCache();
  const cached = readCache_(cache);
  const now = Date.now();
  if (cached && now - cached.builtAt < CACHE_SECONDS * 1000) return cached;

  // ให้มีแค่คำขอเดียวที่อ่านชีตใหม่ คำขออื่นใช้ข้อมูลล่าสุดที่มีไปก่อน
  // (ใช้ป้ายในแคชแทนการล็อก เพื่อไม่ให้ปุ่มบันทึกต้องรอ)
  if (cached && cache.get('bld')) return cached;
  cache.put('bld', '1', 150);
  try {
    const data = buildData_();
    writeCache_(cache, data);
    return data;
  } finally {
    cache.remove('bld');
  }
}

function buildData_() {
  const ym = fmtDate_(new Date()).split('-');
  const fromKey = monthKey_(+ym[0], +ym[1] - MONTHS_BACK) + '-01';
  const toKey = monthEndKey_(monthKey_(+ym[0], +ym[1] + MONTHS_AHEAD));

  const items = [];
  const seen = {};
  const sources = [];
  const branchList = []; // รายชื่อสาขาจากชีต Dropdown (ให้บอร์ดแสดงทุกสาขา แม้ยังไม่มีนัด)

  SOURCES.forEach(function (src, bIdx) {
    const info = { brand: src.brand, count: 0, sheets: [] };
    sources.push(info);
    const ss = SpreadsheetApp.openById(src.id);
    const branches = branchList_(ss);
    info.branches = branches ? Object.keys(branches).length : 0;
    if (branches) Object.keys(branches).forEach(function (k) { branchList.push({ b: bIdx, br: branches[k] }); });
    ss.getSheets().forEach(function (sh) {
      const name = sh.getName();
      if (SKIP_SHEETS.indexOf(name) >= 0) return;
      const lastRow = sh.getLastRow();
      const lastCol = Math.min(sh.getLastColumn(), 60);
      if (lastRow < 2 || lastCol < 4) return;

      const header = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) {
        return String(h).replace(/\s+/g, '');
      });
      const col = function (label) { return header.indexOf(label.replace(/\s+/g, '')); };
      const cDate = col('วันที่นัด');
      const cTime = col('เวลานัดหมาย');
      if (cDate < 0 || cTime < 0) return; // ไม่ใช่ชีตรายงานรายเดือน

      const cStatus = col('สถานะนัดหมาย');
      const cResult = col('ผลการโทร');
      const cName = col('ชื่อ-นามสกุล');
      const cModel = col('รุ่นรถ');
      const cItem = col('รายการ');
      const cStaff = col('ผู้บันทึก');
      const cPhone = col('เบอร์โทร');
      const cVin = col('หมายเลขตัวถัง');
      const cPlate = col('ทะเบียน');
      const cMile = col('เลขไมล์ปัจจุบัน');
      const cNote = col('หมายเหตุ2') >= 0 ? col('หมายเหตุ2') : header.lastIndexOf('หมายเหตุ');
      const cBranch2 = col('สาขาเปลี่ยนถ่าย');
      const cBranch = cBranch2 >= 0 ? cBranch2 : 3; // คอลัมน์ D = สาขาที่เข้ารับบริการ

      const width = Math.max(cDate, cTime, cStatus, cResult, cName, cModel, cItem, cStaff, cBranch, cPhone, cVin, cPlate, cMile, cNote) + 1;
      const get = function (r, c) { return c >= 0 ? clean_(r[c]) : ''; };
      const values = sh.getRange(2, 1, lastRow - 1, width).getValues();
      let n = 0;

      for (let i = 0; i < values.length; i++) {
        const r = values[i];
        const dKey = parseDate_(r[cDate]);
        if (!dKey || dKey < fromKey || dKey > toKey) continue;
        const status = cStatus >= 0 ? clean_(r[cStatus]) : '';
        if (SKIP_STATUS.indexOf(status) >= 0) continue;

        // แสดงเฉพาะชื่อสาขาที่อยู่ในชีต Dropdown ค่าอื่น (เช่นชื่อคน) หรือช่องว่าง = ไม่ระบุสาขา
        const rawBranch = clean_(r[cBranch]);
        const branch = branches ? (branches[branchKey_(rawBranch)] || '') : rawBranch;
        const fullName = cName >= 0 ? clean_(r[cName]) : '';
        const time = parseTime_(r[cTime]);
        const dupKey = [bIdx, dKey, time, branch, fullName].join('|');
        if (seen[dupKey]) continue;
        seen[dupKey] = true;

        items.push({
          b: bIdx,
          br: branch || '(ไม่ระบุสาขา)',
          d: dKey,
          t: time,
          s: status,
          r: cResult >= 0 ? clean_(r[cResult]) : '',
          n: maskName_(fullName),
          m: cModel >= 0 ? clean_(r[cModel]).slice(0, 40) : '',
          it: cItem >= 0 ? clean_(r[cItem]).slice(0, 60) : '',
          st: cStaff >= 0 ? clean_(r[cStaff]) : '',
          // รายละเอียดด้านล่างส่งเฉพาะหน้าโทรคอนเฟิร์ม (ต้องมีรหัส)
          fn: fullName,
          p: get(r, cPhone),
          vin: get(r, cVin),
          pl: get(r, cPlate),
          mi: get(r, cMile).replace(/^0$/, ''),
          nt: get(r, cNote).slice(0, 200),
          ref: [bIdx, name, i + 2, hash_(fullName)].join('|'),
        });
        n++;
      }
      if (n) info.sheets.push(name + ' (' + n + ')');
      info.count += n;
    });
  });

  items.sort(function (a, b) { return (a.d + a.t).localeCompare(b.d + b.t); });

  const outcome = applyOutcome_(items, fromKey, toKey);

  // ผลโทรคอนเฟิร์ม (เก็บในไฟล์ชีตแยก ไม่แตะชีตของ CS)
  const cf = readConfirmLog_();
  items.forEach(function (it) {
    const c = cf[it.ref];
    if (c) { it.cf = c.cf; it.cfBy = c.by; it.cfAt = c.at; }
  });

  return {
    ok: true,
    builtAt: Date.now(),
    updated: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"),
    from: fromKey,
    to: toKey,
    brands: SOURCES.map(function (s) { return s.brand; }),
    sources: sources,
    branchList: branchList,
    outcome: outcome,
    items: items,
  };
}

/**
 * ใส่ผล มา / ไม่มา จากชีต All Data ให้แต่ละนัด (it.o)
 * จับคู่ด้วยเบอร์โทร + วันที่นัด ถ้าไม่เจอใช้ชื่อ + วันที่นัด ถ้าอ่านชีตไม่ได้ บอร์ดยังทำงานต่อโดยใช้สถานะเดิม
 */
function applyOutcome_(items, fromKey, toKey) {
  try {
    const sh = SpreadsheetApp.openById(OUTCOME_ID).getSheetByName(OUTCOME_SHEET);
    if (!sh) throw new Error('ไม่พบชีต ' + OUTCOME_SHEET);
    const values = sh.getDataRange().getValues();
    const header = values[0].map(function (h) { return branchKey_(h); });
    const cDate = header.indexOf('วันที่นัดหมาย');
    const cName = header.indexOf('ชื่อ-สกุลลูกค้า');
    const cPhone = header.indexOf('เบอร์โทร');
    const cStatus = header.indexOf('Status');
    if (cDate < 0 || cName < 0 || cPhone < 0 || cStatus < 0) throw new Error('หัวคอลัมน์ในชีต ' + OUTCOME_SHEET + ' เปลี่ยนไป');

    const found = {};
    // นัดเดียวกันลงไว้หลายแถว: ถ้ามีแถวไหนเป็น "มา" ให้ถือว่ามา
    const put = function (k, s) { if (found[k] !== 'มา') found[k] = s; };
    for (let i = 1; i < values.length; i++) {
      const r = values[i];
      const s = clean_(r[cStatus]);
      if (s !== 'มา' && s !== 'ไม่มา') continue;
      const d = parseDate_(r[cDate]);
      if (!d || d < fromKey || d > toKey) continue;
      phones_(r[cPhone]).forEach(function (p) { put(d + '|' + p, s); });
      const n = nameKey_(r[cName]);
      if (n) put(d + '|' + n, s);
    }

    let matched = 0;
    items.forEach(function (it) {
      const keys = phones_(it.p).concat(nameKey_(it.fn) || []);
      for (let i = 0; i < keys.length; i++) {
        const s = found[it.d + '|' + keys[i]];
        if (s) { it.o = s; matched++; return; }
      }
    });
    return { ok: true, matched: matched };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
}

/** เบอร์โทรทุกเบอร์ในช่อง เหลือ 9 หลักท้าย (กันเลข 0 นำหน้าหาย) */
function phones_(v) {
  const m = String(v || '').replace(/[-\s.]/g, '').match(/\d{9,10}/g) || [];
  return m.map(function (p) { return p.slice(-9); });
}

function nameKey_(v) {
  return branchKey_(v).replace(/^(คุณ|นาย|นางสาว|นาง|น\.ส\.)/, '');
}

// สถานะที่ปุ่มในหน้าโทรคอนเฟิร์มเขียนลงชีตได้
const ALLOWED_STATUS = ['นัดแล้ว-รอเข้าใช้บริการ', 'เข้าใช้บริการแล้ว', 'ไม่มาตามนัด', 'เลื่อนนัด'];
const PRIVATE_FIELDS = ['fn', 'p', 'vin', 'pl', 'mi', 'nt', 'ref', 'cf', 'cfBy', 'cfAt'];
const CONFIRM_RESULTS = ['Confirm นัดหมาย', 'ไม่รับสาย'];
const CONFIRM_HEADER = ['เวลาบันทึก', 'วันที่นัด', 'เวลานัด', 'แบรนด์', 'สาขา', 'ชื่อลูกค้า', 'เบอร์โทร', 'ผลโทรคอนเฟิร์ม', 'ผู้โทร', 'รหัสอ้างอิง'];

/** ไฟล์ชีตสำหรับเก็บผลโทรคอนเฟิร์ม (สร้างให้อัตโนมัติครั้งแรก) */
function confirmSheet_(create) {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('CONFIRM_SHEET_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id).getSheets()[0]; } catch (e) { if (!create) return null; }
  }
  if (!create) return null;
  const ss = SpreadsheetApp.create('ผลโทรคอนเฟิร์มนัด (ตารางนัดหมาย CS)');
  const sh = ss.getSheets()[0];
  sh.setName('บันทึกการโทร');
  sh.appendRow(CONFIRM_HEADER);
  sh.setFrozenRows(1);
  props.setProperty('CONFIRM_SHEET_ID', ss.getId());
  return sh;
}

/** อ่านผลโทรคอนเฟิร์มล่าสุดของแต่ละนัด */
function readConfirmLog_() {
  const out = {};
  const sh = confirmSheet_(false);
  if (!sh || sh.getLastRow() < 2) return out;
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, CONFIRM_HEADER.length).getValues();
  rows.forEach(function (r) {
    const ref = String(r[9] || '');
    if (!ref) return;
    const at = Object.prototype.toString.call(r[0]) === '[object Date]' ? Utilities.formatDate(r[0], TZ, 'HH:mm') : String(r[0]).slice(11, 16);
    out[ref] = { cf: String(r[7] || ''), by: String(r[8] || ''), at: at };
  });
  return out;
}

/** บันทึกผลโทรคอนเฟิร์ม: Confirm นัดหมาย / ไม่รับสาย ('' = ล้างผล) */
function setConfirm_(p) {
  const result = p.result || '';
  if (result && CONFIRM_RESULTS.indexOf(result) < 0) return { ok: false, error: 'ผลการโทรไม่ถูกต้อง' };
  const ref = String(p.ref || '');
  if (ref.split('|').length !== 4) return { ok: false, error: 'ข้อมูลอ้างอิงไม่ถูกต้อง' };
  const caller = String(p.caller || '').slice(0, 40);

  let it = null;
  const data = readCache_(CacheService.getScriptCache());
  if (data && data.items) it = data.items.filter(function (x) { return x.ref === ref; })[0] || null;
  const now = new Date();
  const sh = confirmSheet_(true);
  sh.appendRow([
    now, it ? it.d : '', it ? it.t : '', it ? (SOURCES[it.b] || {}).brand : '', it ? it.br : '',
    it ? it.fn : '', it ? "'" + it.p : '', result || '(ล้างผล)', caller, ref,
  ]);

  const cache = CacheService.getScriptCache();
  let recent = {};
  try { recent = JSON.parse(cache.get('recentCf') || '{}'); } catch (e) { recent = {}; }
  recent[ref] = { cf: result, by: caller, at: Utilities.formatDate(now, TZ, 'HH:mm'), ts: now.getTime() };
  cache.put('recentCf', JSON.stringify(recent), 900);
  return { ok: true, result: result, at: recent[ref].at };
}

/** ข้อมูลสำหรับหน้าตารางนัด: ตัดเบอร์โทรและข้อมูลส่วนตัวออก */
function publicView_(data) {
  if (!data || !data.items) return data;
  const out = {};
  Object.keys(data).forEach(function (k) { out[k] = data[k]; });
  out.items = data.items.map(function (it) {
    const x = {};
    Object.keys(it).forEach(function (k) { if (PRIVATE_FIELDS.indexOf(k) < 0) x[k] = it[k]; });
    return x;
  });
  return out;
}

/** รายละเอียดนัดของวันเดียว สำหรับโทรคอนเฟิร์ม */
function getDay_(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { ok: false, error: 'วันที่ไม่ถูกต้อง' };
  const data = getData_();
  if (!data.ok) return data;
  return {
    ok: true, updated: data.updated, from: data.from, to: data.to, brands: data.brands, date: date,
    branchList: data.branchList || [],
    items: data.items.filter(function (it) { return it.d === date; }),
  };
}

/** บันทึกผลการโทรลงคอลัมน์ "สถานะนัดหมาย" (และวันที่/เวลานัดใหม่ ถ้าเลื่อนนัด) */
function setStatus_(p) {
  const status = p.status || '';
  if (ALLOWED_STATUS.indexOf(status) < 0) return { ok: false, error: 'สถานะไม่ถูกต้อง' };
  const ref = String(p.ref || '').split('|');
  if (ref.length !== 4) return { ok: false, error: 'ข้อมูลอ้างอิงไม่ถูกต้อง' };
  const src = SOURCES[+ref[0]];
  const row = +ref[2];
  if (!src || !(row >= 2)) return { ok: false, error: 'ข้อมูลอ้างอิงไม่ถูกต้อง' };

  let newDate = null, newTime = '';
  if (p.date) {
    const m = String(p.date).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { ok: false, error: 'วันที่นัดใหม่ไม่ถูกต้อง' };
    newDate = new Date(+m[1], +m[2] - 1, +m[3]);
  }
  if (p.time) {
    const t = String(p.time).match(/^(\d{2}):(\d{2})$/);
    if (!t) return { ok: false, error: 'เวลานัดใหม่ไม่ถูกต้อง' };
    newTime = t[1] + '.' + t[2] + ' น.';
  }

  {
    const sh = SpreadsheetApp.openById(src.id).getSheetByName(ref[1]);
    if (!sh) return { ok: false, error: 'ไม่พบชีต ' + ref[1] };
    const lastCol = Math.min(sh.getLastColumn(), 60);
    const header = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) { return String(h).replace(/\s+/g, ''); });
    const cName = header.indexOf('ชื่อ-นามสกุล');
    const cStatus = header.indexOf('สถานะนัดหมาย');
    const cDate = header.indexOf('วันที่นัด');
    const cTime = header.indexOf('เวลานัดหมาย');
    if (cName < 0 || cStatus < 0) return { ok: false, error: 'ไม่พบคอลัมน์ในชีต' };

    // กันเขียนผิดแถว: ชื่อในแถวต้องยังตรงกับตอนที่โหลดหน้า
    const current = clean_(sh.getRange(row, cName + 1).getValue());
    if (hash_(current) !== ref[3]) return { ok: false, error: 'แถวนี้ในชีตถูกแก้หรือย้ายไปแล้ว กรุณากดรีเฟรชแล้วลองใหม่' };

    sh.getRange(row, cStatus + 1).setValue(status);
    if (newDate && cDate >= 0) sh.getRange(row, cDate + 1).setValue(newDate);
    if (newTime && cTime >= 0) sh.getRange(row, cTime + 1).setValue(newTime);
    SpreadsheetApp.flush();

    // จำการบันทึกล่าสุดไว้ 15 นาที แล้วแสดงทับข้อมูลที่อ่านจากชีต
    // (กันกรณีระบบกำลังอ่านชีตชุดเก่าอยู่ตอนกดปุ่ม ทำให้ติ๊กหายเวลารีเฟรช)
    const cache = CacheService.getScriptCache();
    let recent = {};
    try { recent = JSON.parse(cache.get('recent') || '{}'); } catch (e) { recent = {}; }
    recent[p.ref] = { s: status, d: newDate ? fmtDate_(newDate) : '', t: p.time ? String(p.time) : '', at: Date.now() };
    cache.put('recent', JSON.stringify(recent), 900);
    return { ok: true, status: status };
  }
}

function applyRecent_(data) {
  if (!data || !data.items) return data;
  let recent = {};
  try { recent = JSON.parse(CacheService.getScriptCache().get('recent') || '{}'); } catch (e) { return data; }
  let recentCf = {};
  try { recentCf = JSON.parse(CacheService.getScriptCache().get('recentCf') || '{}'); } catch (e) { recentCf = {}; }
  const limit = Date.now() - 15 * 60 * 1000;
  data.items.forEach(function (it) {
    const r = recent[it.ref];
    if (r && r.at >= limit) {
      it.s = r.s;
      if (r.d) it.d = r.d;
      if (r.t) it.t = r.t;
    }
    const c = recentCf[it.ref];
    if (c && c.ts >= limit) { it.cf = c.cf; it.cfBy = c.by; it.cfAt = c.at; }
  });
  return data;
}

function hash_(text) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(text || ''), Utilities.Charset.UTF_8);
  return bytes.slice(0, 4).map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

// ---------- ตัวช่วย ----------

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * อ่านรายชื่อสาขาจากชีต "Dropdown" (คอลัมน์ที่หัวตารางเขียนว่า "สาขา")
 * คืนค่า { ชื่อแบบไม่มีช่องว่าง: ชื่อสาขาตามที่เขียนในชีต } หรือ null ถ้าไม่มีชีต/ไม่มีรายการ
 * (กรณี null บอร์ดจะแสดงค่าในคอลัมน์สาขาตามที่กรอก ไม่กรอง)
 */
function branchList_(ss) {
  const sh = ss.getSheetByName(BRANCH_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  const lastCol = sh.getLastColumn();
  const header = sh.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) { return branchKey_(h); });
  const c = header.indexOf(branchKey_(BRANCH_HEADER));
  if (c < 0) return null;
  const list = {};
  sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getDisplayValues().forEach(function (row) {
    const name = clean_(row[0]);
    if (name) list[branchKey_(name)] = name;
  });
  return Object.keys(list).length ? list : null;
}

function branchKey_(v) {
  return String(v || '').replace(/\s+/g, '');
}

function clean_(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** 'yyyy-MM' โดย m เกิน 12 หรือน้อยกว่า 1 ได้ (ข้ามปีให้เอง) */
function monthKey_(y, m) {
  const n = y * 12 + (m - 1);
  return Math.floor(n / 12) + '-' + pad_(n % 12 + 1);
}

/** 'yyyy-MM' -> วันสุดท้ายของเดือน 'yyyy-MM-dd' */
function monthEndKey_(key) {
  const p = key.split('-');
  return key + '-' + pad_(new Date(Date.UTC(+p[0], +p[1], 0)).getUTCDate());
}

function fmtDate_(d) {
  return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
}

/** คืนค่า 'yyyy-MM-dd' หรือ '' ถ้าอ่านไม่ได้ (รองรับปี พ.ศ.) */
function parseDate_(v) {
  if (v === null || v === undefined || v === '') return '';
  let y, m, d;
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    const s = Utilities.formatDate(v, TZ, 'yyyy-MM-dd').split('-');
    y = +s[0]; m = +s[1]; d = +s[2];
  } else {
    const mt = String(v).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
    if (!mt) return '';
    d = +mt[1]; m = +mt[2]; y = +mt[3];
    if (y < 100) y += y > 50 ? 2500 : 2000;
  }
  if (y > 2400) y -= 543; // ปี พ.ศ. -> ค.ศ.
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return '';
  return y + '-' + pad_(m) + '-' + pad_(d);
}

/** คืนค่า 'HH:mm' หรือ '' ถ้าไม่ระบุเวลา */
function parseTime_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return Utilities.formatDate(v, TZ, 'HH:mm');
  }
  if (typeof v === 'number' && v >= 0 && v < 1) {
    const mins = Math.round(v * 24 * 60);
    return pad_(Math.floor(mins / 60)) + ':' + pad_(mins % 60);
  }
  const mt = String(v).match(/(\d{1,2})\s*[.:]\s*(\d{2})/) || String(v).match(/^\s*(\d{1,2})\s*(?:น|$)/);
  if (!mt) return '';
  const h = +mt[1], mi = mt[2] ? +mt[2] : 0;
  if (h > 23 || mi > 59) return '';
  return pad_(h) + ':' + pad_(mi);
}

function pad_(n) { return (n < 10 ? '0' : '') + n; }

/** "คุณสมชาย ใจดี" -> "สมชาย ใ." */
function maskName_(name) {
  const s = name.replace(/^(คุณ|นาย|นางสาว|นาง|น\.ส\.)\s*/, '').trim();
  if (!s) return '';
  const parts = s.split(' ');
  if (parts.length === 1) return parts[0];
  return parts[0] + ' ' + parts[parts.length - 1].charAt(0) + '.';
}

// ---------- แคช (แบ่งเก็บเป็นก้อน เพราะแคชเก็บได้ก้อนละไม่เกิน 100KB) ----------

function writeCache_(cache, data) {
  const text = JSON.stringify(data);
  const size = 90000;
  const parts = {};
  let n = 0;
  for (let i = 0; i < text.length; i += size) parts['d_' + (n++)] = text.slice(i, i + size);
  parts['d_n'] = String(n);
  cache.putAll(parts, 21600);
}

function readCache_(cache) {
  const n = +(cache.get('d_n') || 0);
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push('d_' + i);
  const got = cache.getAll(keys);
  let text = '';
  for (let i = 0; i < n; i++) {
    if (got['d_' + i] === undefined) return null;
    text += got['d_' + i];
  }
  try { return JSON.parse(text); } catch (e) { return null; }
}
