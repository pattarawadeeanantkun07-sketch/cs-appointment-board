/**
 * ตารางนัดหมาย CS — ตัวดึงข้อมูลจาก Google Sheets (Google Apps Script)
 *
 * วิธีใช้: คัดลอกไฟล์นี้ทั้งหมดไปวางใน https://script.google.com (โปรเจกต์ใหม่)
 * แล้วทำตามขั้นตอนใน README.md
 *
 * สคริปต์นี้อ่านชีตรายเดือน (July, August, ... December, January ...) ของทั้ง 2 ไฟล์
 * หยิบเฉพาะแถวที่มี "วันที่นัด" อยู่ในช่วงวันที่กำหนด แล้วส่งออกเป็น JSON ให้หน้าเว็บ
 * ส่งออกเฉพาะข้อมูลที่จำเป็น ไม่ส่งเบอร์โทร / เลขตัวถัง และย่อนามสกุลลูกค้า
 */

// ===================== ตั้งค่า (แก้ได้) =====================

// รหัสเข้าดูข้อมูล: ตั้งเองได้ แล้วบอกแอดมินที่ต้องดู (หน้าเว็บจะถามรหัสนี้ครั้งแรก)
const ACCESS_CODE = 'เปลี่ยนเป็นรหัสของคุณ';

// ไฟล์ Google Sheets ที่จะอ่าน (ID คือส่วนกลางของลิงก์ docs.google.com/spreadsheets/d/<ID>/edit)
const SOURCES = [
  { brand: 'Panda Motor', id: 'ใส่-ID-ไฟล์-Panda-Motor' },
  { brand: 'Santormotor', id: 'ใส่-ID-ไฟล์-Santormotor' },
];

// ช่วงวันที่ที่ส่งให้หน้าเว็บ (นับจากวันนี้)
const DAYS_BACK = 14;
const DAYS_AHEAD = 60;

// ข้อมูลเก่าได้ไม่เกินกี่วินาที ก่อนจะอ่านชีตใหม่
const CACHE_SECONDS = 45;

// ชีตที่ไม่ต้องอ่าน (เป็นสำเนา/สรุป ซึ่งจะทำให้นับซ้ำ)
const SKIP_SHEETS = ['All Data', 'Appointment', 'Dashboard', 'Dashboard.', 'Dashborad', 'Copy of Dashboard'];

// สถานะที่ไม่ต้องแสดง (ไม่กินคิว)
const SKIP_STATUS = ['ยกเลิก', 'เปลี่ยนถ่ายภายนอก', 'ไม่สะดวกเดินทาง'];

const TZ = 'Asia/Bangkok';

// ===================== ส่วนทำงาน (ไม่ต้องแก้) =====================

function doGet(e) {
  const key = (e && e.parameter && e.parameter.key) || '';
  if (key !== ACCESS_CODE) {
    return json_({ ok: false, error: 'unauthorized' });
  }
  try {
    return json_(getData_());
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** กดรันฟังก์ชันนี้ 1 ครั้งในหน้า Apps Script เพื่ออนุญาตสิทธิ์ และทดสอบว่าอ่านข้อมูลได้ */
function testRun() {
  const data = buildData_();
  Logger.log('อ่านได้ทั้งหมด %s นัดหมาย (ช่วง %s ถึง %s)', data.items.length, data.from, data.to);
  data.sources.forEach(function (s) { Logger.log('%s: %s นัด จากชีต %s', s.brand, s.count, s.sheets.join(', ')); });
}

function getData_() {
  const cache = CacheService.getScriptCache();
  const cached = readCache_(cache);
  const now = Date.now();
  if (cached && now - cached.builtAt < CACHE_SECONDS * 1000) return cached;

  // ให้มีแค่คำขอเดียวที่อ่านชีตใหม่ คำขออื่นใช้ข้อมูลล่าสุดที่มีไปก่อน
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(cached ? 0 : 25000)) return cached || { ok: false, error: 'busy' };
  try {
    const again = readCache_(cache);
    if (again && Date.now() - again.builtAt < CACHE_SECONDS * 1000) return again;
    const data = buildData_();
    writeCache_(cache, data);
    return data;
  } finally {
    lock.releaseLock();
  }
}

function buildData_() {
  const today = new Date();
  const from = addDays_(today, -DAYS_BACK);
  const to = addDays_(today, DAYS_AHEAD);
  const fromKey = fmtDate_(from);
  const toKey = fmtDate_(to);

  const items = [];
  const seen = {};
  const sources = [];

  SOURCES.forEach(function (src, bIdx) {
    const info = { brand: src.brand, count: 0, sheets: [] };
    sources.push(info);
    const ss = SpreadsheetApp.openById(src.id);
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
      const cBranch2 = col('สาขาเปลี่ยนถ่าย');
      const cBranch = cBranch2 >= 0 ? cBranch2 : 3; // คอลัมน์ D = สาขาที่เข้ารับบริการ

      const width = Math.max(cDate, cTime, cStatus, cResult, cName, cModel, cItem, cStaff, cBranch) + 1;
      const values = sh.getRange(2, 1, lastRow - 1, width).getValues();
      let n = 0;

      for (let i = 0; i < values.length; i++) {
        const r = values[i];
        const dKey = parseDate_(r[cDate]);
        if (!dKey || dKey < fromKey || dKey > toKey) continue;
        const status = cStatus >= 0 ? clean_(r[cStatus]) : '';
        if (SKIP_STATUS.indexOf(status) >= 0) continue;

        const branch = clean_(r[cBranch]) || clean_(r[0]);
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
        });
        n++;
      }
      if (n) info.sheets.push(name + ' (' + n + ')');
      info.count += n;
    });
  });

  items.sort(function (a, b) { return (a.d + a.t).localeCompare(b.d + b.t); });
  return {
    ok: true,
    builtAt: Date.now(),
    updated: Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"),
    from: fromKey,
    to: toKey,
    brands: SOURCES.map(function (s) { return s.brand; }),
    sources: sources,
    items: items,
  };
}

// ---------- ตัวช่วย ----------

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function clean_(v) {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function addDays_(d, n) {
  const x = new Date(d.getTime());
  x.setDate(x.getDate() + n);
  return x;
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
