/**
 * ══════════════════════════════════════════════════════════
 *  交易試算 App → Google Sheets 接收端  v3
 * ══════════════════════════════════════════════════════════
 *
 * 設計原則：欄位順序不是資料格式，JSON 才是真相。
 *
 *   1. 所有讀寫都依「表頭名稱」對應，不看欄位位置。
 *      → 你在試算表裡插欄、搬欄、改順序，都不會壞。
 *   2. 每一列都存一份完整的原始 JSON（_json 欄）。
 *      → 未來新增欄位時，舊資料仍可完整還原。
 *   3. 以「紀錄ID」做 upsert。
 *      → 同一筆重複送出會更新，不會產生重複列。
 *   4. rebuild() 可依目前表頭，把所有舊資料重新展開一次。
 *
 * ── 部署步驟 ──────────────────────────────────────────────
 *   1. 開啟你的試算表 → 擴充功能 → Apps Script
 *   2. 貼上本檔全部內容並儲存
 *   3. 執行一次 setup()，授權後會建立或補齊三張工作表
 *   4. 部署 → 新增部署作業 → 類型「網頁應用程式」
 *        執行身分：我
 *        具有存取權的使用者：任何人
 *   5. 複製 /exec 網址，貼進 App 的「Google Sheets 同步」欄位
 *
 * ── 日後要新增欄位 ────────────────────────────────────────
 *   1. 在下方 SCHEMA 的對應陣列加入欄位名稱
 *   2. 在 FIELDS 加入該欄位的取值方式
 *   3. 執行 setup() 補上表頭，再執行 rebuild() 重新展開舊資料
 *
 * ── 注意 ──────────────────────────────────────────────────
 *   App 以 no-cors 送出，瀏覽器收不到回應。
 *   「測試連線」只代表已送出，請直接到試算表確認。
 * ══════════════════════════════════════════════════════════
 */

const TZ = 'Asia/Taipei';
const SCHEMA_VERSION = 3;

const ID_HEADER   = '紀錄ID';
const JSON_HEADER = '_json';

/** 欄位定義：必須與 Excel 檔及 App 一致 */
const SCHEMA = {
  watch: {
    name: '觀察名單',
    headers: ['建立日', '代號', '名稱', '計畫進場價', '停損價', '目標價',
              '每股風險', '風報比', '建議張數', '技術訊號', '風險把關',
              '勾選項目', ID_HEADER, JSON_HEADER]
  },
  hold: {
    name: '持股中',
    headers: ['買入日', '代號', '名稱', '實際成交價', '張數', '停損價', '目標價',
              '實際風報比', '部位市值', '最大虧損', '現價', '浮動損益',
              '勾選項目', ID_HEADER, JSON_HEADER]
  },
  closed: {
    name: '已平倉檢討',
    headers: ['代號', '名稱', '進場日', '出場日', '張數', '進場價', '出場價',
              '原訂停損', '原訂目標', '損益金額', '報酬率', 'R倍數',
              '出場原因', '有守紀律?', '當初理由對嗎', '學到什麼',
              '進場時勾選項目', ID_HEADER, JSON_HEADER]
  }
};

/** 檢核項目代碼 → 中文標籤 */
const LABELS = {
  macd: 'MACD金叉', zero: 'DIF零軸上', ma: '均線多頭', q: '季線向上',
  vol: '突破帶量', brk: '站上箱頂', hh: '頭頭高', rs: '強於大盤',
  dev: '乖離未過大', mkt: '大盤健康', struct: '停損有結構',
  div: '非同族群', liq: '流動性足'
};

/** 數值格式：欄位名稱 → 格式字串 */
const FORMATS = {
  '損益金額': '#,##0', '報酬率': '0.00%', 'R倍數': '0.00',
  '部位市值': '#,##0', '最大虧損': '#,##0', '浮動損益': '#,##0',
  '風報比': '0.00', '實際風報比': '0.00', '每股風險': '0.00', '建議張數': '0.0'
};

/* ── 工具 ──────────────────────────────────────────────── */

function n_(v) { const x = Number(v); return isFinite(x) ? x : ''; }

function tags_(checks) {
  if (!checks) return '';
  return Object.keys(checks)
    .filter(function (k) { return checks[k]; })
    .map(function (k) { return LABELS[k] || k; })
    .join('、');
}

function todayStr_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy/MM/dd');
}

/**
 * 取值規則：欄位名稱 → 從資料物件取出對應值的函式
 * rebuild() 會用同一組規則重新展開 _json，所以兩邊永遠一致。
 */
const FIELDS = {
  watch: {
    '建立日':     function (d) { return d.at || todayStr_(); },
    '代號':       function (d) { return d.code || ''; },
    '名稱':       function (d) { return d.name || ''; },
    '計畫進場價': function (d) { return n_(d.entry); },
    '停損價':     function (d) { return n_(d.stop); },
    '目標價':     function (d) { return n_(d.target); },
    '每股風險':   function (d) { return n_(d.entry - d.stop); },
    '風報比':     function (d) { return n_(d.rr); },
    '建議張數':   function (d) { return n_(d.lots); },
    '技術訊號':   function (d) { return (d.sig != null ? d.sig : '') + '/8'; },
    '風險把關':   function (d) { return (d.gate != null ? d.gate : '') + '/5'; },
    '勾選項目':   function (d) { return tags_(d.checks); }
  },
  hold: {
    '買入日':     function (d) { return d.buyDate || todayStr_(); },
    '代號':       function (d) { return d.code || ''; },
    '名稱':       function (d) { return d.name || ''; },
    '實際成交價': function (d) { return n_(d.actualEntry); },
    '張數':       function (d) { return n_(d.actualLots); },
    '停損價':     function (d) { return n_(d.stop); },
    '目標價':     function (d) { return n_(d.target); },
    '實際風報比': function (d) {
      const v = (d.target - d.actualEntry) / (d.actualEntry - d.stop);
      return isFinite(v) ? Number(v.toFixed(2)) : '';
    },
    '部位市值':   function (d) { return n_(d.actualEntry * d.actualLots * 1000); },
    '最大虧損':   function (d) { return n_((d.actualEntry - d.stop) * d.actualLots * 1000); },
    '現價':       function (d) { return n_(d.current != null ? d.current : d.actualEntry); },
    '浮動損益':   function (d) {
      const cur = d.current != null ? d.current : d.actualEntry;
      return n_((cur - d.actualEntry) * d.actualLots * 1000);
    },
    '勾選項目':   function (d) { return tags_(d.checks); }
  },
  closed: {
    '代號':     function (d) { return d.code || ''; },
    '名稱':     function (d) { return d.name || ''; },
    '進場日':   function (d) { return d.buyDate || ''; },
    '出場日':   function (d) { return d.exitDate || todayStr_(); },
    '張數':     function (d) { return n_(d.actualLots); },
    '進場價':   function (d) { return n_(d.actualEntry); },
    '出場價':   function (d) { return n_(d.exitPrice); },
    '原訂停損': function (d) { return n_(d.stop); },
    '原訂目標': function (d) { return n_(d.target); },
    '損益金額': function (d) { return n_(d.pl); },
    '報酬率':   function (d) { return n_(d.ret); },
    'R倍數':    function (d) {
      return isFinite(d.rMultiple) ? Number(Number(d.rMultiple).toFixed(2)) : '';
    },
    '出場原因':     function (d) { return (d.reflect || {}).reason || ''; },
    '有守紀律?':    function (d) { return (d.reflect || {}).discipline || ''; },
    '當初理由對嗎': function (d) { return (d.reflect || {}).thesis || ''; },
    '學到什麼':     function (d) { return (d.reflect || {}).lesson || ''; },
    '進場時勾選項目': function (d) { return tags_(d.checks); }
  }
};

/* ── 表頭對應 ──────────────────────────────────────────── */

function headerMap_(sh) {
  const last = sh.getLastColumn();
  if (last < 1) return {};
  const row = sh.getRange(1, 1, 1, last).getValues()[0];
  const map = {};
  for (let i = 0; i < row.length; i++) {
    const name = String(row[i]).trim();
    if (name) map[name] = i + 1;
  }
  return map;
}

/** 依目前表頭組出一整列的值 */
function buildRow_(key, sh, data) {
  const map = headerMap_(sh);
  const width = sh.getLastColumn();
  const row = new Array(width).fill('');
  const getters = FIELDS[key];

  Object.keys(map).forEach(function (header) {
    const idx = map[header] - 1;
    if (header === ID_HEADER) { row[idx] = data.id || ''; return; }
    if (header === JSON_HEADER) {
      row[idx] = JSON.stringify(Object.assign({ v: SCHEMA_VERSION }, data));
      return;
    }
    if (getters[header]) {
      try { row[idx] = getters[header](data); } catch (err) { row[idx] = ''; }
    }
    // 表頭有、但 FIELDS 沒定義的欄位 → 留空，不覆蓋既有手填內容
  });
  return { row: row, map: map };
}

function findRow_(sh, id) {
  const map = headerMap_(sh);
  const idCol = map[ID_HEADER];
  if (!idCol || !id || sh.getLastRow() < 2) return 0;
  const vals = sh.getRange(2, idCol, sh.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

/** 寫入或更新一列。已存在同 ID 則更新，否則新增。 */
function upsert_(key, data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SCHEMA[key].name);
  if (!sh) throw new Error('找不到工作表：' + SCHEMA[key].name);

  const built = buildRow_(key, sh, data);
  const existing = findRow_(sh, data.id);

  if (existing) {
    // 更新時保留使用者在試算表手填、但 FIELDS 未涵蓋的欄位
    const old = sh.getRange(existing, 1, 1, built.row.length).getValues()[0];
    const getters = FIELDS[key];
    Object.keys(built.map).forEach(function (h) {
      const i = built.map[h] - 1;
      if (h !== ID_HEADER && h !== JSON_HEADER && !getters[h]) built.row[i] = old[i];
    });
    sh.getRange(existing, 1, 1, built.row.length).setValues([built.row]);
    return existing;
  }
  sh.appendRow(built.row);
  return sh.getLastRow();
}

function removeById_(key, id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SCHEMA[key].name);
  if (!sh) return;
  const r = findRow_(sh, id);
  if (r) sh.deleteRow(r);
}

/* ── 建置 ──────────────────────────────────────────────── */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const report = [];

  Object.keys(SCHEMA).forEach(function (key) {
    const cfg = SCHEMA[key];
    let sh = ss.getSheetByName(cfg.name);
    if (!sh) { sh = ss.insertSheet(cfg.name); report.push('建立 ' + cfg.name); }

    let map = headerMap_(sh);
    if (Object.keys(map).length === 0) {
      sh.getRange(1, 1, 1, cfg.headers.length).setValues([cfg.headers]);
    } else {
      // 只補上缺少的欄位，不動既有順序
      const missing = cfg.headers.filter(function (h) { return !map[h]; });
      if (missing.length) {
        sh.getRange(1, sh.getLastColumn() + 1, 1, missing.length).setValues([missing]);
        report.push(cfg.name + ' 補上欄位：' + missing.join('、'));
      }
    }

    map = headerMap_(sh);
    sh.getRange(1, 1, 1, sh.getLastColumn())
      .setFontWeight('bold').setBackground('#1F3864').setFontColor('#FFFFFF')
      .setVerticalAlignment('middle').setWrap(true);
    sh.setFrozenRows(1);

    // 系統欄隱藏、數值格式
    [ID_HEADER, JSON_HEADER].forEach(function (h) { if (map[h]) sh.hideColumns(map[h]); });
    Object.keys(FORMATS).forEach(function (h) {
      if (map[h]) sh.getRange(2, map[h], 2000, 1).setNumberFormat(FORMATS[h]);
    });
  });

  const def = ss.getSheetByName('工作表1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 3 && def.getLastRow() === 0) ss.deleteSheet(def);

  const msg = report.length ? report.join('\n') : '三張工作表皆已就緒，無需異動';
  SpreadsheetApp.getActive().toast(msg, '設定完成', 8);
  return msg;
}

/**
 * 依目前表頭，把所有舊資料重新展開一次。
 * 新增欄位後執行，舊紀錄會自動補上新欄位的值（能從 _json 算出來的部分）。
 * 手填欄位（出場原因、學到什麼等）會原樣保留。
 */
function rebuild() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let total = 0;

  Object.keys(SCHEMA).forEach(function (key) {
    const sh = ss.getSheetByName(SCHEMA[key].name);
    if (!sh || sh.getLastRow() < 2) return;
    const map = headerMap_(sh);
    const jsonCol = map[JSON_HEADER];
    if (!jsonCol) return;

    const nRows = sh.getLastRow() - 1;
    const width = sh.getLastColumn();
    const all = sh.getRange(2, 1, nRows, width).getValues();

    for (let i = 0; i < all.length; i++) {
      const raw = all[i][jsonCol - 1];
      if (!raw) continue;
      let data;
      try { data = JSON.parse(raw); } catch (err) { continue; }

      // 手填欄位以試算表現值為準，回寫進 data 再重建
      if (key === 'closed') {
        data.reflect = data.reflect || {};
        const pick = { '出場原因': 'reason', '有守紀律?': 'discipline',
                       '當初理由對嗎': 'thesis', '學到什麼': 'lesson' };
        Object.keys(pick).forEach(function (h) {
          if (map[h]) data.reflect[pick[h]] = all[i][map[h] - 1] || '';
        });
      }

      const built = buildRow_(key, sh, data);
      // 保留 FIELDS 未涵蓋的欄位原值
      const getters = FIELDS[key];
      Object.keys(built.map).forEach(function (h) {
        const idx = built.map[h] - 1;
        if (h !== ID_HEADER && h !== JSON_HEADER && !getters[h]) built.row[idx] = all[i][idx];
      });
      all[i] = built.row;
      total++;
    }
    sh.getRange(2, 1, nRows, width).setValues(all);
  });

  const msg = '已重新展開 ' + total + ' 筆資料';
  SpreadsheetApp.getActive().toast(msg, 'rebuild 完成', 8);
  return msg;
}

/* ── 接收端 ────────────────────────────────────────────── */

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const d = JSON.parse(e.postData.contents);

    switch (d.action) {
      case 'test':
        SpreadsheetApp.getActiveSpreadsheet()
          .getSheetByName(SCHEMA.watch.name)
          .appendRow([todayStr_(), '', '連線測試 v' + SCHEMA_VERSION + '，確認後可刪除此列']);
        break;

      case 'watch':
        upsert_('watch', d);
        break;

      case 'buy':
        upsert_('hold', d);
        removeById_('watch', d.id);
        break;

      case 'sell':
        upsert_('closed', d);
        removeById_('hold', d.id);
        break;

      case 'reflect':
        upsert_('closed', d);
        break;
    }

    return ContentService.createTextOutput(JSON.stringify({ ok: true, v: SCHEMA_VERSION }))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    console.error(err);
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function doGet() {
  return ContentService.createTextOutput('交易試算 App 接收端 v' + SCHEMA_VERSION + ' 運作中');
}

/** 選單：方便從試算表直接執行 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('交易紀錄')
    .addItem('建立／補齊工作表 (setup)', 'setup')
    .addItem('重新展開所有資料 (rebuild)', 'rebuild')
    .addToUi();
}
