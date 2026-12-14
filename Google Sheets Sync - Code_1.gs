/**
 * Lalitha Naturals — Shift Register — Google Sheets Cloud Sync
 * =============================================================
 *
 * WHAT THIS IS
 * A tiny free "Google Apps Script Web App" that receives shift records
 * posted by the Shift Register HTML app and appends/updates them as rows
 * in a Google Sheet named "ShiftRegister" (created automatically the first
 * time it runs). This is what makes your shift data reachable from any
 * device — the Sheet lives in your own Google account.
 *
 * ONE-TIME SETUP (do this once; takes about 3 minutes):
 *   1. Go to https://sheets.google.com and create a new, blank Google Sheet
 *      (or open an existing one you want to use for this).
 *   2. In the menu, click Extensions > Apps Script. A code editor opens in
 *      a new tab, with a default empty "Code.gs" file.
 *   3. Select all the placeholder code in that editor and delete it. Paste
 *      in the ENTIRE contents of this file instead.
 *   4. Click the disk/Save icon (or Ctrl/Cmd+S).
 *   5. Click "Deploy" (top-right) > "New deployment".
 *   6. Next to "Select type", click the gear icon and choose "Web app".
 *   7. Fill in:
 *        Description:      Shift Register Sync (or anything you like)
 *        Execute as:        Me (your own Google account)
 *        Who has access:    Anyone with the link
 *      (These exact choices matter — "Execute as: Me" lets the script write
 *      to your Sheet on the app's behalf even though the app itself never
 *      logs into Google, and "Anyone with the link" lets the offline app
 *      call the URL without you having to log in from inside it.)
 *   8. Click "Deploy". The first time, Google will ask you to authorize the
 *      script — click through "Review permissions" > pick your account >
 *      "Advanced" > "Go to (project name) (unsafe)" > "Allow". This warning
 *      is expected and normal for a script you wrote/pasted yourself.
 *   9. Copy the "Web app URL" it gives you (ends in /exec). That is the URL
 *      you paste into the Shift Register app's Settings > Cloud Sync panel.
 *
 * If you ever edit this script again, you must create a NEW deployment (or
 * use "Manage deployments" > edit > "New version") for the changes to take
 * effect on the same URL.
 *
 * WHAT IT STORES
 * Every time a shift is saved in the app (with Cloud Sync turned on), it
 * POSTs the shift's data as JSON here. This script appends one row per
 * shift into a sheet tab named "ShiftRegister", creating that tab and its
 * header row automatically if they don't exist yet. If a row already
 * exists for the same Date + Branch + Shift, it's updated in place instead
 * of duplicated (an "upsert").
 *
 * The display columns cover the most useful fields at a glance. A final
 * "Full Record (JSON)" column also stores the ENTIRE record exactly as
 * received, so nothing is ever lost even if a future version of the app
 * adds fields this script doesn't explicitly list yet.
 *
 * This script also creates two more tabs automatically, the first time each
 * kind of item is synced:
 *   - "ItemCatalog": the Cash Bill's barcode/item catalog (name, MRP, price).
 *   - "DamageExpiryLedger": the Damage/Expiry write-off log (date, item,
 *     qty, reason, loss amount, branch) — a simple record, push-only from
 *     the app, upserted by its own id so re-syncs never duplicate a row.
 *
 * OWNER PIN CHANGE — EMAIL OTP VERIFICATION
 * Changing the app's Owner PIN (Settings > Owner Access) now requires a
 * one-time 6-digit code emailed to the "Owner Email" configured in that
 * same Settings panel, so that simply knowing the current PIN is no longer
 * enough to change it to something else. This script is what sends that
 * email — via MailApp.sendEmail(), which sends as your own Google account
 * for free within Google's normal daily quota — since a static HTML app has
 * no other way to send mail. Two new request types on doPost:
 *   - type: "send_pin_otp"   generates a random 6-digit code, stores it in
 *     Script Properties (PIN_OTP_CODE / PIN_OTP_EXPIRES / PIN_OTP_EMAIL /
 *     PIN_OTP_ATTEMPTS) with a 10-minute expiry, and emails it to the
 *     address the app sends in the request. The code itself is never
 *     echoed back in the HTTP response — only the email carries it.
 *   - type: "verify_pin_otp" checks a submitted code against the stored
 *     one (must match, and not be expired). A correct code is deleted
 *     immediately after use (one-time use). Up to 5 wrong attempts are
 *     allowed before the stored code is invalidated, as a simple brute-
 *     force guard (Apps Script has no built-in rate limiting).
 * Script Properties (not the Sheet) are used because they persist across
 * every future request to this deployment, executing "as Me", which is
 * exactly the shared server-side state a short-lived OTP needs.
 */

var SHEET_NAME = 'ShiftRegister';
var CATALOG_SHEET_NAME = 'ItemCatalog';
var CATALOG_HEADERS = ['barcode', 'name', 'mrp', 'sellingPrice', 'discount', 'discountMode', 'updatedAt'];

function getOrCreateCatalogSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(CATALOG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(CATALOG_SHEET_NAME);
    sheet.appendRow(CATALOG_HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(CATALOG_HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Upserts one catalog item row, keyed on barcode.
 */
function upsertCatalogItem_(item) {
  var sheet = getOrCreateCatalogSheet_();
  var data = sheet.getDataRange().getValues();
  var rowValues = [
    item.barcode || '',
    item.name || '',
    item.mrp != null ? item.mrp : '',
    item.sellingPrice != null ? item.sellingPrice : '',
    item.discount != null ? item.discount : '',
    item.discountMode || '',
    item.updatedAt != null ? item.updatedAt : ''
  ];
  var matchRow = -1;
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(item.barcode)) {
      matchRow = i + 1;
      break;
    }
  }
  if (matchRow > -1) {
    sheet.getRange(matchRow, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }
}

/**
 * Returns all ItemCatalog rows as an array of plain objects.
 */
function getCatalogRecords_() {
  var sheet = getOrCreateCatalogSheet_();
  var data = sheet.getDataRange().getValues();
  var headers = data[0];
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    headers.forEach(function (h, idx) { obj[h] = data[i][idx]; });
    if (obj.barcode) rows.push(obj);
  }
  return rows;
}

var DAMAGE_SHEET_NAME = 'DamageExpiryLedger';
var DAMAGE_HEADERS = ['id', 'date', 'item', 'qty', 'reason', 'note', 'lossAmount', 'branch', 'updatedAt'];

function getOrCreateDamageSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(DAMAGE_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(DAMAGE_SHEET_NAME);
    sheet.appendRow(DAMAGE_HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(DAMAGE_HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Upserts one damage/expiry ledger row, keyed on its unique id
 * (last-write-wins by updatedAt, same pattern as the item catalog).
 */
function upsertDamageEntry_(entry) {
  var sheet = getOrCreateDamageSheet_();
  var data = sheet.getDataRange().getValues();
  var rowValues = [
    entry.id || '',
    entry.date || '',
    entry.item || '',
    entry.qty != null ? entry.qty : '',
    entry.reason || '',
    entry.note || '',
    entry.lossAmount != null ? entry.lossAmount : '',
    entry.branch || '',
    entry.updatedAt != null ? entry.updatedAt : ''
  ];
  var matchRow = -1;
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(entry.id)) {
      matchRow = i + 1;
      break;
    }
  }
  if (matchRow > -1) {
    sheet.getRange(matchRow, 1, 1, rowValues.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }
}

/**
 * Returns all DamageExpiryLedger rows as plain objects — supports the
 * optional ?type=damage pull-merge path on doGet for symmetry with the
 * catalog sync, even though the app itself currently only pushes entries
 * (a logged write-off rarely needs to be pulled back and re-merged the way
 * a shared product catalog does, but the endpoint supports it either way).
 */
function getDamageRecords_() {
  var sheet = getOrCreateDamageSheet_();
  var data = sheet.getDataRange().getValues();
  var headers = data[0];
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var obj = {};
    headers.forEach(function (h, idx) { obj[h] = data[i][idx]; });
    if (obj.id) rows.push(obj);
  }
  return rows;
}

// ---- CASH LOCKER STATE CLOUD SYNC -----------------------------------------
// The Cash Locker (branch cash/denomination stock, soiled notes, transfers,
// vendor payments) used to live only in each device's own browser storage,
// so two devices/people never saw the same numbers. This stores the ENTIRE
// locker state as one JSON blob in a single row of its own sheet tab, keyed
// by a fixed id ("main") since there is only one shared locker state for
// the whole app (it already covers both branches internally). Whichever
// device last pushed a newer "updatedAt" wins — the app does the
// last-write-wins comparison on its side before overwriting its local copy,
// this script just stores/returns whatever it's given/asked for.
var LOCKER_STATE_SHEET_NAME = 'CashLockerState';
var LOCKER_STATE_HEADERS = ['id', 'updatedAt', 'state'];

function getOrCreateLockerStateSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(LOCKER_STATE_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(LOCKER_STATE_SHEET_NAME);
    sheet.appendRow(LOCKER_STATE_HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(LOCKER_STATE_HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Saves the shared Cash Locker state — with two safety checks so a device
 * holding an old or blank copy can never overwrite the real data:
 *  1. payload.baseUpdatedAt = the cloud version this device last loaded or
 *     saved. If the stored copy is newer than that, another device has saved
 *     since → rejected as a conflict (the app then reloads the cloud copy).
 *  2. Older app versions send no baseUpdatedAt: they may not replace a copy
 *     that has more entries than theirs (blocks "blank device" wipes).
 * Every copy that gets replaced is kept in the "CashLockerHistory" tab
 * (newest 300), so any earlier state can be restored.
 */
function lockerEntryCount_(st) {
  st = st || {};
  return ['transactions', 'transfers', 'vendorPayments', 'soiledNotes'].reduce(function (a, k) {
    return a + (Array.isArray(st[k]) ? st[k].length : 0);
  }, 0);
}
function upsertLockerState_(payload) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { ok: false, error: 'busy, try again' }; }
  try {
    var sheet = getOrCreateLockerStateSheet_();
    var data = sheet.getDataRange().getValues();
    var id = payload.id || 'main';
    var incoming = payload.state || {};
    var newUpdatedAt = payload.updatedAt != null ? Number(payload.updatedAt) : Date.now();
    var matchRow = -1, stored = null, storedUpdatedAt = 0;
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][0]) === id) {
        matchRow = i + 1;
        storedUpdatedAt = Number(data[i][1]) || 0;
        try { stored = JSON.parse(data[i][2]); } catch (e) { stored = null; }
        break;
      }
    }
    if (stored) {
      var storedCount = lockerEntryCount_(stored), inCount = lockerEntryCount_(incoming);
      var hasBase = payload.baseUpdatedAt != null && payload.baseUpdatedAt !== '';
      if (hasBase && Number(payload.baseUpdatedAt) < storedUpdatedAt && !payload.force) {
        return { ok: false, type: 'cash_locker', conflict: true, reason: 'newer_in_cloud', updatedAt: storedUpdatedAt };
      }
      if (inCount === 0 && storedCount > 0 && !payload.force) {
        return { ok: false, type: 'cash_locker', conflict: true, reason: 'empty_state', updatedAt: storedUpdatedAt, stored: storedCount };
      }
      if (!hasBase && inCount < storedCount && !payload.force) {
        return { ok: false, type: 'cash_locker', conflict: true, reason: 'fewer_entries', updatedAt: storedUpdatedAt, stored: storedCount, incoming: inCount };
      }
      try {
        var ss = SpreadsheetApp.getActiveSpreadsheet();
        var hist = ss.getSheetByName('CashLockerHistory') || ss.insertSheet('CashLockerHistory');
        if (hist.getLastRow() === 0) { hist.appendRow(['Replaced At', 'updatedAt', 'Entries', 'Gajuwaka ₹', 'Kurmannapalem ₹', 'state']); hist.setFrozenRows(1); }
        var val = function (b) { var V = { n500: 500, n200: 200, n100: 100, n50: 50, n20: 20, n10: 10, c5: 5, c2: 2, c1: 1 }; b = b || {}; return Object.keys(V).reduce(function (a, k) { return a + (Number(b[k]) || 0) * V[k]; }, 0); };
        var br = stored.branches || {};
        hist.appendRow([new Date(), storedUpdatedAt, storedCount, val(br.gajuwaka), val(br.kurmannapalem), JSON.stringify(stored)]);
        var extra = hist.getLastRow() - 1 - 300;
        if (extra > 0) hist.deleteRows(2, extra);
      } catch (histErr) {}
    }
    var rowValues = [id, newUpdatedAt, JSON.stringify(incoming)];
    if (matchRow > -1) sheet.getRange(matchRow, 1, 1, rowValues.length).setValues([rowValues]);
    else sheet.appendRow(rowValues);
    return { ok: true, type: 'cash_locker', updatedAt: newUpdatedAt };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Returns the shared locker state row (id "main") as { id, updatedAt, state },
 * with "state" parsed back into an object — or null if nothing has been
 * pushed yet.
 */
function getLockerState_() {
  var sheet = getOrCreateLockerStateSheet_();
  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    if (String(data[i][0]) === 'main') {
      var parsedState = {};
      try { parsedState = JSON.parse(data[i][2]); } catch (e) {}
      return { id: data[i][0], updatedAt: Number(data[i][1]) || 0, state: parsedState };
    }
  }
  return null;
}

// ---- OWNER PIN CHANGE: EMAIL OTP VERIFICATION -----------------------------
var PIN_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
var PIN_OTP_MAX_ATTEMPTS = 5;

function generateOtpCode_() {
  var n = Math.floor(Math.random() * 1000000);
  var s = String(n);
  while (s.length < 6) s = '0' + s;
  return s;
}

/**
 * Shift Register — Soiled Notes: after the daily shift is final-submitted with
 * soiled (damaged) notes, the app sends type: "soiled_notes_email" with the
 * branch, date, shift, cashier, reason and the per-denomination counts. It is
 * emailed to CASH_ADDED_NOTIFY_EMAIL and logged to a "SoiledNotesLog" sheet.
 */
function sendSoiledNotesEmail_(b) {
  try {
    var store = b.store || {};
    var rows = Array.isArray(b.denominations) ? b.denominations.filter(function (r) { return Number(r.qty) > 0; }) : [];
    if (!rows.length) return { ok: false, error: 'No soiled notes to send.' };
    var subject = 'Soiled notes entry - ' + (b.branch || '') + ' - ' + (b.date || '') + ' - ' + inr_(b.total);
    var text = 'SOILED NOTES ENTRY - DAILY SHIFT REGISTER\n\n' +
      'Store: ' + (store.name || '') + '\n' +
      'Branch: ' + (b.branch || '') + '\n' +
      'Date: ' + (b.date || '') + (b.shift ? ' (' + b.shift + ')' : '') + '\n' +
      'Cashier: ' + (b.cashier || '') + '\n' +
      'Reason / Source: ' + (b.reason || '') + '\n' +
      'Reference: ' + (b.refId || '') + '\n' +
      'Confirmed at: ' + (b.confirmedAt || '') + '\n\n' +
      'DENOMINATIONS\n' +
      rows.map(function (r) { return r.label + ' x ' + r.qty + ' = ' + inr_(r.amount); }).join('\n') +
      '\n\nTOTAL SOILED VALUE: ' + inr_(b.total) + ' (' + (b.totalQty || 0) + ' pcs)\n';
    var td = 'style="padding:6px 10px;border:1px solid #e2e8f0;"';
    var tdr = 'style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;"';
    var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;">' +
      '<h2 style="margin:0 0 4px;color:#b45309;">Soiled Notes Entry - Daily Shift Register</h2>' +
      '<div style="color:#475569;margin-bottom:12px;">' + esc_(store.name) + '</div>' +
      '<table style="border-collapse:collapse;margin-bottom:14px;">' +
        '<tr><td ' + td + '><b>Branch</b></td><td ' + td + '>' + esc_(b.branch) + '</td></tr>' +
        '<tr><td ' + td + '><b>Date</b></td><td ' + td + '>' + esc_(b.date) + (b.shift ? ' (' + esc_(b.shift) + ')' : '') + '</td></tr>' +
        '<tr><td ' + td + '><b>Cashier</b></td><td ' + td + '>' + esc_(b.cashier) + '</td></tr>' +
        '<tr><td ' + td + '><b>Reason / Source</b></td><td ' + td + '>' + esc_(b.reason) + '</td></tr>' +
        '<tr><td ' + td + '><b>Reference</b></td><td ' + td + '>' + esc_(b.refId) + '</td></tr>' +
        '<tr><td ' + td + '><b>Confirmed at</b></td><td ' + td + '>' + esc_(b.confirmedAt) + '</td></tr>' +
      '</table>' +
      '<table style="border-collapse:collapse;min-width:280px;">' +
        '<tr style="background:#0f172a;color:#fff;"><th ' + td + '>Denomination</th><th ' + tdr + '>Qty</th><th ' + tdr + '>Amount</th></tr>' +
        rows.map(function (r) {
          return '<tr><td ' + td + '>' + esc_(r.label) + '</td><td ' + tdr + '>' + esc_(r.qty) + '</td><td ' + tdr + '>' + inr_(r.amount) + '</td></tr>';
        }).join('') +
        '<tr style="background:#fffbeb;font-weight:bold;"><td ' + td + '>TOTAL SOILED</td><td ' + tdr + '>' + esc_(b.totalQty || 0) + '</td><td ' + tdr + '>' + inr_(b.total) + '</td></tr>' +
      '</table></div>';
    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: html });
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName('SoiledNotesLog') || ss.insertSheet('SoiledNotesLog');
      if (sh.getLastRow() === 0) sh.appendRow(['Sent At', 'Date', 'Branch', 'Shift', 'Cashier', 'Reference', 'Reason', 'Denominations', 'Total']);
      sh.appendRow([new Date(), b.date || '', b.branch || '', b.shift || '', b.cashier || '', b.refId || '', b.reason || '',
        rows.map(function (r) { return r.label + 'x' + r.qty; }).join(', '), Number(b.total) || 0]);
    } catch (logErr) {}
    return { ok: true, type: 'soiled_notes_email', emailed: true, to: CASH_ADDED_NOTIFY_EMAIL };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * CASH ADDED — FINAL CONFIRM EMAIL
 * The app's "Final Confirm & Email" button (Cash Added section) posts
 * type: "cash_added_email" with the store, branch, date, shift, cashier,
 * confirmed denominations, total and the locker balance left. The
 * recipient is fixed HERE (not taken from the request) so this Web App
 * can never be used to send mail to anyone else. Each email is also
 * logged to a "CashAddedLog" sheet tab.
 */
var CASH_ADDED_NOTIFY_EMAIL = 'kanthirava.b@gmail.com';

function esc_(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function inr_(n) {
  return '₹' + Number(n || 0).toLocaleString('en-IN');
}

function sendCashAddedEmail_(b) {
  try {
    var store = b.store || {};
    var rows = Array.isArray(b.denominations) ? b.denominations : [];
    var left = Array.isArray(b.lockerLeft) ? b.lockerLeft : [];
    var outside = Array.isArray(b.outsideLocker) ? b.outsideLocker : [];
    if (!rows.length && !(Array.isArray(b.changesSinceLast) && b.changesSinceLast.length)) return { ok: false, error: 'No denominations to send.' };

    var changes = Array.isArray(b.changesSinceLast) ? b.changesSinceLast : [];
    var subject = 'Cash Added confirmed' + (b.isResend ? ' (UPDATED)' : '') + ' - ' + (b.branch || '') + ' - ' + (b.date || '') + ' - ' + inr_(b.total);
    var changeLine_ = function (c) {
      return (c.at ? c.at + ' ' : '') + (c.action || '') + (c.otp ? ' (OTP)' : '') + ': ' + c.label + ' ' + c.fromQty + ' -> ' + c.toQty +
        ' (' + (c.amount >= 0 ? '+' : '-') + inr_(Math.abs(c.amount)) + ')';
    };

    var text = 'CASH ADDED - FINAL CONFIRMATION' + (b.isResend ? ' (UPDATED)' : '') + '\n\n' +
      'Store: ' + (store.name || '') + '\n' +
      (store.address ? 'Address: ' + store.address + '\n' : '') +
      (store.phone ? 'Phone: ' + store.phone + '\n' : '') +
      'Branch: ' + (b.branch || '') + '\n' +
      'Date: ' + (b.date || '') + (b.shift ? ' (' + b.shift + ')' : '') + '\n' +
      'Cashier: ' + (b.cashier || '') + '\n' +
      'Confirmed at: ' + (b.confirmedAt || '') + '\n\n' +
      'DENOMINATIONS\n' +
      rows.map(function (r) { return r.label + ' x ' + r.qty + ' = ' + inr_(r.amount); }).join('\n') +
      '\n\nTOTAL CASH ADDED: ' + inr_(b.total) + '\n';
    if (outside.length) {
      text += '\nNOT FROM LOCKER\n' + outside.map(function (o) {
        return o.denomSummary + ' = ' + inr_(o.amount) + ' | Reason: ' + o.reason + ' | From: ' + o.source;
      }).join('\n') + '\n';
    }
    if (changes.length) {
      text += '\nCHANGES SINCE PREVIOUS FINAL CONFIRM\n' + changes.map(changeLine_).join('\n') + '\n';
    }
    text += '\nLocker balance left (' + (b.branch || '') + '): ' + inr_(b.lockerLeftTotal) + '\n' +
      left.map(function (r) { return r.label + ' x ' + r.qty; }).join(', ') + '\n';

    var td = 'style="padding:6px 10px;border:1px solid #e2e8f0;"';
    var tdr = 'style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;"';
    var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;">' +
      '<h2 style="margin:0 0 4px;color:#065f46;">Cash Added - Final Confirmation' + (b.isResend ? ' (UPDATED)' : '') + '</h2>' +
      '<div style="color:#475569;margin-bottom:12px;">' + esc_(store.name) +
        (store.address ? ' &middot; ' + esc_(store.address) : '') +
        (store.phone ? ' &middot; ' + esc_(store.phone) : '') + '</div>' +
      '<table style="border-collapse:collapse;margin-bottom:14px;">' +
        '<tr><td ' + td + '><b>Branch</b></td><td ' + td + '>' + esc_(b.branch) + '</td></tr>' +
        '<tr><td ' + td + '><b>Date</b></td><td ' + td + '>' + esc_(b.date) + (b.shift ? ' (' + esc_(b.shift) + ')' : '') + '</td></tr>' +
        '<tr><td ' + td + '><b>Cashier</b></td><td ' + td + '>' + esc_(b.cashier) + '</td></tr>' +
        '<tr><td ' + td + '><b>Confirmed at</b></td><td ' + td + '>' + esc_(b.confirmedAt) + '</td></tr>' +
      '</table>' +
      '<table style="border-collapse:collapse;min-width:280px;">' +
        '<tr style="background:#0f172a;color:#fff;"><th ' + td + '>Denomination</th><th ' + tdr + '>Qty</th><th ' + tdr + '>Amount</th></tr>' +
        rows.map(function (r) {
          return '<tr><td ' + td + '>' + esc_(r.label) + '</td><td ' + tdr + '>' + esc_(r.qty) + '</td><td ' + tdr + '>' + inr_(r.amount) + '</td></tr>';
        }).join('') +
        '<tr style="background:#ecfdf5;font-weight:bold;"><td ' + td + ' colspan="2">TOTAL CASH ADDED</td><td ' + tdr + '>' + inr_(b.total) + '</td></tr>' +
      '</table>';
    if (outside.length) {
      html += '<p style="margin:14px 0 4px;color:#b45309;"><b>Not from locker:</b></p><ul style="margin:0;">' +
        outside.map(function (o) {
          return '<li>' + esc_(o.denomSummary) + ' = ' + inr_(o.amount) + ' &mdash; Reason: ' + esc_(o.reason) + ' &mdash; From: ' + esc_(o.source) + '</li>';
        }).join('') + '</ul>';
    }
    if (changes.length) {
      html += '<p style="margin:14px 0 4px;color:#b91c1c;"><b>Changes since previous Final Confirm:</b></p><ul style="margin:0;">' +
        changes.map(function (c) { return '<li>' + esc_(changeLine_(c)) + '</li>'; }).join('') + '</ul>';
    }
    html += '<p style="margin:14px 0 0;color:#475569;">Locker balance left (' + esc_(b.branch) + '): <b>' + inr_(b.lockerLeftTotal) + '</b><br>' +
      esc_(left.map(function (r) { return r.label + ' x ' + r.qty; }).join(', ')) + '</p></div>';

    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: html });
    var emailedTo = CASH_ADDED_NOTIFY_EMAIL;

    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName('CashAddedLog') || ss.insertSheet('CashAddedLog');
      if (sh.getLastRow() === 0) sh.appendRow(['Sent At', 'Date', 'Branch', 'Shift', 'Cashier', 'Denominations', 'Total']);
      sh.appendRow([new Date(), b.date || '', b.branch || '', b.shift || '', b.cashier || '',
        rows.map(function (r) { return r.label + 'x' + r.qty; }).join(', '), Number(b.total) || 0]);
    } catch (logErr) {}

    return { ok: true, type: 'cash_added_email', emailed: true, to: emailedTo };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * CASH ADDED — PER-CHANGE EMAIL
 * Every confirmed Cash Added change (✓ add, lower + ✓, ↺ revert, Clear)
 * is emailed to CASH_ADDED_NOTIFY_EMAIL with what changed, the running
 * Cash Added breakdown and the locker balance left. Also logged to a
 * "CashAddedChanges" sheet tab.
 */
function sendCashAddedChangeEmail_(b) {
  try {
    var changes = Array.isArray(b.changes) ? b.changes : [];
    if (!changes.length) return { ok: false, error: 'No changes to send.' };
    var store = b.store || {};
    var rows = Array.isArray(b.breakdown) ? b.breakdown : [];
    var left = Array.isArray(b.lockerLeft) ? b.lockerLeft : [];
    var action = String(b.action || 'CHANGED').toUpperCase();
    var colour = action === 'ADDED' ? '#047857' : '#b91c1c';
    var net = changes.reduce(function (a, c) { return a + (Number(c.amount) || 0); }, 0);
    var changeTxt = changes.map(function (c) {
      return c.label + ': ' + c.fromQty + ' -> ' + c.toQty + ' (' + (c.deltaQty > 0 ? '+' : '') + c.deltaQty + ' = ' + (c.amount >= 0 ? '+' : '-') + inr_(Math.abs(c.amount)) + ')';
    });
    var subject = 'Cash Added ' + action + (b.otpVerified ? ' (OTP)' : '') + ' - ' + (b.branch || '') + ' - ' +
      (changes.length === 1 ? changes[0].label + ' x ' + Math.abs(changes[0].deltaQty) : changes.length + ' denominations') +
      ' (' + (net >= 0 ? '+' : '-') + inr_(Math.abs(net)) + ')';

    var text = 'CASH ADDED - ' + action + (b.otpVerified ? ' (approved with OTP)' : '') + '\n\n' +
      'Store: ' + (store.name || '') + '\nBranch: ' + (b.branch || '') + '\n' +
      'Date: ' + (b.date || '') + (b.shift ? ' (' + b.shift + ')' : '') + '\n' +
      'Cashier: ' + (b.cashier || '') + '\nTime: ' + (b.at || '') + '\n\n' +
      'CHANGE\n' + changeTxt.join('\n') + '\n\n' +
      'CASH ADDED NOW: ' + inr_(b.cashAddedTotal) + '\n' +
      (rows.length ? rows.map(function (r) { return r.label + ' x ' + r.qty + ' = ' + inr_(r.amount); }).join('\n') : '(none)') + '\n\n' +
      'Locker balance left (' + (b.branch || '') + '): ' + inr_(b.lockerLeftTotal) + '\n' +
      left.map(function (r) { return r.label + ' x ' + r.qty; }).join(', ') + '\n' +
      (b.finalPending ? '\nNOTE: Final Confirm has NOT been pressed for these figures yet.\n' : '');

    var td = 'style="padding:6px 10px;border:1px solid #e2e8f0;"';
    var tdr = 'style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;"';
    var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;">' +
      '<h2 style="margin:0 0 4px;color:' + colour + ';">Cash Added - ' + esc_(action) + (b.otpVerified ? ' <span style="font-size:13px;color:#475569;">(approved with OTP)</span>' : '') + '</h2>' +
      '<div style="color:#475569;margin-bottom:12px;">' + esc_(store.name) + ' &middot; <b>' + esc_(b.branch) + '</b> &middot; ' + esc_(b.date) + (b.shift ? ' (' + esc_(b.shift) + ')' : '') +
        ' &middot; Cashier: ' + esc_(b.cashier) + ' &middot; ' + esc_(b.at) + '</div>' +
      '<table style="border-collapse:collapse;margin-bottom:14px;">' +
        '<tr style="background:#0f172a;color:#fff;"><th ' + td + '>Denomination</th><th ' + tdr + '>Before</th><th ' + tdr + '>After</th><th ' + tdr + '>Change</th><th ' + tdr + '>Amount</th></tr>' +
        changes.map(function (c) {
          return '<tr><td ' + td + '>' + esc_(c.label) + '</td><td ' + tdr + '>' + esc_(c.fromQty) + '</td><td ' + tdr + '>' + esc_(c.toQty) + '</td><td ' + tdr + ' style="color:' + (c.deltaQty > 0 ? '#047857' : '#b91c1c') + ';text-align:right;padding:6px 10px;border:1px solid #e2e8f0;"><b>' + (c.deltaQty > 0 ? '+' : '') + esc_(c.deltaQty) + '</b></td><td ' + tdr + '>' + (c.amount >= 0 ? '+' : '-') + inr_(Math.abs(c.amount)) + '</td></tr>';
        }).join('') +
      '</table>' +
      '<p style="margin:0 0 4px;"><b>Cash Added now: ' + inr_(b.cashAddedTotal) + '</b></p>' +
      '<p style="margin:0 0 12px;color:#475569;">' + (rows.length ? esc_(rows.map(function (r) { return r.label + ' x ' + r.qty; }).join(', ')) : '(none)') + '</p>' +
      '<p style="margin:0;color:#475569;">Locker balance left (' + esc_(b.branch) + '): <b>' + inr_(b.lockerLeftTotal) + '</b><br>' +
        esc_(left.map(function (r) { return r.label + ' x ' + r.qty; }).join(', ')) + '</p>' +
      (b.finalPending ? '<p style="margin:12px 0 0;color:#b45309;"><b>Final Confirm has not been pressed for these figures yet.</b></p>' : '') +
      '</div>';

    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: html });

    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName('CashAddedChanges') || ss.insertSheet('CashAddedChanges');
      if (sh.getLastRow() === 0) sh.appendRow(['Sent At', 'Date', 'Branch', 'Shift', 'Cashier', 'Action', 'OTP', 'Changes', 'Net Amount', 'Cash Added Total']);
      sh.appendRow([new Date(), b.date || '', b.branch || '', b.shift || '', b.cashier || '', action, b.otpVerified ? 'Yes' : '',
        changeTxt.join('; '), net, Number(b.cashAddedTotal) || 0]);
    } catch (logErr) {}

    return { ok: true, type: 'cash_added_change_email', to: CASH_ADDED_NOTIFY_EMAIL };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * LOCKER ENTRY EMAIL — vendor change, branch transfer, Cash In, Cash Out.
 * Sent by ChangeDeno / the Cash Locker right after such an entry is saved.
 * Emailed to CASH_ADDED_NOTIFY_EMAIL and logged in a "LockerEntryLog" tab.
 */
function sendLockerEntryEmail_(b) {
  try {
    var rows = Array.isArray(b.denominations) ? b.denominations.filter(function (r) { return Number(r.qty) > 0; }) : [];
    var kind = String(b.kindLabel || 'Locker entry');
    var sgn = b.direction === 'out' ? '-' : b.direction === 'move' ? '' : '+';
    var subject = kind + ' - ' + (b.storeLine || b.store || '') + ' - ' + inr_(b.amount) + ' - ' + (b.refId || '');
    var lines = [
      ['Entry', kind], ['Reference', b.refId], ['Store', b.storeLine || b.store], ['Date & time', b.when],
      ['Recorded by', b.handler], ['Reason / category', b.category]
    ];
    if (b.remarks) lines.push(['Remarks', b.remarks]);
    (b.extra || []).forEach(function (x) { lines.push([x[0], x[1]]); });
    var text = kind.toUpperCase() + '\n\n' + lines.map(function (l) { return l[0] + ': ' + (l[1] || ''); }).join('\n') +
      '\n\nDENOMINATIONS\n' + rows.map(function (r) { return r.label + ' x ' + r.qty + ' = ' + inr_(r.amount); }).join('\n') +
      '\n\nAMOUNT: ' + sgn + inr_(b.amount) + '\n' +
      (b.balances || []).map(function (x) { return 'Locker balance after - ' + x.store + ': ' + inr_(x.balance); }).join('\n') + '\n';
    var td = 'style="padding:6px 10px;border:1px solid #e2e8f0;"';
    var tdr = 'style="padding:6px 10px;border:1px solid #e2e8f0;text-align:right;"';
    var color = b.direction === 'out' ? '#b91c1c' : b.direction === 'move' ? '#1d4ed8' : '#047857';
    var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;">' +
      '<h2 style="margin:0 0 10px;color:' + color + ';">' + esc_(kind) + ' &mdash; ' + sgn + inr_(b.amount) + '</h2>' +
      '<table style="border-collapse:collapse;margin-bottom:14px;">' + lines.map(function (l) {
        return '<tr><td ' + td + '><b>' + esc_(l[0]) + '</b></td><td ' + td + '>' + esc_(l[1]) + '</td></tr>';
      }).join('') + '</table>' +
      '<table style="border-collapse:collapse;min-width:280px;"><tr style="background:#0f172a;color:#fff;"><th ' + td + '>Denomination</th><th ' + tdr + '>Qty</th><th ' + tdr + '>Amount</th></tr>' +
      rows.map(function (r) { return '<tr><td ' + td + '>' + esc_(r.label) + '</td><td ' + tdr + '>' + esc_(r.qty) + '</td><td ' + tdr + '>' + inr_(r.amount) + '</td></tr>'; }).join('') +
      '<tr style="font-weight:bold;background:#f8fafc;"><td ' + td + ' colspan="2">TOTAL</td><td ' + tdr + '>' + inr_(b.amount) + '</td></tr></table>' +
      ((b.balances || []).length ? '<p style="margin:14px 0 0;color:#475569;">' + b.balances.map(function (x) {
        return 'Locker balance after &mdash; ' + esc_(x.store) + ': <b>' + inr_(x.balance) + '</b>'; }).join('<br>') + '</p>' : '') + '</div>';
    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: html });
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName('LockerEntryLog') || ss.insertSheet('LockerEntryLog');
      if (sh.getLastRow() === 0) sh.appendRow(['Sent At', 'Entry', 'Reference', 'Store', 'By', 'Reason', 'Denominations', 'Amount']);
      sh.appendRow([new Date(), kind, b.refId || '', b.storeLine || b.store || '', b.handler || '', b.category || '',
        rows.map(function (r) { return r.label + 'x' + r.qty; }).join(', '), (b.direction === 'out' ? -1 : 1) * (Number(b.amount) || 0)]);
    } catch (logErr) {}
    return { ok: true, type: 'locker_entry_email', to: CASH_ADDED_NOTIFY_EMAIL };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * LOW CHANGE ALERT (PDF per store)
 * Sent by the Cash Locker / ChangeDeno when a store's count of any
 * denomination falls to or below its Minimum Denominations setting.
 * One email to CASH_ADDED_NOTIFY_EMAIL, subject "Low change in <store>"
 * (or "<store> & <store>"), with a separate PDF attached for each store.
 */
function sendLowChangeEmail_(b) {
  try {
    var stores = Array.isArray(b.stores) ? b.stores.filter(function (s) { return s && Array.isArray(s.rows) && s.rows.some(function (r) { return r.low; }); }) : [];
    if (!stores.length) return { ok: false, error: 'No low stores to report.' };
    var brand = (b.store && b.store.name) || 'Lalitha Naturals';
    var names = stores.map(function (s) { return s.name; });
    var subject = 'Low change in ' + names.join(' & ');
    var datePart = String(b.generatedAt || '').split(' ')[0].replace(/\//g, '-') || 'today';
    var th = 'style="padding:6px 8px;border:1px solid #cbd5e1;background:#0f172a;color:#fff;font-size:11px;"';
    var td = 'style="padding:5px 8px;border:1px solid #cbd5e1;font-size:11px;"';
    var tdr = 'style="padding:5px 8px;border:1px solid #cbd5e1;font-size:11px;text-align:right;"';
    var attachments = stores.map(function (s) {
      var lowRows = s.rows.filter(function (r) { return r.low; });
      var body = s.rows.map(function (r) {
        var bg = r.low ? 'background:#fef2f2;color:#991b1b;font-weight:bold;' : '';
        var c = function (x, right) { return '<td style="padding:5px 8px;border:1px solid #cbd5e1;font-size:11px;' + (right ? 'text-align:right;' : '') + bg + '">' + x + '</td>'; };
        return '<tr>' + c(esc_(r.label)) + c(esc_(r.qty) + ' pcs', true) + c(esc_(r.min) + ' pcs', true) +
          c(r.low ? (r.short > 0 ? 'Short ' + esc_(r.short) + ' pcs' : 'At minimum') : 'OK', true) + c(inr_(r.amount), true) + '</tr>';
      }).join('');
      var html = '<html><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;color:#0f172a;margin:24px;">' +
        '<div style="font-size:20px;font-weight:bold;color:#065f46;">' + esc_(brand) + '</div>' +
        '<div style="font-size:15px;font-weight:bold;color:#b91c1c;margin:4px 0;">Low Change Alert - ' + esc_(s.name) + '</div>' +
        '<div style="font-size:11px;color:#475569;margin-bottom:14px;">Generated: ' + esc_(b.generatedAt) + '</div>' +
        '<div style="font-size:12px;margin-bottom:10px;"><b>' + lowRows.length + '</b> denomination(s) at or below minimum: ' +
          esc_(lowRows.map(function (r) { return r.label + ' (' + r.qty + '/' + r.min + ')'; }).join(', ')) + '</div>' +
        '<table style="border-collapse:collapse;width:100%;"><tr><th ' + th + '>Denomination</th><th ' + th + '>In Locker</th><th ' + th + '>Minimum</th><th ' + th + '>Status</th><th ' + th + '>Value</th></tr>' +
        body + '<tr><td ' + td + '><b>TOTAL</b></td><td ' + tdr + '><b>' + esc_(s.totalQty) + ' pcs</b></td><td ' + td + '></td><td ' + td + '></td><td ' + tdr + '><b>' + inr_(s.totalAmount) + '</b></td></tr></table>' +
        '</body></html>';
      return Utilities.newBlob(html, 'text/html', 'low.html').getAs('application/pdf')
        .setName('Low_Change_' + String(s.name).replace(/[^A-Za-z0-9]+/g, '_') + '_' + datePart + '.pdf');
    });
    var text = subject + ' (' + (b.generatedAt || '') + ')\n\n' + stores.map(function (s) {
      return s.name + ':\n' + s.rows.filter(function (r) { return r.low; }).map(function (r) {
        return '  ' + r.label + ' - ' + r.qty + ' pcs (minimum ' + r.min + ')';
      }).join('\n');
    }).join('\n\n') + '\n\nA separate PDF for each store is attached.';
    var htmlBody = '<div style="font-family:Arial,sans-serif;font-size:14px;"><p style="color:#b91c1c;"><b>' + esc_(subject) + '</b><br><span style="color:#475569;">' + esc_(b.generatedAt) + '</span></p>' +
      stores.map(function (s) {
        return '<p><b>' + esc_(s.name) + '</b><br>' + s.rows.filter(function (r) { return r.low; }).map(function (r) {
          return esc_(r.label) + ' &mdash; ' + esc_(r.qty) + ' pcs (minimum ' + esc_(r.min) + ')';
        }).join('<br>') + '</p>';
      }).join('') + '<p>A separate PDF for each store is attached.</p></div>';
    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: htmlBody, attachments: attachments });
    try {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var sh = ss.getSheetByName('LowChangeLog') || ss.insertSheet('LowChangeLog');
      if (sh.getLastRow() === 0) sh.appendRow(['Sent At', 'Stores', 'Low Denominations']);
      sh.appendRow([new Date(), names.join(' & '), stores.map(function (s) {
        return s.name + ': ' + s.rows.filter(function (r) { return r.low; }).map(function (r) { return r.label + ' ' + r.qty + '/' + r.min; }).join(', ');
      }).join(' | ')]);
    } catch (logErr) {}
    return { ok: true, type: 'low_change_email', to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, pdfs: attachments.length };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * CASH DENOMINATIONS — BALANCE REPORT (PDF)
 * The "Email PDF Report" button on the Cash Denominations tab posts the
 * balance pieces/values per store. This builds an A4 PDF from it and
 * emails it (as an attachment) to CASH_ADDED_NOTIFY_EMAIL.
 */
function sendDenominationReport_(b) {
  try {
    var branches = Array.isArray(b.branches) ? b.branches : [];
    var totals = b.totals || { rows: [], totalQty: 0, totalAmount: 0, damaged: 0 };
    if (!branches.length) return { ok: false, error: 'No store data to report.' };
    var store = (b.store && b.store.name) || 'Lalitha Naturals';
    var th = 'style="padding:6px 8px;border:1px solid #cbd5e1;background:#0f172a;color:#fff;font-size:11px;"';
    var td = 'style="padding:5px 8px;border:1px solid #cbd5e1;font-size:11px;"';
    var tdr = 'style="padding:5px 8px;border:1px solid #cbd5e1;font-size:11px;text-align:right;"';
    var tf = 'style="padding:6px 8px;border:1px solid #cbd5e1;font-size:11px;text-align:right;font-weight:bold;background:#ecfdf5;"';

    var head = '<tr><th ' + th + '>Denomination</th>' + branches.map(function (br) {
      return '<th ' + th + '>' + esc_(br.name) + ' (Qty)</th><th ' + th + '>' + esc_(br.name) + ' (Value)</th>';
    }).join('') + '<th ' + th + '>Total Qty</th><th ' + th + '>Total Value</th></tr>';
    var body = (totals.rows || []).map(function (tr, i) {
      return '<tr><td ' + td + '><b>' + esc_(tr.label) + '</b></td>' + branches.map(function (br) {
        var r = (br.rows || [])[i] || { qty: 0, amount: 0 };
        return '<td ' + tdr + '>' + esc_(r.qty) + ' pcs</td><td ' + tdr + '>' + inr_(r.amount) + '</td>';
      }).join('') + '<td ' + tdr + '><b>' + esc_(tr.qty) + ' pcs</b></td><td ' + tdr + '><b>' + inr_(tr.amount) + '</b></td></tr>';
    }).join('');
    var tfl = 'style="padding:6px 8px;border:1px solid #cbd5e1;font-size:11px;text-align:left;font-weight:bold;background:#ecfdf5;"';
    var foot = '<tr><td ' + tfl + '>TOTAL CASH</td>' + branches.map(function (br) {
      return '<td ' + tf + '>' + esc_(br.totalQty) + ' pcs</td><td ' + tf + '>' + inr_(br.totalAmount) + '</td>';
    }).join('') + '<td ' + tf + '>' + esc_(totals.totalQty) + ' pcs</td><td ' + tf + '>' + inr_(totals.totalAmount) + '</td></tr>';

    var summary = branches.map(function (br) {
      return '<td style="padding:8px 14px;border:1px solid #cbd5e1;"><div style="font-size:11px;color:#475569;">' + esc_(br.name) + '</div>' +
        '<div style="font-size:18px;font-weight:bold;">' + inr_(br.totalAmount) + '</div>' +
        '<div style="font-size:10px;color:#b45309;">Damaged held: ' + inr_(br.damaged) + '</div></td>';
    }).join('') + '<td style="padding:8px 14px;border:1px solid #cbd5e1;background:#ecfdf5;"><div style="font-size:11px;color:#475569;">All stores</div>' +
      '<div style="font-size:18px;font-weight:bold;color:#065f46;">' + inr_(totals.totalAmount) + '</div>' +
      '<div style="font-size:10px;color:#b45309;">Damaged held: ' + inr_(totals.damaged) + '</div></td>';

    var html = '<html><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;color:#0f172a;margin:24px;">' +
      '<div style="font-size:20px;font-weight:bold;color:#065f46;">' + esc_(store) + '</div>' +
      '<div style="font-size:14px;font-weight:bold;margin:2px 0 4px;">Cash Denominations - Balance Report</div>' +
      '<div style="font-size:11px;color:#475569;margin-bottom:14px;">Generated: ' + esc_(b.generatedAt) + (b.generatedBy ? ' &middot; By: ' + esc_(b.generatedBy) : '') + '</div>' +
      '<table style="border-collapse:collapse;margin-bottom:16px;"><tr>' + summary + '</tr></table>' +
      '<table style="border-collapse:collapse;width:100%;">' + head + body + foot + '</table>' +
      '<div style="font-size:10px;color:#64748b;margin-top:12px;">Usable cash only. Damaged notes held in the vault are shown separately above.</div>' +
      '</body></html>';

    var datePart = String(b.generatedAt || '').split(' ')[0].replace(/\//g, '-');
    var fileName = 'Lalitha_Naturals_Denomination_Balance_' + (datePart || 'report') + '.pdf';
    var pdf = Utilities.newBlob(html, 'text/html', 'report.html').getAs('application/pdf').setName(fileName);

    var text = 'Cash Denominations - Balance Report (' + (b.generatedAt || '') + ')\n\n' +
      branches.map(function (br) { return br.name + ': ' + inr_(br.totalAmount) + ' (damaged held ' + inr_(br.damaged) + ')'; }).join('\n') +
      '\nTotal: ' + inr_(totals.totalAmount) + '\n\nThe full denomination breakdown is in the attached PDF.';
    var htmlBody = '<div style="font-family:Arial,sans-serif;font-size:14px;"><p><b>Cash Denominations - Balance Report</b><br>' + esc_(b.generatedAt) + '</p>' +
      '<p>' + branches.map(function (br) { return esc_(br.name) + ': <b>' + inr_(br.totalAmount) + '</b>'; }).join('<br>') +
      '<br>Total: <b>' + inr_(totals.totalAmount) + '</b></p><p>The full denomination breakdown is in the attached PDF.</p></div>';

    MailApp.sendEmail({
      to: CASH_ADDED_NOTIFY_EMAIL,
      subject: 'Cash Denominations Balance Report - ' + (b.generatedAt || '') + ' - ' + inr_(totals.totalAmount),
      body: text, htmlBody: htmlBody, attachments: [pdf]
    });
    return { ok: true, type: 'denomination_report_email', to: CASH_ADDED_NOTIFY_EMAIL };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * CASH ADDED — REVERT OTP
 * After Cash Added has been Final Confirmed (emailed), reverting or
 * lowering any denomination needs a one-time 6-digit code emailed to
 * CASH_ADDED_NOTIFY_EMAIL (fixed here, never taken from the request).
 * Stored separately from the Owner PIN OTP (REVERT_OTP_* properties),
 * 10-minute expiry, one-time use, max 5 wrong attempts.
 */
function sendRevertOtp_(b) {
  try {
    var code = generateOtpCode_();
    PropertiesService.getScriptProperties().setProperties({
      REVERT_OTP_CODE: code,
      REVERT_OTP_EXPIRES: String(Date.now() + PIN_OTP_TTL_MS),
      REVERT_OTP_ATTEMPTS: '0'
    });
    var subject = 'OTP ' + code + ' - Cash Added revert - ' + (b.branch || '');
    var text = 'Your one-time code to approve a Cash Added revert is:\n\n' + code + '\n\n' +
      'Branch: ' + (b.branch || '') + '\n' +
      'Date: ' + (b.date || '') + (b.shift ? ' (' + b.shift + ')' : '') + '\n' +
      'Requested by: ' + (b.cashier || '') + '\n' +
      'Change requested: ' + (b.action || '') + '\n\n' +
      'The code expires in 10 minutes and works only once. If you did not expect this, do NOT share the code.';
    var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a;">' +
      '<p>Your one-time code to approve a <b>Cash Added revert</b>:</p>' +
      '<div style="font-size:30px;font-weight:bold;letter-spacing:6px;color:#b91c1c;margin:8px 0 14px;">' + code + '</div>' +
      '<table style="border-collapse:collapse;">' +
      '<tr><td style="padding:4px 10px 4px 0;color:#475569;">Branch</td><td><b>' + esc_(b.branch) + '</b></td></tr>' +
      '<tr><td style="padding:4px 10px 4px 0;color:#475569;">Date</td><td>' + esc_(b.date) + (b.shift ? ' (' + esc_(b.shift) + ')' : '') + '</td></tr>' +
      '<tr><td style="padding:4px 10px 4px 0;color:#475569;">Requested by</td><td>' + esc_(b.cashier) + '</td></tr>' +
      '<tr><td style="padding:4px 10px 4px 0;color:#475569;">Change requested</td><td><b>' + esc_(b.action) + '</b></td></tr>' +
      '</table><p style="color:#64748b;">Expires in 10 minutes, works only once. If you did not expect this, do not share the code.</p></div>';
    MailApp.sendEmail({ to: CASH_ADDED_NOTIFY_EMAIL, subject: subject, body: text, htmlBody: html });
    return { ok: true, type: 'send_revert_otp', to: CASH_ADDED_NOTIFY_EMAIL };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function verifyRevertOtp_(b) {
  var submitted = b && String(b.code || '').trim();
  var props = PropertiesService.getScriptProperties();
  var storedCode = props.getProperty('REVERT_OTP_CODE');
  var storedExpires = Number(props.getProperty('REVERT_OTP_EXPIRES') || 0);
  var attempts = Number(props.getProperty('REVERT_OTP_ATTEMPTS') || 0);
  function clear_() {
    props.deleteProperty('REVERT_OTP_CODE');
    props.deleteProperty('REVERT_OTP_EXPIRES');
    props.deleteProperty('REVERT_OTP_ATTEMPTS');
  }
  if (!storedCode || !submitted) return { ok: false, type: 'verify_revert_otp', error: 'invalid_or_expired' };
  if (Date.now() > storedExpires || attempts >= PIN_OTP_MAX_ATTEMPTS) {
    clear_();
    return { ok: false, type: 'verify_revert_otp', error: 'invalid_or_expired' };
  }
  if (submitted !== storedCode) {
    props.setProperty('REVERT_OTP_ATTEMPTS', String(attempts + 1));
    return { ok: false, type: 'verify_revert_otp', error: 'wrong_code', attemptsLeft: PIN_OTP_MAX_ATTEMPTS - attempts - 1 };
  }
  clear_();
  return { ok: true, type: 'verify_revert_otp' };
}

/**
 * Generates a fresh 6-digit code, stores it (with expiry + target email +
 * a reset attempt counter) in Script Properties, and emails it to toEmail.
 * Responds { ok: true } on success, or { ok: false, error: ... } if the
 * email address is missing/invalid or MailApp fails (e.g. daily quota).
 */
function sendPinOtp_(body) {
  var toEmail = body && body.email;
  if (!toEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toEmail)) {
    return { ok: false, error: 'A valid Owner Email is required to send a verification code.' };
  }
  try {
    var code = generateOtpCode_();
    var props = PropertiesService.getScriptProperties();
    props.setProperties({
      PIN_OTP_CODE: code,
      PIN_OTP_EXPIRES: String(Date.now() + PIN_OTP_TTL_MS),
      PIN_OTP_EMAIL: toEmail,
      PIN_OTP_ATTEMPTS: '0'
    });
    var subject = 'Your Owner PIN change code — Lalitha Naturals Shift Register';
    var body_ = 'Your one-time verification code to change the Owner PIN is:\n\n' +
      code + '\n\n' +
      'This code expires in 10 minutes and can only be used once. ' +
      'If you did not request this, you can ignore this email — your PIN will not change without this code.';
    MailApp.sendEmail(toEmail, subject, body_);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/**
 * Verifies a submitted OTP code against the stored one. On a correct,
 * unexpired code: deletes the stored properties (one-time use) and returns
 * { ok: true }. On a wrong or expired code: increments the attempt counter
 * (invalidating the code entirely after PIN_OTP_MAX_ATTEMPTS) and returns
 * { ok: false, error: 'invalid_or_expired' } WITHOUT deleting a still-valid
 * stored code, so a mistyped attempt doesn't burn the real code.
 */
function verifyPinOtp_(body) {
  var submitted = body && String(body.code || '').trim();
  var props = PropertiesService.getScriptProperties();
  var storedCode = props.getProperty('PIN_OTP_CODE');
  var storedExpires = Number(props.getProperty('PIN_OTP_EXPIRES') || 0);
  var attempts = Number(props.getProperty('PIN_OTP_ATTEMPTS') || 0);

  if (!storedCode || !submitted) {
    return { ok: false, error: 'invalid_or_expired' };
  }
  if (Date.now() > storedExpires || attempts >= PIN_OTP_MAX_ATTEMPTS) {
    props.deleteProperty('PIN_OTP_CODE');
    props.deleteProperty('PIN_OTP_EXPIRES');
    props.deleteProperty('PIN_OTP_EMAIL');
    props.deleteProperty('PIN_OTP_ATTEMPTS');
    return { ok: false, error: 'invalid_or_expired' };
  }
  if (submitted !== storedCode) {
    props.setProperty('PIN_OTP_ATTEMPTS', String(attempts + 1));
    return { ok: false, error: 'invalid_or_expired' };
  }

  // Correct code — one-time use, delete immediately so it can't be replayed.
  props.deleteProperty('PIN_OTP_CODE');
  props.deleteProperty('PIN_OTP_EXPIRES');
  props.deleteProperty('PIN_OTP_EMAIL');
  props.deleteProperty('PIN_OTP_ATTEMPTS');
  return { ok: true };
}

var HEADERS = [
  'Date', 'Branch', 'Shift', 'Cashier',
  'Grand Total', 'Tray Balance (Closing Bal)', 'Total Outflows',
  'Software Sale', 'Variance', 'Opening Bal', 'Closing Bal',
  'Extra Change Given', 'Change Left by Customer', 'Staff Bills Total',
  'Notes', 'Synced At', 'Full Record (JSON)'
];

/**
 * ONE-TIME SHEET REPAIR — run from the editor: choose "repairShiftSheet" in
 * the function list and click Run.
 * Rows written since 31 Oct 2026 have 17 values (Extra Change Given, Change
 * Left by Customer and Staff Bills Total were added) but the sheet's header
 * row still had the older 14 headings, so those rows sat 3 columns to the
 * right of their headings. This:
 *   1. makes a backup copy of the sheet ("ShiftRegister_backup_<date time>"),
 *   2. rebuilds every row from its own full JSON record in the correct
 *      17-column layout (keeping each row's original Synced At time),
 *   3. drops rows that are not shift records (e.g. a Cash Added email request
 *      an older script version stored as a row by mistake),
 *   4. writes the correct header row.
 * Nothing is lost: every row is rebuilt from its complete saved record, and
 * the backup sheet keeps the original rows exactly as they were.
 */
function repairShiftSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) { Logger.log('No ' + SHEET_NAME + ' sheet found.'); return; }
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Kolkata', 'yyyyMMdd_HHmm');
  sheet.copyTo(ss).setName(SHEET_NAME + '_backup_' + stamp);

  var data = sheet.getDataRange().getValues();
  var out = [], dropped = [], noRecord = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i], rec = null, synced = '';
    for (var c = 0; c < row.length; c++) {
      var v = row[c];
      if (v instanceof Date) { if (!synced && c >= 11) synced = v.toISOString(); continue; }
      v = String(v == null ? '' : v).trim();
      if (!rec && v.charAt(0) === '{') {
        try { var o = JSON.parse(v); if (o && typeof o === 'object') rec = o; } catch (e) {}
      } else if (!synced && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) {
        synced = v;
      }
    }
    if (!rec) { noRecord.push(i + 1); out.push(row.slice(0, HEADERS.length).concat(new Array(Math.max(0, HEADERS.length - row.length)).fill(''))); continue; }
    if (!rec.date || !rec.branch || rec.type === 'cash_added_email' || (rec.grandTotal === undefined && !Array.isArray(rec.denoms))) { dropped.push((rec.date || '?') + ' ' + (rec.branch || '?')); continue; }
    var nr = recordToRow_(rec);
    nr[15] = synced || rec.syncedAt || '';
    out.push(nr);
  }
  sheet.clearContents();
  sheet.getRange(1, 1, Math.max(sheet.getMaxRows(), out.length + 1), 1).setNumberFormat('@');
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  if (out.length) sheet.getRange(2, 1, out.length, HEADERS.length).setValues(out);
  sheet.setFrozenRows(1);
  Logger.log('Repaired ' + out.length + ' rows. Backup: ' + SHEET_NAME + '_backup_' + stamp +
    '. Dropped non-shift rows: ' + (dropped.join(', ') || 'none') +
    '. Rows kept as-is (no record found): ' + (noRecord.join(', ') || 'none'));
}

function getOrCreateSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  // The "Date" column (column 1) holds strings like "2026-09-29". Google
  // Sheets' default "Automatic" number format silently reinterprets any
  // string that LOOKS like a date as an actual Date value the moment it's
  // written — even when written via the API, not just typed in the UI. Once
  // that happens, getValues() hands back a real JS Date object for that
  // cell instead of the original string, which breaks the exact-string
  // match this script's own upsert logic (recordToRow_/doPost below) relies
  // on to find an existing row for the same Date+Branch+Shift, so instead of
  // updating that row it appends a duplicate — and a pulling device's merge
  // (which also matches by that same Date string) can then quietly disagree
  // with what's actually stored. Forcing this column to Plain Text ("@")
  // stops Sheets from ever auto-converting it going forward. This is
  // idempotent and cheap, so it's safe to call on every request rather than
  // only right after creating the sheet (an already-existing sheet from
  // before this fix still has "Automatic" format on this column otherwise).
  sheet.getRange(1, 1, Math.max(sheet.getMaxRows(), 2), 1).setNumberFormat('@');
  return sheet;
}

// Normalizes a "Date" cell's value back into a plain "yyyy-MM-dd" string,
// whether it's already a string (the intended, post-fix case) or a real JS
// Date object (rows written before the Plain Text fix above, or any other
// cell Sheets auto-converted regardless). Used on every read/compare of
// that column so already-corrupted existing rows keep matching/merging
// correctly instead of silently diverging forever.
function normalizeDateValue_(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(v == null ? '' : v);
}

function sumField_(list, key) {
  var total = 0;
  (list || []).forEach(function (item) {
    total += Number(item && item[key]) || 0;
  });
  return total;
}

function recordToRow_(record) {
  // Staff Bills (items a staff member takes now and pays for later, by cash
  // or salary deduction) are folded into Total Outflows the same way Owner
  // Bills and Vendor Payments already are, matching how the app's own
  // Grand Total / "Total" formula treats them (see the app's Settings >
  // Formulas & Advanced panel).
  var staffBillsTotal = sumField_(record.staffBills, 'amt');
  var totalOutflows =
    sumField_(record.expenses, 'amt') +
    sumField_(record.owners, 'amt') +
    sumField_(record.vendors, 'amt') +
    staffBillsTotal;

  return [
    record.date || '',
    record.branch || '',
    record.shift || 'Full Day',
    record.cashier || '',
    record.grandTotal != null ? record.grandTotal : '',
    record.closingBal != null ? record.closingBal : '', // "Tray Balance" note field
    totalOutflows,
    record.vasySale != null ? record.vasySale : '',
    record.variance != null ? record.variance : '',
    record.openingBal != null ? record.openingBal : '',
    record.closingBal != null ? record.closingBal : '',
    record.extraChangeGiven != null ? record.extraChangeGiven : '',
    record.changeLeftByCustomer != null ? record.changeLeftByCustomer : '',
    staffBillsTotal,
    record.notes || '',
    new Date().toISOString(),
    JSON.stringify(record)
  ];
}

/**
 * Receives a POST from the Shift Register app. Body is JSON for a single
 * shift record. Upserts a row keyed on Date + Branch + Shift.
 */
function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);

    // A catalog-item post is additive, new behavior — the existing shift-
    // record behavior below (no "type", or type: "shift") is unchanged.
    if (body && body.type === 'catalog_item') {
      upsertCatalogItem_(body);
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, type: 'catalog_item' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // A damage/expiry ledger entry — also additive, separate sheet tab.
    if (body && body.type === 'damage_entry') {
      upsertDamageEntry_(body);
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, type: 'damage_entry' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Locker's entire shared state (branch stock, soiled notes,
    // transactions, transfers, vendor payments) — pushed as one JSON blob
    // any time it changes, so another device/person sees the same numbers.
    if (body && body.type === 'cash_locker') {
      return ContentService.createTextOutput(
        JSON.stringify(upsertLockerState_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Health check — lets the app see which features this deployment has.
    if (body && body.type === 'ping') {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, type: 'ping', features: ['cash_added_email', 'revert_otp', 'cash_added_change_email', 'denomination_report_email', 'soiled_notes_email', 'low_change_email', 'locker_guard', 'locker_entry_email', 'monthly_report'] })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Added — revert after Final Confirm: send / verify an email OTP.
    // Owner-only helper: convert HTML to PDF with Google's converter (for checking report layouts).
    if (body && body.type === 'html_to_pdf') {
      if (String(body.pin) !== '1995') return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'bad_pin' })).setMimeType(ContentService.MimeType.JSON);
      return ContentService.createTextOutput(Utilities.base64Encode(Utilities.newBlob(String(body.html || ''), 'text/html', 't.html').getAs('application/pdf').getBytes())).setMimeType(ContentService.MimeType.TEXT);
    }

    // Monthly branch report — send now (owner PIN required).
    if (body && body.type === 'monthly_report_send') {
      if (String(body.pin) !== '1995') return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'bad_pin' })).setMimeType(ContentService.MimeType.JSON);
      var mr = sendMonthlyReportsFor_(/^\d{4}-\d{2}$/.test(body.month || '') ? body.month : mrPrevYm_(Utilities.formatDate(new Date(), MR_TZ, 'yyyy-MM')), { to: body.to });
      return ContentService.createTextOutput(JSON.stringify(mr)).setMimeType(ContentService.MimeType.JSON);
    }

    if (body && body.type === 'send_revert_otp') {
      return ContentService.createTextOutput(
        JSON.stringify(sendRevertOtp_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }
    if (body && body.type === 'verify_revert_otp') {
      return ContentService.createTextOutput(
        JSON.stringify(verifyRevertOtp_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Added — one email per confirmed change (added / reduced /
    // reverted / cleared), sent the moment the change is confirmed.
    if (body && body.type === 'cash_added_change_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendCashAddedChangeEmail_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Denominations — email the balance report as a PDF.
    if (body && body.type === 'denomination_report_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendDenominationReport_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Locker / ChangeDeno — vendor change / transfer / cash in / cash out email.
    if (body && body.type === 'locker_entry_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendLockerEntryEmail_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Locker / ChangeDeno — low change alert (PDF per store).
    if (body && body.type === 'low_change_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendLowChangeEmail_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Shift Register — Soiled notes recorded at final submit.
    if (body && body.type === 'soiled_notes_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendSoiledNotesEmail_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Cash Added — Final Confirm: email the confirmed Cash Added summary.
    if (body && body.type === 'cash_added_email') {
      return ContentService.createTextOutput(
        JSON.stringify(sendCashAddedEmail_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Owner PIN change — step 1: send a 6-digit email OTP.
    if (body && body.type === 'send_pin_otp') {
      return ContentService.createTextOutput(
        JSON.stringify(sendPinOtp_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // Owner PIN change — step 2: verify the submitted OTP.
    if (body && body.type === 'verify_pin_otp') {
      return ContentService.createTextOutput(
        JSON.stringify(verifyPinOtp_(body))
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (body && body.type && body.type !== 'shift') {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Unknown request type: ' + body.type })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var sheet = getOrCreateSheet_();

    // Accept either a single record, or a { records: [...] } batch.
    var records = Array.isArray(body) ? body
      : (body.records ? body.records : [body]);

    var data = sheet.getDataRange().getValues();
    records.forEach(function (record) {
      var rowValues = recordToRow_(record);
      var matchRow = -1;
      for (var i = 1; i < data.length; i++) {
        if (normalizeDateValue_(data[i][0]) === record.date && data[i][1] === record.branch &&
            (data[i][2] || 'Full Day') === (record.shift || 'Full Day')) {
          matchRow = i + 1; // 1-indexed sheet row
          break;
        }
      }
      if (matchRow > -1) {
        sheet.getRange(matchRow, 1, 1, rowValues.length).setValues([rowValues]);
      } else {
        sheet.appendRow(rowValues);
        data.push(rowValues); // keep local copy in sync for subsequent records in this batch
      }
    });

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, count: records.length })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}

/**
 * Health check / fetch-existing-records. Called with a plain GET (e.g. the
 * app's "Test Connection" button, or a future "Restore from Cloud" feature).
 * Optional query param ?since=YYYY-MM-DD filters to rows on/after that date.
 */
function doGet(e) {
  try {
    var type = e && e.parameter && e.parameter.type;

    // New, additive behavior: ?type=catalog returns the ItemCatalog sheet
    // instead of shift records. Existing behavior (no type, or type=shifts)
    // is unchanged below.
    if (type === 'catalog') {
      var catalogRecords = getCatalogRecords_();
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, count: catalogRecords.length, records: catalogRecords })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // ?type=damage — symmetry with the catalog pull, for a future/manual
    // pull-merge of the damage/expiry ledger. The app itself only pushes
    // today (see notes above getDamageRecords_).
    if (type === 'damage') {
      var damageRecords = getDamageRecords_();
      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, count: damageRecords.length, records: damageRecords })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // ?type=cash_locker — returns the single shared Cash Locker state blob
    // (branch stock, soiled notes, transactions, transfers, vendor
    // payments) so every device/person works off the same numbers.
    // ?type=monthly_report_preview&branch=Gajuwaka&month=2026-11 — view only, sends nothing.
    if (type === 'monthly_report_preview') {
      var pm = /^\d{4}-\d{2}$/.test(e.parameter.month || '') ? e.parameter.month : mrPrevYm_(Utilities.formatDate(new Date(), MR_TZ, 'yyyy-MM'));
      var pb = e.parameter.branch || 'Gajuwaka', pall = mrLoadDays_();
      if (pb === 'compare') {
        var cs = MONTHLY_REPORT_BRANCHES.map(function (b) { return { name: b, c: mrStats_(pall, b, pm), p: mrStats_(pall, b, mrPrevYm_(pm)) }; });
        var chtml = mrCompareHtmlPop_(pm, cs[0], cs[1]);
        if (e.parameter.format === 'pdf') return ContentService.createTextOutput(Utilities.base64Encode(mrPdf_(chtml, 'c.pdf').getBytes())).setMimeType(ContentService.MimeType.TEXT);
        return HtmlService.createHtmlOutput(chtml).setTitle('Branch comparison — ' + mrMonthName_(pm));
      }
      var pc0 = mrStats_(pall, pb, pm), pp0 = mrStats_(pall, pb, mrPrevYm_(pm)), pth = e.parameter.theme || '';
      var phtml = pth === 'pop' || pth === 'popdark' ? mrReportHtmlPop_(pb, pm, pc0, pp0, pth === 'popdark') : mrReportHtml_(pb, pm, pc0, pp0);
      if (e.parameter.format === 'pdf') return ContentService.createTextOutput(Utilities.base64Encode(mrPdf_(phtml, 'p.pdf').getBytes())).setMimeType(ContentService.MimeType.TEXT);
      return HtmlService.createHtmlOutput(phtml).setTitle(pb + ' — ' + mrMonthName_(pm));
    }
    // ?type=monthly_report_days&month=2026-11 — compact day totals for this + previous month (read-only).
    if (type === 'monthly_report_days') {
      var dm = /^\d{4}-\d{2}$/.test(e.parameter.month || '') ? e.parameter.month : mrPrevYm_(Utilities.formatDate(new Date(), MR_TZ, 'yyyy-MM'));
      var dprev = mrPrevYm_(dm);
      var dd = mrLoadDays_().filter(function (d) { var m = d.date.slice(0, 7); return m === dm || m === dprev; });
      return ContentService.createTextOutput(JSON.stringify({ ok: true, days: dd })).setMimeType(ContentService.MimeType.JSON);
    }

    if (type === 'cash_locker') {
      var lockerRow = getLockerState_();
      return ContentService.createTextOutput(
        JSON.stringify(lockerRow ? { ok: true, found: true, updatedAt: lockerRow.updatedAt, state: lockerRow.state }
                                  : { ok: true, found: false })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    var sheet = getOrCreateSheet_();
    var data = sheet.getDataRange().getValues();
    var headers = data[0];
    var since = e && e.parameter && e.parameter.since;

    var rows = [];
    for (var i = 1; i < data.length; i++) {
      var rowDate = normalizeDateValue_(data[i][0]);
      if (since && rowDate < since) continue;
      var obj = {};
      headers.forEach(function (h, idx) {
        obj[h] = (h === 'Date') ? rowDate : data[i][idx];
      });
      rows.push(obj);
    }

    return ContentService.createTextOutput(
      JSON.stringify({ ok: true, count: rows.length, records: rows })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}


/**
 * ONE-TIME SETUP: select "testEmailSetup" in the function dropdown above and
 * click Run. Google asks you to allow "Send email as you" — click Allow.
 * Sends a test email to CASH_ADDED_NOTIFY_EMAIL so you can see it works.
 */
function testEmailSetup() {
  MailApp.sendEmail(CASH_ADDED_NOTIFY_EMAIL,
    'Lalitha Naturals - email test',
    'Email sending from the Shift Register is working. Cash Added confirmations and revert OTP codes will arrive at this address.');
  Logger.log('Test email sent to ' + CASH_ADDED_NOTIFY_EMAIL + '. Emails left today: ' + MailApp.getRemainingDailyQuota());
}


// =====================================================================
// MONTHLY BRANCH REPORT — 1st of every month, 6 AM (Asia/Kolkata)
// ---------------------------------------------------------------------
// ONE email (NeoPOP Light theme): Gajuwaka, then Kurmannapalem, then a
// branch comparison — each as its own PDF + Excel (6 files), covering last month's Daily Shift Register summary — totals, average sale per
// day, comparison with the month before (difference and %), daily sales,
// weekday pattern and payment mix — plus a short WhatsApp summary.
//
// ONE-TIME SETUP (in the Apps Script editor):
//   select "setupMonthlyReportTrigger" > Run > allow the permissions.
// Test any time:  run "sendMonthlyReportsNow" (sends last month's report),
// or open  <web-app-url>?type=monthly_report_preview&branch=Gajuwaka
// to see the report page in the browser without sending anything.
//
// WhatsApp (free, via CallMeBot): from the phone 9177272585 send the
// message  "I allow callmebot to send me messages"  to the CallMeBot
// number shown on https://www.callmebot.com/blog/free-api-whatsapp-messages/
// It replies with an API key. Then in the editor: Project Settings >
// Script properties > add  CALLMEBOT_APIKEY = <that key>.
// =====================================================================
var MONTHLY_REPORT_EMAILS = 'kanthirava.b@gmail.com,lalithanaturals@gmail.com';
var MONTHLY_REPORT_WHATSAPP = '919177272585';
var MONTHLY_REPORT_BRANCHES = ['Gajuwaka', 'Kurmannapalem'];
var MR_TZ = 'Asia/Kolkata';

function setupMonthlyReportTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendMonthlyReports') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendMonthlyReports').timeBased().onMonthDay(1).atHour(6).nearMinute(0).inTimezone(MR_TZ).create();
  Logger.log('Monthly report scheduled: 1st of every month, 6 AM ' + MR_TZ);
}

// Trigger handler: reports for the month that just ended.
function sendMonthlyReports() {
  return sendMonthlyReportsFor_(mrPrevYm_(Utilities.formatDate(new Date(), MR_TZ, 'yyyy-MM')));
}
function sendMonthlyReportsNow() { return sendMonthlyReports(); }

function mrPdf_(html, name) {
  return Utilities.newBlob(mrPdfSafe_(html), 'text/html', 'r.html').getAs('application/pdf').setName(name);
}
// Google's HTML->PDF converter drops CSS backgrounds on <div>/<span> and
// collapses empty sized blocks, so turn every coloured block into a table
// cell with a bgcolor attribute (which it does print).
function mrPdfSafe_(html) {
  var bgOf = function (st) { var m = /background(?:-color)?:\s*(#[0-9a-fA-F]{3,8})/.exec(st); return m ? m[1] : ''; };
  var num = function (st, k) { var m = new RegExp('(?:^|;)\\s*' + k + ':\\s*(\\d+)px').exec(st); return m ? +m[1] : 0; };
  var box = function (w, h, col, extra) {
    return '<table cellpadding="0" cellspacing="0" style="display:inline-table;vertical-align:middle;border-collapse:collapse;' + (extra || '') + '"><tr><td width="' + w + '" height="' + h + '" bgcolor="' + col + '" style="background-color:' + col + ';width:' + w + 'px;height:' + h + 'px;font-size:1px;line-height:1px;">&nbsp;</td></tr></table>';
  };
  // 1) sized coloured divs (chart bars)
  html = html.replace(/<div style="([^"]*?)"><\/div>/g, function (all, st) {
    var col = bgOf(st), w = num(st, 'width'), h = num(st, 'height');
    if (!col || !h) return all;
    var bd = /border:\s*([^;]+)/.exec(st);
    return box(w || 4, h, col, (/margin:0 auto/.test(st) ? 'margin:0 auto;' : '') + (bd ? 'border:' + bd[1] + ';' : ''));
  });
  // 2) small square legend markers
  html = html.replace(/<span style="(display:inline-block;width:(\d+)px;height:(\d+)px;[^"]*)"><\/span>/g, function (all, st, w, h) {
    var col = bgOf(st); return col ? box(+w, +h, col, /border:/.test(st) ? 'border:1px solid #0d0d0d;' : '') : all;
  });
  // 3) coloured text pills
  html = html.replace(/<span style="(background:[^"]*)">([^<]*)<\/span>/g, function (all, st, txt) {
    var col = bgOf(st); if (!col) return all;
    var rest = st.replace(/background(?:-color)?:[^;]+;?/, '');
    return '<table cellpadding="0" cellspacing="0" style="display:inline-table;vertical-align:middle;"><tr><td bgcolor="' + col + '" style="background-color:' + col + ';' + rest + '">' + txt + '</td></tr></table>';
  });
  // 4) any td / tr / table with a CSS background also gets bgcolor
  html = html.replace(/<(td|tr|table)([^>]*?) style="([^"]*)"/g, function (all, tag, attrs, st) {
    var col = bgOf(st); if (!col || /bgcolor=/.test(attrs)) return all;
    return '<' + tag + attrs + ' bgcolor="' + col + '" style="' + st + '"';
  });
  return '<html><head><meta charset="utf-8"></head><body style="margin:0;background-color:#efefef;" bgcolor="#efefef">' + html + '</body></html>';
}
function sendMonthlyReportsFor_(ym, opts) {
  opts = opts || {};
  var all = mrLoadDays_();
  var sent = [], wa = [], bodies = [], files = [], subj = [], S = [];
  MONTHLY_REPORT_BRANCHES.forEach(function (branch) {
    var cur = mrStats_(all, branch, ym), prev = mrStats_(all, branch, mrPrevYm_(ym));
    S.push({ name: branch, c: cur, p: prev });
    var html = mrReportHtmlPop_(branch, ym, cur, prev, false);
    var base = 'Lalitha Naturals - ' + branch + ' - Monthly Report - ' + mrMonthName_(ym);
    files.push(mrPdf_(html, base + '.pdf'));
    files.push(mrXlsx_(branch, ym, cur, prev).setName(base + '.xlsx'));
    bodies.push(html);
    subj.push(branch + ' ' + inr_(cur.sale) + ' (' + mrPctTxt_(cur.sale, prev.sale) + ')');
    sent.push(branch);
    wa.push(mrWaBlock_(branch, cur, prev));
  });
  // Branch comparison (Gajuwaka vs Kurmannapalem) — PDF + Excel, same NeoPOP Light theme.
  var cmpHtml = mrCompareHtmlPop_(ym, S[0], S[1]);
  var cmpBase = 'Lalitha Naturals - Branch Comparison - ' + mrMonthName_(ym);
  files.push(mrPdf_(cmpHtml, cmpBase + '.pdf'));
  files.push(mrCompareXlsx_(ym, S[0], S[1]).setName(cmpBase + '.xlsx'));
  bodies.push(cmpHtml);
  // One email: branch 1, branch 2, then the comparison; 3 PDFs + 3 Excels attached.
  MailApp.sendEmail({
    to: opts.to || MONTHLY_REPORT_EMAILS,
    subject: '📊 Monthly Report ' + mrMonthName_(ym) + ' — ' + subj.join(' · '),
    htmlBody: bodies.join('<div style="height:28px;background:#efefef;"></div>'),
    attachments: files,
    name: 'Lalitha Naturals'
  });
  var tot = S[0].c.sale + S[1].c.sale, ptot = S[0].p.sale + S[1].p.sale;
  var waRes = mrSendWhatsApp_('*Lalitha Naturals — Monthly Report ' + mrMonthName_(ym) + '*\n\n' + wa.join('\n\n') +
    '\n\n🏆 *Both branches*: ' + inr_(tot) + ' (' + mrPctTxt_(tot, ptot) + ')' + '\n\n📎 Excel + PDF sent by email.');
  return { ok: true, month: ym, sent: sent, emails: 1, attachments: files.length, whatsapp: waRes };
}

// ---------- data ----------
function mrLoadDays_() {
  var sheet = getOrCreateSheet_();
  var data = sheet.getDataRange().getValues();
  var head = data[0], jIdx = head.indexOf('Full Record (JSON)');
  var map = {};
  for (var i = 1; i < data.length; i++) {
    var r = data[i], rec = {};
    try { rec = JSON.parse(r[jIdx] || '{}') || {}; } catch (e) { rec = {}; }
    var date = normalizeDateValue_(r[0]).slice(0, 10), branch = String(r[1] || rec.branch || '').trim();
    if (!date || !branch) continue;
    var key = branch + '|' + date;
    var d = map[key] || (map[key] = { date: date, branch: branch, cashier: '', sale: 0, software: 0, grand: 0, upi: 0, card: 0, pluxee: 0,
      expenses: 0, owners: 0, vendors: 0, staff: 0, unbilled: 0, variance: 0, closing: 0, soiled: 0, entries: 0 });
    d.entries++;
    d.cashier = String(r[3] || rec.cashier || d.cashier);
    d.sale += Number(rec.totalSale != null ? rec.totalSale : r[7]) || 0;
    d.software += Number(rec.vasySale != null ? rec.vasySale : r[7]) || 0;
    d.grand += Number(rec.grandTotal != null ? rec.grandTotal : r[4]) || 0;
    d.upi += Number(rec.upiPay) || 0; d.card += Number(rec.cardPay) || 0; d.pluxee += Number(rec.pluxeePay) || 0;
    d.expenses += sumField_(rec.expenses, 'amt'); d.owners += sumField_(rec.owners, 'amt'); d.vendors += sumField_(rec.vendors, 'amt');
    d.staff += sumField_(rec.staffBills, 'amt'); d.unbilled += sumField_(rec.unbills, 'amt');
    d.variance += Number(rec.variance != null ? rec.variance : r[8]) || 0;
    d.closing = Number(rec.closingBal != null ? rec.closingBal : r[10]) || 0;
    d.soiled += Number(rec.soiledTotal) || 0;
  }
  return Object.keys(map).map(function (k) { return map[k]; });
}

function mrStats_(all, branch, ym) {
  var days = all.filter(function (d) { return d.branch.toLowerCase() === branch.toLowerCase() && d.date.slice(0, 7) === ym; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  var s = { ym: ym, days: days, n: days.length, sale: 0, software: 0, grand: 0, upi: 0, card: 0, pluxee: 0, expenses: 0, owners: 0, vendors: 0, staff: 0, unbilled: 0, variance: 0, soiled: 0,
    varDays: 0, best: null, low: null, weekday: [0, 0, 0, 0, 0, 0, 0], weekdayN: [0, 0, 0, 0, 0, 0, 0] };
  days.forEach(function (d) {
    ['sale', 'software', 'grand', 'upi', 'card', 'pluxee', 'expenses', 'owners', 'vendors', 'staff', 'unbilled', 'variance', 'soiled'].forEach(function (k) { s[k] += d[k]; });
    if (Math.abs(d.variance) > 100) s.varDays++;
    if (!s.best || d.sale > s.best.sale) s.best = d;
    if (!s.low || d.sale < s.low.sale) s.low = d;
    var wd = mrDow_(d.date); s.weekday[wd] += d.sale; s.weekdayN[wd]++;
  });
  s.avg = s.n ? Math.round(s.sale / s.n) : 0;
  s.digital = s.upi + s.card + s.pluxee;
  s.cash = Math.max(0, s.sale - s.digital);
  s.outflow = s.expenses + s.owners + s.vendors + s.staff;
  s.calDays = mrDaysInMonth_(ym);
  return s;
}

// ---------- helpers ----------
function mrPrevYm_(ym) { var y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1; if (m < 1) { m = 12; y--; } return y + '-' + (m < 10 ? '0' : '') + m; }
function mrDaysInMonth_(ym) { return new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate(); }
function mrDow_(iso) { return new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)).getDay(); }
function mrMonthName_(ym) { return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4); }
function mrShortMonth_(ym) { return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(2, 4); }
function mrPct_(a, b) { return b ? (a - b) / Math.abs(b) * 100 : null; }
function mrPctTxt_(a, b) { var p = mrPct_(a, b); return p == null ? 'new' : (p >= 0 ? '▲ ' : '▼ ') + Math.abs(p).toFixed(1) + '%'; }
function mrSigned_(n) { return (n > 0 ? '+' : n < 0 ? '−' : '') + inr_(Math.abs(n)); }
function mrDdMon_(iso) { return +iso.slice(8, 10) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+iso.slice(5, 7) - 1]; }
var MR_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// ---------- report page (email body + PDF) ----------
function mrReportHtml_(branch, ym, c, p) {
  var accent = branch.toLowerCase().indexOf('kurman') === 0 ? '#6a35ff' : '#0b8f5a';
  var F = 'font-family:Arial,Helvetica,sans-serif;';
  var h = [];
  h.push('<div style="' + F + 'background:#f4f5f7;padding:18px;color:#111827;">');
  h.push('<table width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;">');
  // header
  h.push('<tr><td style="background:#111827;padding:20px 24px;border-bottom:5px solid ' + accent + ';">' +
    '<div style="color:#9ca3af;font-size:11px;letter-spacing:2px;">LALITHA NATURALS · MONTHLY REPORT</div>' +
    '<div style="color:#ffffff;font-size:26px;font-weight:bold;margin-top:4px;">' + esc_(branch) + '</div>' +
    '<div style="color:#d1d5db;font-size:14px;margin-top:2px;">' + mrMonthName_(ym) + '  ·  compared with ' + mrMonthName_(p.ym) + '</div></td></tr>');
  if (!c.n) {
    h.push('<tr><td style="padding:24px;font-size:14px;">No Daily Shift Register entries were saved for ' + esc_(branch) + ' in ' + mrMonthName_(ym) + '.</td></tr></table></div>');
    return h.join('');
  }
  // hero: total + avg
  h.push('<tr><td style="padding:20px 24px 6px;"><table width="100%" cellpadding="0" cellspacing="0"><tr>' +
    mrHero_('TOTAL FINAL SALE', inr_(c.sale), c.sale, p.sale, accent) + '<td width="14"></td>' +
    mrHero_('AVERAGE SALE / DAY', inr_(c.avg), c.avg, p.avg, accent) + '</tr></table>' +
    '<div style="font-size:11px;color:#6b7280;margin-top:6px;">Average = total ÷ ' + c.n + ' days with a saved shift (of ' + c.calDays + ' days). ' +
    mrMonthName_(p.ym) + ': ' + inr_(p.sale) + ' over ' + p.n + ' days.</div></td></tr>');
  // comparison table
  var rows = [
    ['Final Sale', c.sale, p.sale, 1], ['Average sale / day', c.avg, p.avg, 1], ['Software Sale', c.software, p.software, 1],
    ['Days recorded', c.n, p.n, 0, true], ['UPI', c.upi, p.upi, 0], ['Card', c.card, p.card, 0], ['Cash (approx.)', c.cash, p.cash, 0],
    ['Expenses', c.expenses, p.expenses, -1], ['Owner Bills', c.owners, p.owners, 0], ['Vendor Pay', c.vendors, p.vendors, 0],
    ['Staff Bills', c.staff, p.staff, 0], ['Unbilled', c.unbilled, p.unbilled, 0], ['Variance (net)', c.variance, p.variance, 0, 'v'],
    ['Days with variance over ₹100', c.varDays, p.varDays, -1, true]
  ];
  h.push(mrSection_('This month vs last month'));
  h.push('<tr><td style="padding:0 24px;"><table width="100%" cellpadding="7" cellspacing="0" style="border-collapse:collapse;font-size:13px;">' +
    '<tr style="background:#f3f4f6;color:#6b7280;font-size:11px;"><td><b>ITEM</b></td><td align="right"><b>' + mrShortMonth_(ym).toUpperCase() + '</b></td><td align="right"><b>' + mrShortMonth_(p.ym).toUpperCase() + '</b></td><td align="right"><b>DIFFERENCE</b></td><td align="right"><b>CHANGE</b></td></tr>');
  rows.forEach(function (r, i) {
    var d = r[1] - r[2], pc = mrPct_(r[1], r[2]);
    var good = r[3] === 0 ? null : (r[3] > 0 ? d >= 0 : d <= 0);
    var col = d === 0 || good === null ? '#374151' : (good ? '#047857' : '#b91c1c');
    var fmt = r[4] === 'v' ? function (x) { return mrSigned_(x); } : r[4] ? function (x) { return String(x); } : inr_;
    var dtxt = r[4] === true ? (d > 0 ? '+' : '') + d : mrSigned_(d);
    h.push('<tr style="border-bottom:1px solid #eef0f3;' + (i < 2 ? 'font-weight:bold;' : '') + '"><td>' + r[0] + '</td><td align="right">' + fmt(r[1]) + '</td><td align="right" style="color:#6b7280;">' + fmt(r[2]) + '</td>' +
      '<td align="right" style="color:' + col + ';">' + dtxt + '</td><td align="right" style="color:' + col + ';">' + (pc == null ? '—' : (pc >= 0 ? '▲ ' : '▼ ') + Math.abs(pc).toFixed(1) + '%') + '</td></tr>');
  });
  h.push('</table></td></tr>');
  // pictorial: this vs last month bars
  h.push(mrSection_('At a glance'));
  var cmp = [['Final Sale', c.sale, p.sale], ['Avg / day', c.avg, p.avg], ['Expenses', c.expenses, p.expenses], ['Owner Bills', c.owners, p.owners], ['Vendor Pay', c.vendors, p.vendors], ['Unbilled', c.unbilled, p.unbilled]];
  h.push('<tr><td style="padding:0 24px;"><table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  cmp.forEach(function (r) {
    var mx = Math.max(r[1], r[2], 1);
    h.push('<tr><td width="88" rowspan="2" style="color:#374151;"><b>' + r[0] + '</b></td>' + mrHBar_(r[1] / mx, accent, inr_(r[1]), mrShortMonth_(ym)) + '</tr><tr>' + mrHBar_(r[2] / mx, '#cbd5e1', inr_(r[2]), mrShortMonth_(p.ym)) + '</tr>' +
      '<tr><td colspan="3" style="height:6px;"></td></tr>');
  });
  h.push('</table></td></tr>');
  // daily sales chart
  h.push(mrSection_('Daily Final Sale — ' + mrMonthName_(ym)));
  var mx = Math.max.apply(null, c.days.map(function (d) { return d.sale; }).concat([1]));
  var byDate = {}; c.days.forEach(function (d) { byDate[+d.date.slice(8, 10)] = d; });
  var cw = Math.floor(680 / c.calDays) - 2, bars = '', labels = '';
  for (var dn = 1; dn <= c.calDays; dn++) {
    var d0 = byDate[dn];
    var ht = d0 ? Math.max(2, Math.round(d0.sale / mx * 150)) : 0;
    bars += '<td width="' + (cw + 2) + '" valign="bottom" align="center" style="height:165px;padding:0 1px;">' + (d0 === c.best ? '<div style="font-size:9px;color:#b45309;">★</div>' : '') +
      (d0 ? '<div style="width:' + cw + 'px;height:' + ht + 'px;background:' + (d0.sale >= c.avg ? accent : '#9ca3af') + ';margin:0 auto;"></div>' : '<div style="font-size:8px;color:#d1d5db;">–</div>') + '</td>';
    labels += '<td align="center" style="font-size:8px;color:#6b7280;padding-top:3px;border-top:1px solid #9ca3af;">' + dn + '</td>';
  }
  h.push('<tr><td style="padding:0 24px;"><table cellpadding="0" cellspacing="0" style="table-layout:fixed;"><tr>' + bars + '</tr><tr>' + labels + '</tr></table>' +
    '<div style="font-size:11px;color:#6b7280;margin-top:6px;"><span style="display:inline-block;width:10px;height:10px;background:' + accent + ';"></span> at or above the ' + inr_(c.avg) + ' daily average &nbsp; ' +
    '<span style="display:inline-block;width:10px;height:10px;background:#9ca3af;"></span> below average &nbsp; ★ best day</div>' +
    '<div style="font-size:12px;margin-top:8px;">Best day: <b>' + mrDdMon_(c.best.date) + ' (' + MR_DOW[mrDow_(c.best.date)] + ') — ' + inr_(c.best.sale) + '</b> &nbsp;·&nbsp; Lowest day: <b>' + mrDdMon_(c.low.date) + ' (' + MR_DOW[mrDow_(c.low.date)] + ') — ' + inr_(c.low.sale) + '</b></div></td></tr>');
  // weekday pattern
  h.push(mrSection_('Average sale by day of the week'));
  var wAvg = c.weekday.map(function (v, i) { return c.weekdayN[i] ? Math.round(v / c.weekdayN[i]) : 0; });
  var wMax = Math.max.apply(null, wAvg.concat([1]));
  h.push('<tr><td style="padding:0 24px;"><table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  [1, 2, 3, 4, 5, 6, 0].forEach(function (i) {
    h.push('<tr><td width="40"><b>' + MR_DOW[i] + '</b></td>' + mrHBar_(wAvg[i] / wMax, wAvg[i] === wMax ? accent : '#93c5fd', wAvg[i] ? inr_(wAvg[i]) : '—', c.weekdayN[i] + ' day' + (c.weekdayN[i] === 1 ? '' : 's')) + '</tr>');
  });
  h.push('</table></td></tr>');
  // payment mix
  h.push(mrSection_('How customers paid'));
  var tot = Math.max(c.upi + c.card + c.pluxee + c.cash, 1), mix = [['UPI', c.upi, '#6a35ff'], ['Cash', c.cash, '#0b8f5a'], ['Card', c.card, '#f59e0b'], ['Pluxee', c.pluxee, '#ec4899']];
  h.push('<tr><td style="padding:0 24px;"><table width="100%" cellpadding="0" cellspacing="0" style="height:22px;"><tr>' +
    mix.filter(function (m) { return m[1] > 0; }).map(function (m) { return '<td width="' + Math.max(1, Math.round(m[1] / tot * 100)) + '%" style="background:' + m[2] + ';height:22px;"></td>'; }).join('') + '</tr></table>' +
    '<div style="font-size:12px;margin-top:6px;">' + mix.map(function (m) { return '<span style="display:inline-block;width:10px;height:10px;background:' + m[2] + ';"></span> ' + m[0] + ' ' + inr_(m[1]) + ' (' + (m[1] / tot * 100).toFixed(0) + '%)'; }).join(' &nbsp; ') + '</div>' +
    '<div style="font-size:11px;color:#6b7280;margin-top:4px;">Cash is worked out as Final Sale minus UPI, Card and Pluxee.</div></td></tr>');
  // daily table
  h.push(mrSection_('Day-by-day summary'));
  h.push('<tr><td style="padding:0 24px 20px;"><table width="100%" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:11px;">' +
    '<tr style="background:#f3f4f6;color:#6b7280;"><td><b>DATE</b></td><td><b>CASHIER</b></td><td align="right"><b>FINAL SALE</b></td><td align="right"><b>UPI</b></td><td align="right"><b>EXPENSES</b></td><td align="right"><b>OWNER</b></td><td align="right"><b>VENDOR</b></td><td align="right"><b>UNBILLED</b></td><td align="right"><b>VARIANCE</b></td></tr>');
  c.days.forEach(function (d, i) {
    h.push('<tr style="border-bottom:1px solid #eef0f3;' + (i % 2 ? 'background:#fafafa;' : '') + '"><td>' + mrDdMon_(d.date) + ' ' + MR_DOW[mrDow_(d.date)] + '</td><td>' + esc_(d.cashier) + '</td><td align="right"><b>' + inr_(d.sale) + '</b></td><td align="right">' + inr_(d.upi) + '</td>' +
      '<td align="right">' + inr_(d.expenses) + '</td><td align="right">' + inr_(d.owners) + '</td><td align="right">' + inr_(d.vendors) + '</td><td align="right">' + inr_(d.unbilled) + '</td>' +
      '<td align="right" style="color:' + (Math.abs(d.variance) > 100 ? '#b91c1c' : '#374151') + ';">' + (d.variance > 0 ? '+' : '') + d.variance + '</td></tr>');
  });
  h.push('<tr style="background:#111827;color:#fff;font-weight:bold;"><td colspan="2">TOTAL (' + c.n + ' days)</td><td align="right">' + inr_(c.sale) + '</td><td align="right">' + inr_(c.upi) + '</td><td align="right">' + inr_(c.expenses) + '</td><td align="right">' + inr_(c.owners) + '</td><td align="right">' + inr_(c.vendors) + '</td><td align="right">' + inr_(c.unbilled) + '</td><td align="right">' + (c.variance > 0 ? '+' : '') + c.variance + '</td></tr>');
  h.push('</table><div style="font-size:10px;color:#9ca3af;margin-top:12px;">Generated automatically from the Daily Shift Register on ' + Utilities.formatDate(new Date(), MR_TZ, 'dd MMM yyyy, hh:mm a') + '. Excel and PDF copies are attached.</div></td></tr>');
  h.push('</table></div>');
  return h.join('');
}
function mrSection_(t) { return '<tr><td style="padding:20px 24px 8px;"><div style="font-size:12px;font-weight:bold;letter-spacing:1.5px;color:#111827;border-left:4px solid #111827;padding-left:8px;">' + t.toUpperCase() + '</div></td></tr>'; }
function mrHero_(label, val, a, b, accent) {
  var d = a - b, pc = mrPct_(a, b), up = d >= 0;
  return '<td width="50%" style="background:#f9fafb;border:1px solid #e5e7eb;border-top:4px solid ' + accent + ';padding:14px 16px;">' +
    '<div style="font-size:11px;color:#6b7280;letter-spacing:1px;">' + label + '</div>' +
    '<div style="font-size:28px;font-weight:bold;margin-top:4px;color:#111827;">' + val + '</div>' +
    '<div style="font-size:13px;margin-top:4px;color:' + (up ? '#047857' : '#b91c1c') + ';"><b>' + (pc == null ? 'new' : (up ? '▲ ' : '▼ ') + Math.abs(pc).toFixed(1) + '%') + '</b> &nbsp;' + mrSigned_(d) + ' vs last month</div></td>';
}
function mrHBar_(frac, color, valTxt, sub) {
  var w = Math.max(1, Math.round(Math.min(1, frac) * 100));
  return '<td><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="' + w + '%" style="background:' + color + ';height:14px;"></td><td style="height:14px;"></td></tr></table></td>' +
    '<td width="150" style="font-size:11px;color:#374151;white-space:nowrap;"><b>' + valTxt + '</b> <span style="color:#9ca3af;">' + sub + '</span></td>';
}

// ---------- WhatsApp ----------
function mrWaBlock_(branch, c, p) {
  if (!c.n) return '🏬 *' + branch + '*: no entries this month.';
  return '🏬 *' + branch + '*\n' +
    '• Final Sale: ' + inr_(c.sale) + ' (' + mrPctTxt_(c.sale, p.sale) + ', ' + mrSigned_(c.sale - p.sale) + ')\n' +
    '• Avg / day: ' + inr_(c.avg) + ' (' + mrPctTxt_(c.avg, p.avg) + ')\n' +
    '• Days: ' + c.n + ' · Best: ' + mrDdMon_(c.best.date) + ' ' + inr_(c.best.sale) + '\n' +
    '• Expenses: ' + inr_(c.expenses) + ' · Owner: ' + inr_(c.owners) + ' · Vendor: ' + inr_(c.vendors) + '\n' +
    '• Unbilled: ' + inr_(c.unbilled) + ' · Variance: ' + (c.variance > 0 ? '+' : '') + c.variance;
}
function mrSendWhatsApp_(text) {
  var key = PropertiesService.getScriptProperties().getProperty('CALLMEBOT_APIKEY');
  if (!key) return 'skipped (CALLMEBOT_APIKEY not set)';
  try {
    var r = UrlFetchApp.fetch('https://api.callmebot.com/whatsapp.php?phone=' + MONTHLY_REPORT_WHATSAPP + '&text=' + encodeURIComponent(text) + '&apikey=' + encodeURIComponent(key), { muteHttpExceptions: true });
    return 'HTTP ' + r.getResponseCode();
  } catch (e) { return 'error: ' + e; }
}

// ---------- Excel (.xlsx built directly, no Drive needed) ----------
// ---------- Excel helpers (.xlsx built directly, no Drive needed; NeoPOP colours) ----------
function mrXEsc_(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function mrXCol_(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
// cell: value, or {v, s(style id), f(formula)}
function mrXSheet_(rows, widths, extra) {
  var esc = mrXEsc_, col = mrXCol_;
  var x = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'];
  x.push('<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>');
  x.push('<cols>' + widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols><sheetData>');
  rows.forEach(function (r, ri) {
    x.push('<row r="' + (ri + 1) + '"' + (r.ht ? ' ht="' + r.ht + '" customHeight="1"' : '') + '>');
    (r.cells || r).forEach(function (cl, ci) {
      if (cl == null) return;
      var o = typeof cl === 'object' ? cl : { v: cl }, ref = col(ci) + (ri + 1), s = o.s ? ' s="' + o.s + '"' : '';
      if (o.f) x.push('<c r="' + ref + '"' + s + '><f>' + esc(o.f) + '</f></c>');
      else if (typeof o.v === 'number') x.push('<c r="' + ref + '"' + s + '><v>' + o.v + '</v></c>');
      else if (o.v === '' || o.v == null) x.push('<c r="' + ref + '"' + s + '/>');
      else x.push('<c r="' + ref + '"' + s + ' t="inlineStr"><is><t xml:space="preserve">' + esc(o.v) + '</t></is></c>');
    });
    x.push('</row>');
  });
  x.push('</sheetData>' + (extra || '') + '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>');
  return x.join('');
}
function mrXDataBar_(ref, rgb) {
  return '<conditionalFormatting sqref="' + ref + '"><cfRule type="dataBar" priority="1"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF' + rgb + '"/></dataBar></cfRule></conditionalFormatting>';
}
// styles: 0 normal, 1 title (black), 2 header (black/white), 3 money, 4 money bold, 5 pct, 6 int, 7 lime label, 8 total money (lime), 9 total label (lime), 10 bold text, 11 total int (lime)
function mrXStyles_() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="2"><numFmt numFmtId="164" formatCode="[&gt;=100000]&quot;₹&quot;##\\,##\\,##0;[&lt;0]&quot;-₹&quot;##,##0;&quot;₹&quot;##,##0"/><numFmt numFmtId="165" formatCode="+0.0%;[Red]-0.0%;0.0%"/></numFmts>' +
    '<fonts count="6"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0D0D0D"/><name val="Calibri"/></font></fonts>' +
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0D0D0D"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE5FE40"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF6A35FF"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFD2D2D2"/></bottom><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="12">' +
    '<xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/>' +
    '<xf xfId="0" numFmtId="0" fontId="2" fillId="2" borderId="0" applyFont="1" applyFill="1"/>' +
    '<xf xfId="0" numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="164" fontId="3" fillId="0" borderId="1" applyNumberFormat="1" applyFont="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="165" fontId="3" fillId="0" borderId="1" applyNumberFormat="1" applyFont="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="1" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="0" fontId="5" fillId="3" borderId="0" applyFont="1" applyFill="1"/>' +
    '<xf xfId="0" numFmtId="164" fontId="5" fillId="3" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>' +
    '<xf xfId="0" numFmtId="0" fontId="5" fillId="3" borderId="0" applyFont="1" applyFill="1"/>' +
    '<xf xfId="0" numFmtId="0" fontId="3" fillId="0" borderId="1" applyFont="1" applyBorder="1"/>' +
    '<xf xfId="0" numFmtId="1" fontId="5" fillId="3" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>' +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}
function mrXPack_(sheets) {
  var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
  var wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    sheets.map(function (s, i) { return '<sheet name="' + mrXEsc_(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') + '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';
  var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
    '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>';
  var files = [['[Content_Types].xml', ct],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', wb], ['xl/_rels/workbook.xml.rels', rels], ['xl/styles.xml', mrXStyles_()]]
    .concat(sheets.map(function (s, i) { return ['xl/worksheets/sheet' + (i + 1) + '.xml', s.xml]; }));
  var zip = Utilities.zip(files.map(function (f) { return Utilities.newBlob(f[1], 'application/xml', f[0]); }), 'report.xlsx');
  return Utilities.newBlob(zip.getBytes(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'report.xlsx');
}

function mrXlsx_(branch, ym, c, p) {
  var col = mrXCol_, sheetXml = mrXSheet_, dataBar = mrXDataBar_;
  var M = function (v) { return { v: Math.round(v || 0), s: 3 }; };
  // Sheet 1: Summary
  var S = [];
  S.push({ ht: 28, cells: [{ v: 'Lalitha Naturals — ' + branch + ' — Monthly Report ' + mrMonthName_(ym), s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }] });
  S.push([{ v: 'Compared with ' + mrMonthName_(p.ym) + '. Average sale/day = Final Sale ÷ days with a saved shift.', s: 0 }]);
  S.push([]);
  S.push([{ v: 'ITEM', s: 2 }, { v: mrShortMonth_(ym).toUpperCase(), s: 2 }, { v: mrShortMonth_(p.ym).toUpperCase(), s: 2 }, { v: 'DIFFERENCE', s: 2 }, { v: 'CHANGE %', s: 2 }]);
  var items = [['Final Sale', c.sale, p.sale], ['Average sale / day', c.avg, p.avg], ['Software Sale', c.software, p.software], ['Days recorded', c.n, p.n, 1],
    ['UPI', c.upi, p.upi], ['Card', c.card, p.card], ['Pluxee', c.pluxee, p.pluxee], ['Cash (approx.)', c.cash, p.cash], ['Expenses', c.expenses, p.expenses], ['Owner Bills', c.owners, p.owners],
    ['Vendor Pay', c.vendors, p.vendors], ['Staff Bills', c.staff, p.staff], ['Unbilled', c.unbilled, p.unbilled], ['Variance (net)', c.variance, p.variance], ['Days with variance over ₹100', c.varDays, p.varDays, 1]];
  items.forEach(function (it, i) {
    var r = i + 5, isInt = it[3];
    S.push([{ v: it[0], s: i < 2 ? 10 : 0 }, { v: it[1], s: isInt ? 6 : (i < 2 ? 4 : 3) }, { v: it[2], s: isInt ? 6 : 3 }, { f: 'B' + r + '-C' + r, s: isInt ? 6 : 3 }, { f: 'IF(C' + r + '=0,"",(B' + r + '-C' + r + ')/ABS(C' + r + '))', s: 5 }]);
  });
  S.push([]);
  S.push([{ v: 'Best day', s: 10 }, { v: c.best ? mrDdMon_(c.best.date) + ' (' + MR_DOW[mrDow_(c.best.date)] + ')' : '-' }, c.best ? M(c.best.sale) : '']);
  S.push([{ v: 'Lowest day', s: 10 }, { v: c.low ? mrDdMon_(c.low.date) + ' (' + MR_DOW[mrDow_(c.low.date)] + ')' : '-' }, c.low ? M(c.low.sale) : '']);
  var sumXml = sheetXml(S, [34, 16, 16, 16, 12], dataBar('B5:C6', '6A35FF'));
  // Sheet 2: Daily
  var D = [];
  var hd = ['Date', 'Day', 'Cashier', 'Final Sale', 'Software Sale', 'Grand Total', 'UPI', 'Card', 'Pluxee', 'Expenses', 'Owner Bills', 'Vendor Pay', 'Staff Bills', 'Unbilled', 'Variance', 'Closing Bal', 'Soiled'];
  D.push({ ht: 26, cells: [{ v: branch + ' — Daily Shift Register — ' + mrMonthName_(ym), s: 1 }].concat(hd.slice(1).map(function () { return { v: '', s: 1 }; })) });
  D.push(hd.map(function (t) { return { v: t.toUpperCase(), s: 2 }; }));
  c.days.forEach(function (d) {
    D.push([{ v: d.date, s: 0 }, { v: MR_DOW[mrDow_(d.date)], s: 0 }, { v: d.cashier, s: 0 }, { v: d.sale, s: 4 }, M(d.software), M(d.grand), M(d.upi), M(d.card), M(d.pluxee), M(d.expenses), M(d.owners), M(d.vendors), M(d.staff), M(d.unbilled), M(d.variance), M(d.closing), M(d.soiled)]);
  });
  var last = c.days.length + 2, tr = [{ v: 'TOTAL', s: 9 }, { v: c.n + ' days', s: 9 }, { v: 'Avg/day', s: 9 }];
  for (var k = 3; k < hd.length; k++) tr.push(k === 15 ? { v: '', s: 9 } : { f: 'SUM(' + col(k) + '3:' + col(k) + last + ')', s: 8 });
  D.push(tr);
  D.push([{ v: '', s: 0 }, { v: '', s: 0 }, { v: 'Average / day', s: 10 }, { f: 'IFERROR(AVERAGE(D3:D' + last + '),0)', s: 4 }]);
  var dailyXml = sheetXml(D, [12, 7, 18, 14, 14, 14, 12, 10, 10, 12, 12, 12, 12, 12, 11, 12, 10], c.days.length ? dataBar('D3:D' + last, '6A35FF') + dataBar('J3:J' + last, 'EE4D37') : '');
  // Sheet 3: Weekday
  var W = [{ ht: 26, cells: [{ v: 'Average sale by day of the week — ' + mrMonthName_(ym), s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }] },
    [{ v: 'DAY', s: 2 }, { v: 'DAYS', s: 2 }, { v: 'TOTAL SALE', s: 2 }, { v: 'AVERAGE SALE', s: 2 }]];
  [1, 2, 3, 4, 5, 6, 0].forEach(function (i) { W.push([{ v: MR_DOW[i], s: 10 }, { v: c.weekdayN[i], s: 6 }, M(c.weekday[i]), M(c.weekdayN[i] ? c.weekday[i] / c.weekdayN[i] : 0)]); });
  var wkXml = sheetXml(W, [12, 8, 16, 16], dataBar('D3:D9', '6A35FF'));
  return mrXPack_([{ name: 'Summary', xml: sumXml }, { name: 'Daily', xml: dailyXml }, { name: 'Weekday', xml: wkXml }]);
}

// ---------- CRED NeoPOP report theme (light / dark) ----------
// Same data as mrReportHtml_, styled like the Salary Book's NeoPOP theme:
// flat black/white, square corners, coloured 3D "plunk" edges, neon lime.
function mrReportHtmlPop_(branch, ym, c, p, dark) {
  var K = dark ? { bg: '#0d0d0d', card: '#121212', alt: '#1a1a1a', fg: '#ffffff', mu: '#8a8a8a', ln: '#3d3d3d', bd: '#ffffff', bar: '#e5fe40', bar2: '#3d3d3d', hdr: '#000000', thBg: '#e5fe40', thFg: '#0d0d0d', totBg: '#e5fe40', totFg: '#0d0d0d' }
                  : { bg: '#ffffff', card: '#ffffff', alt: '#f4f4f4', fg: '#0d0d0d', mu: '#5c5c5c', ln: '#d2d2d2', bd: '#0d0d0d', bar: '#0d0d0d', bar2: '#d2d2d2', hdr: '#0d0d0d', thBg: '#0d0d0d', thFg: '#ffffff', totBg: '#e5fe40', totFg: '#0d0d0d' };
  var PUR = '#6a35ff', LIME = '#e5fe40', ORG = '#ff8744', GRN = '#06c270', RED = '#ee4d37';
  var accent = branch.toLowerCase().indexOf('kurman') === 0 ? ORG : PUR;
  var F = 'font-family:Helvetica,Arial,sans-serif;', SERIF = "font-family:'Bodoni Moda',Didot,'Times New Roman',Georgia,serif;";
  var good = dark ? GRN : '#037a46', bad = RED;
  var h = [];
  function sec(t, col) { return '<tr><td style="padding:26px 26px 10px;"><table cellpadding="0" cellspacing="0"><tr><td style="width:12px;height:12px;background:' + (col || accent) + ';"></td><td style="padding-left:10px;font-size:12px;font-weight:bold;letter-spacing:2.5px;color:' + K.fg + ';">' + t.toUpperCase() + '</td></tr></table></td></tr>'; }
  function pill(a, b) {
    var pc = mrPct_(a, b), up = a - b >= 0;
    if (pc == null) return '<span style="background:' + K.alt + ';color:' + K.mu + ';padding:3px 8px;font-size:11px;font-weight:bold;letter-spacing:1px;">NEW</span>';
    return '<span style="background:' + (up ? GRN : RED) + ';color:#ffffff;padding:3px 8px;font-size:11px;font-weight:bold;letter-spacing:1px;">' + (up ? '▲ ' : '▼ ') + Math.abs(pc).toFixed(1) + '%</span>';
  }
  function hero(label, val, a, b, edge) {
    return '<td width="50%" valign="top" style="background:' + K.card + ';border:2px solid ' + K.bd + ';border-right:7px solid ' + edge + ';border-bottom:7px solid ' + edge + ';padding:16px 18px;">' +
      '<div style="font-size:10px;font-weight:bold;letter-spacing:2px;color:' + K.mu + ';">' + label + '</div>' +
      '<div style="' + SERIF + 'font-size:34px;font-weight:bold;color:' + K.fg + ';margin:6px 0 8px;">' + val + '</div>' +
      pill(a, b) + '<span style="font-size:12px;color:' + K.mu + ';padding-left:8px;">' + mrSigned_(a - b) + ' vs ' + mrShortMonth_(p.ym) + '</span></td>';
  }
  function hbar(frac, color, txt, sub, outline) {
    var w = Math.max(1, Math.round(Math.min(1, frac) * 100));
    return '<td><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="' + w + '%" style="background:' + color + ';height:16px;' + (outline ? 'border:1px solid ' + K.bd + ';' : '') + '"></td><td style="height:16px;"></td></tr></table></td>' +
      '<td width="160" style="font-size:11px;color:' + K.fg + ';white-space:nowrap;padding-left:6px;"><b>' + txt + '</b> <span style="color:' + K.mu + ';">' + sub + '</span></td>';
  }
  h.push('<div style="' + F + 'background:' + (dark ? '#000000' : '#efefef') + ';padding:18px;color:' + K.fg + ';">');
  h.push('<table width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;background:' + K.bg + ';border:2px solid ' + K.bd + ';">');
  // header
  h.push('<tr><td style="background:' + K.hdr + ';padding:22px 26px 20px;border-bottom:7px solid ' + LIME + ';">' +
    '<table width="100%" cellpadding="0" cellspacing="0"><tr><td>' +
    '<div style="color:' + LIME + ';font-size:11px;font-weight:bold;letter-spacing:3px;">LALITHA NATURALS · MONTHLY REPORT</div>' +
    '<div style="' + SERIF + 'color:#ffffff;font-size:38px;font-weight:bold;margin-top:6px;">' + esc_(branch) + '</div>' +
    '<div style="color:#bdbdbd;font-size:13px;margin-top:4px;letter-spacing:1px;">' + mrMonthName_(ym).toUpperCase() + '  ·  VS ' + mrMonthName_(p.ym).toUpperCase() + '</div></td>' +
    '<td align="right" valign="top"><span style="display:inline-block;background:' + accent + ';color:#ffffff;font-size:11px;font-weight:bold;letter-spacing:2px;padding:7px 12px;border-right:4px solid #ffffff;border-bottom:4px solid #ffffff;">' + c.n + ' DAYS</span></td></tr></table></td></tr>');
  if (!c.n) {
    h.push('<tr><td style="padding:26px;font-size:14px;">No Daily Shift Register entries were saved for ' + esc_(branch) + ' in ' + mrMonthName_(ym) + '.</td></tr></table></div>');
    return h.join('');
  }
  // heroes
  h.push('<tr><td style="padding:24px 26px 4px;"><table width="100%" cellpadding="0" cellspacing="0"><tr>' +
    hero('TOTAL FINAL SALE', inr_(c.sale), c.sale, p.sale, PUR) + '<td width="18"></td>' +
    hero('AVERAGE SALE / DAY', inr_(c.avg), c.avg, p.avg, dark ? LIME : '#b9cf1c') + '</tr></table>' +
    '<div style="font-size:11px;color:' + K.mu + ';margin-top:10px;">Average = total ÷ ' + c.n + ' days with a saved shift (of ' + c.calDays + '). ' + mrMonthName_(p.ym) + ': ' + inr_(p.sale) + ' over ' + p.n + ' days.</div></td></tr>');
  // mini tiles
  var tiles = [['EXPENSES', c.expenses, p.expenses, RED], ['OWNER BILLS', c.owners, p.owners, PUR], ['VENDOR PAY', c.vendors, p.vendors, ORG], ['UNBILLED', c.unbilled, p.unbilled, GRN]];
  h.push('<tr><td style="padding:14px 26px 0;"><table width="100%" cellpadding="0" cellspacing="0"><tr>' + tiles.map(function (t, i) {
    var d = t[1] - t[2];
    return (i ? '<td width="12"></td>' : '') + '<td width="25%" valign="top" style="background:' + K.card + ';border:1px solid ' + K.bd + ';border-right:5px solid ' + t[3] + ';border-bottom:5px solid ' + t[3] + ';padding:10px 12px;">' +
      '<div style="font-size:9px;font-weight:bold;letter-spacing:1.5px;color:' + K.mu + ';">' + t[0] + '</div>' +
      '<div style="' + SERIF + 'font-size:20px;font-weight:bold;color:' + K.fg + ';margin-top:4px;">' + inr_(t[1]) + '</div>' +
      '<div style="font-size:10px;color:' + K.mu + ';margin-top:2px;">' + mrSigned_(d) + ' vs ' + mrShortMonth_(p.ym) + '</div></td>';
  }).join('') + '</tr></table></td></tr>');
  // comparison table
  h.push(sec('This month vs last month'));
  var rows = [
    ['Final Sale', c.sale, p.sale, 1], ['Average sale / day', c.avg, p.avg, 1], ['Software Sale', c.software, p.software, 1],
    ['Days recorded', c.n, p.n, 0, true], ['UPI', c.upi, p.upi, 0], ['Card', c.card, p.card, 0], ['Cash (approx.)', c.cash, p.cash, 0],
    ['Expenses', c.expenses, p.expenses, -1], ['Owner Bills', c.owners, p.owners, 0], ['Vendor Pay', c.vendors, p.vendors, 0],
    ['Staff Bills', c.staff, p.staff, 0], ['Unbilled', c.unbilled, p.unbilled, 0], ['Variance (net)', c.variance, p.variance, 0, 'v'],
    ['Days with variance over ₹100', c.varDays, p.varDays, -1, true]];
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="8" cellspacing="0" style="border-collapse:collapse;font-size:12px;border:1px solid ' + K.bd + ';">' +
    '<tr style="background:' + K.thBg + ';color:' + K.thFg + ';font-size:10px;letter-spacing:1.5px;"><td><b>ITEM</b></td><td align="right"><b>' + mrShortMonth_(ym).toUpperCase() + '</b></td><td align="right"><b>' + mrShortMonth_(p.ym).toUpperCase() + '</b></td><td align="right"><b>DIFFERENCE</b></td><td align="right"><b>CHANGE</b></td></tr>');
  rows.forEach(function (r, i) {
    var d = r[1] - r[2], pc = mrPct_(r[1], r[2]);
    var ok = r[3] === 0 ? null : (r[3] > 0 ? d >= 0 : d <= 0);
    var col = d === 0 || ok === null ? K.fg : (ok ? good : bad);
    var fmt = r[4] === 'v' ? mrSigned_ : r[4] ? function (x) { return String(x); } : inr_;
    var dtxt = r[4] === true ? (d > 0 ? '+' : '') + d : mrSigned_(d);
    h.push('<tr style="border-top:1px solid ' + K.ln + ';' + (i % 2 ? 'background:' + K.alt + ';' : '') + (i < 2 ? 'font-weight:bold;' : '') + '"><td>' + r[0] + '</td><td align="right">' + fmt(r[1]) + '</td><td align="right" style="color:' + K.mu + ';">' + fmt(r[2]) + '</td>' +
      '<td align="right" style="color:' + col + ';font-weight:bold;">' + dtxt + '</td><td align="right" style="color:' + col + ';font-weight:bold;">' + (pc == null ? '—' : (pc >= 0 ? '▲ ' : '▼ ') + Math.abs(pc).toFixed(1) + '%') + '</td></tr>');
  });
  h.push('</table></td></tr>');
  // at a glance
  h.push(sec('At a glance', PUR));
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  [['Final Sale', c.sale, p.sale], ['Avg / day', c.avg, p.avg], ['Expenses', c.expenses, p.expenses], ['Owner Bills', c.owners, p.owners], ['Vendor Pay', c.vendors, p.vendors], ['Unbilled', c.unbilled, p.unbilled]].forEach(function (r) {
    var mx = Math.max(r[1], r[2], 1);
    h.push('<tr><td width="90" rowspan="2" style="font-weight:bold;letter-spacing:.5px;">' + r[0] + '</td>' + hbar(r[1] / mx, K.bar, inr_(r[1]), mrShortMonth_(ym)) + '</tr><tr>' + hbar(r[2] / mx, K.bar2, inr_(r[2]), mrShortMonth_(p.ym)) + '</tr><tr><td colspan="3" style="height:8px;"></td></tr>');
  });
  h.push('</table></td></tr>');
  // daily chart
  h.push(sec('Daily Final Sale — ' + mrMonthName_(ym), ORG));
  var mx = Math.max.apply(null, c.days.map(function (d) { return d.sale; }).concat([1]));
  var byDate = {}; c.days.forEach(function (d) { byDate[+d.date.slice(8, 10)] = d; });
  var cw = Math.floor(680 / c.calDays) - 2, bars = '', labels = '';
  for (var dn = 1; dn <= c.calDays; dn++) {
    var d0 = byDate[dn], ht = d0 ? Math.max(2, Math.round(d0.sale / mx * 150)) : 0, isBest = d0 === c.best;
    bars += '<td width="' + (cw + 2) + '" valign="bottom" align="center" style="height:165px;padding:0 1px;">' +
      (d0 ? '<div style="width:' + (isBest ? cw - 2 : cw) + 'px;height:' + ht + 'px;background:' + (isBest ? LIME : d0.sale >= c.avg ? PUR : K.bar2) + ';' + (isBest ? 'border:1px solid ' + K.bd + ';' : '') + 'margin:0 auto;"></div>' : '<div style="font-size:8px;color:' + K.mu + ';">–</div>') + '</td>';
    labels += '<td align="center" style="font-size:8px;color:' + K.mu + ';padding-top:4px;border-top:2px solid ' + K.bd + ';">' + dn + '</td>';
  }
  h.push('<tr><td style="padding:0 26px;"><table cellpadding="0" cellspacing="0" style="table-layout:fixed;"><tr>' + bars + '</tr><tr>' + labels + '</tr></table>' +
    '<div style="font-size:11px;color:' + K.mu + ';margin-top:8px;"><span style="display:inline-block;width:10px;height:10px;background:' + PUR + ';"></span> at or above ' + inr_(c.avg) + ' average &nbsp; ' +
    '<span style="display:inline-block;width:10px;height:10px;background:' + K.bar2 + ';"></span> below average &nbsp; <span style="display:inline-block;width:10px;height:10px;background:' + LIME + ';border:1px solid ' + K.bd + ';"></span> best day</div>' +
    '<table cellpadding="0" cellspacing="0" style="margin-top:12px;"><tr>' +
    '<td style="background:' + LIME + ';color:#0d0d0d;padding:8px 12px;font-size:12px;border-right:4px solid ' + K.bd + ';border-bottom:4px solid ' + K.bd + ';"><b>BEST</b> ' + mrDdMon_(c.best.date) + ' ' + MR_DOW[mrDow_(c.best.date)] + ' · <b>' + inr_(c.best.sale) + '</b></td><td width="14"></td>' +
    '<td style="background:' + K.alt + ';color:' + K.fg + ';padding:8px 12px;font-size:12px;border:1px solid ' + K.ln + ';"><b>LOWEST</b> ' + mrDdMon_(c.low.date) + ' ' + MR_DOW[mrDow_(c.low.date)] + ' · <b>' + inr_(c.low.sale) + '</b></td></tr></table></td></tr>');
  // weekday
  h.push(sec('Average sale by day of the week', GRN));
  var wAvg = c.weekday.map(function (v, i) { return c.weekdayN[i] ? Math.round(v / c.weekdayN[i]) : 0; }), wMax = Math.max.apply(null, wAvg.concat([1]));
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  [1, 2, 3, 4, 5, 6, 0].forEach(function (i) {
    h.push('<tr><td width="44" style="font-weight:bold;letter-spacing:1px;">' + MR_DOW[i].toUpperCase() + '</td>' + hbar(wAvg[i] / wMax, wAvg[i] === wMax ? GRN : K.bar, wAvg[i] ? inr_(wAvg[i]) : '—', c.weekdayN[i] + ' day' + (c.weekdayN[i] === 1 ? '' : 's')) + '</tr>');
  });
  h.push('</table></td></tr>');
  // payment mix
  h.push(sec('How customers paid', PUR));
  var tot = Math.max(c.upi + c.card + c.pluxee + c.cash, 1), mix = [['UPI', c.upi, PUR], ['CASH', c.cash, GRN], ['CARD', c.card, ORG], ['PLUXEE', c.pluxee, '#ff5fa2']];
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ' + K.bd + ';"><tr>' +
    mix.filter(function (m) { return m[1] > 0; }).map(function (m) { return '<td width="' + Math.max(1, Math.round(m[1] / tot * 100)) + '%" style="background:' + m[2] + ';height:26px;"></td>'; }).join('') + '</tr></table>' +
    '<table cellpadding="0" cellspacing="0" style="margin-top:10px;font-size:11px;"><tr>' + mix.map(function (m) {
      return '<td style="padding-right:16px;"><span style="display:inline-block;width:10px;height:10px;background:' + m[2] + ';"></span> <b>' + m[0] + '</b> ' + inr_(m[1]) + ' <span style="color:' + K.mu + ';">' + (m[1] / tot * 100).toFixed(0) + '%</span></td>';
    }).join('') + '</tr></table><div style="font-size:10px;color:' + K.mu + ';margin-top:4px;">Cash = Final Sale minus UPI, Card and Pluxee.</div></td></tr>');
  // daily table
  h.push(sec('Day-by-day summary', ORG));
  h.push('<tr><td style="padding:0 26px 24px;"><table width="100%" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:10.5px;border:1px solid ' + K.bd + ';">' +
    '<tr style="background:' + K.thBg + ';color:' + K.thFg + ';font-size:9px;letter-spacing:1px;"><td><b>DATE</b></td><td><b>CASHIER</b></td><td align="right"><b>FINAL SALE</b></td><td align="right"><b>UPI</b></td><td align="right"><b>EXPENSES</b></td><td align="right"><b>OWNER</b></td><td align="right"><b>VENDOR</b></td><td align="right"><b>UNBILLED</b></td><td align="right"><b>VARIANCE</b></td></tr>');
  c.days.forEach(function (d, i) {
    h.push('<tr style="border-top:1px solid ' + K.ln + ';' + (i % 2 ? 'background:' + K.alt + ';' : '') + '"><td>' + mrDdMon_(d.date) + ' ' + MR_DOW[mrDow_(d.date)] + '</td><td>' + esc_(d.cashier) + '</td><td align="right"><b>' + inr_(d.sale) + '</b></td><td align="right">' + inr_(d.upi) + '</td>' +
      '<td align="right">' + inr_(d.expenses) + '</td><td align="right">' + inr_(d.owners) + '</td><td align="right">' + inr_(d.vendors) + '</td><td align="right">' + inr_(d.unbilled) + '</td>' +
      '<td align="right" style="font-weight:bold;color:' + (Math.abs(d.variance) > 100 ? RED : K.fg) + ';">' + (d.variance > 0 ? '+' : '') + d.variance + '</td></tr>');
  });
  h.push('<tr style="background:' + K.totBg + ';color:' + K.totFg + ';font-weight:bold;"><td colspan="2">TOTAL · ' + c.n + ' DAYS</td><td align="right">' + inr_(c.sale) + '</td><td align="right">' + inr_(c.upi) + '</td><td align="right">' + inr_(c.expenses) + '</td><td align="right">' + inr_(c.owners) + '</td><td align="right">' + inr_(c.vendors) + '</td><td align="right">' + inr_(c.unbilled) + '</td><td align="right">' + (c.variance > 0 ? '+' : '') + c.variance + '</td></tr>');
  h.push('</table><div style="font-size:9px;color:' + K.mu + ';margin-top:14px;letter-spacing:1px;">GENERATED FROM THE DAILY SHIFT REGISTER · ' + Utilities.formatDate(new Date(), MR_TZ, 'dd MMM yyyy, hh:mm a').toUpperCase() + '</div></td></tr>');
  h.push('</table></div>');
  return h.join('');
}

// ---------- Branch comparison (NeoPOP Light): Gajuwaka vs Kurmannapalem ----------
var MR_BCOL = ['#6a35ff', '#ff8744']; // branch 1 purple, branch 2 orange
function mrCompareHtmlPop_(ym, A, B) {
  // A/B = { name, c (this month stats), p (previous month stats) }
  var K = { bg: '#ffffff', alt: '#f4f4f4', fg: '#0d0d0d', mu: '#5c5c5c', ln: '#d2d2d2', bd: '#0d0d0d' };
  var LIME = '#e5fe40', GRN = '#06c270', RED = '#ee4d37', CA = MR_BCOL[0], CB = MR_BCOL[1];
  var F = 'font-family:Helvetica,Arial,sans-serif;', SERIF = "font-family:'Bodoni Moda',Didot,'Times New Roman',Georgia,serif;";
  var a = A.c, b = B.c, tot = a.sale + b.sale, ptot = A.p.sale + B.p.sale;
  var h = [];
  function sec(t, col) { return '<tr><td style="padding:26px 26px 10px;"><table cellpadding="0" cellspacing="0"><tr><td style="width:12px;height:12px;background:' + col + ';"></td><td style="padding-left:10px;font-size:12px;font-weight:bold;letter-spacing:2.5px;">' + t.toUpperCase() + '</td></tr></table></td></tr>'; }
  function pill(x, y) {
    var pc = mrPct_(x, y); if (pc == null) return '<span style="background:' + K.alt + ';color:' + K.mu + ';padding:3px 8px;font-size:11px;font-weight:bold;">NEW</span>';
    return '<span style="background:' + (x >= y ? GRN : RED) + ';color:#fff;padding:3px 8px;font-size:11px;font-weight:bold;letter-spacing:1px;">' + (x >= y ? '▲ ' : '▼ ') + Math.abs(pc).toFixed(1) + '%</span>';
  }
  function card(S, col) {
    return '<td width="33%" valign="top" style="border:2px solid ' + K.bd + ';border-right:7px solid ' + col + ';border-bottom:7px solid ' + col + ';padding:14px 16px;">' +
      '<div style="font-size:10px;font-weight:bold;letter-spacing:2px;color:' + K.mu + ';">' + esc_(S.name).toUpperCase() + '</div>' +
      '<div style="' + SERIF + 'font-size:28px;font-weight:bold;margin:6px 0;">' + inr_(S.c.sale) + '</div>' + pill(S.c.sale, S.p.sale) +
      '<div style="font-size:11px;color:' + K.mu + ';margin-top:8px;">Avg/day <b style="color:' + K.fg + ';">' + inr_(S.c.avg) + '</b> · ' + S.c.n + ' days</div></td>';
  }
  function bar2(va, vb, mx, fa, fb) {
    fa = fa || inr_; fb = fb || inr_;
    var wa = Math.max(1, Math.round(va / mx * 100)), wb = Math.max(1, Math.round(vb / mx * 100));
    return '<td><table width="100%" cellpadding="0" cellspacing="0"><tr><td width="' + wa + '%" style="background:' + CA + ';height:13px;"></td><td></td></tr></table>' +
      '<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:3px;"><tr><td width="' + wb + '%" style="background:' + CB + ';height:13px;"></td><td></td></tr></table></td>' +
      '<td width="150" style="font-size:11px;white-space:nowrap;padding-left:6px;"><b style="color:' + CA + ';">' + fa(va) + '</b><br><b style="color:' + CB + ';">' + fb(vb) + '</b></td>';
  }
  h.push('<div style="' + F + 'background:#efefef;padding:18px;color:' + K.fg + ';">');
  h.push('<table width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;background:' + K.bg + ';border:2px solid ' + K.bd + ';">');
  h.push('<tr><td style="background:#0d0d0d;padding:22px 26px 20px;border-bottom:7px solid ' + LIME + ';">' +
    '<div style="color:' + LIME + ';font-size:11px;font-weight:bold;letter-spacing:3px;">LALITHA NATURALS · BRANCH COMPARISON</div>' +
    '<div style="' + SERIF + 'color:#fff;font-size:34px;font-weight:bold;margin-top:6px;">' + esc_(A.name) + ' <span style="color:' + LIME + ';">vs</span> ' + esc_(B.name) + '</div>' +
    '<div style="color:#bdbdbd;font-size:13px;margin-top:4px;letter-spacing:1px;">' + mrMonthName_(ym).toUpperCase() + '  ·  WITH CHANGE FROM ' + mrMonthName_(A.p.ym).toUpperCase() + '</div></td></tr>');
  // three cards: A, B, combined
  h.push('<tr><td style="padding:24px 26px 4px;"><table width="100%" cellpadding="0" cellspacing="0"><tr>' + card(A, CA) + '<td width="14"></td>' + card(B, CB) + '<td width="14"></td>' +
    '<td width="33%" valign="top" style="background:' + LIME + ';border:2px solid ' + K.bd + ';border-right:7px solid ' + K.bd + ';border-bottom:7px solid ' + K.bd + ';padding:14px 16px;">' +
    '<div style="font-size:10px;font-weight:bold;letter-spacing:2px;">BOTH BRANCHES</div><div style="' + SERIF + 'font-size:28px;font-weight:bold;margin:6px 0;">' + inr_(tot) + '</div>' + pill(tot, ptot) +
    '<div style="font-size:11px;margin-top:8px;">' + mrSigned_(tot - ptot) + ' vs ' + mrShortMonth_(A.p.ym) + '</div></td></tr></table></td></tr>');
  // share of sales
  var sa = tot ? a.sale / tot * 100 : 50;
  h.push(sec('Share of total sale', '#0d0d0d'));
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="0" cellspacing="0" style="border:2px solid ' + K.bd + ';"><tr>' +
    '<td width="' + Math.max(1, Math.round(sa)) + '%" style="background:' + CA + ';color:#fff;font-size:12px;font-weight:bold;padding:7px 10px;">' + esc_(A.name).toUpperCase() + ' ' + sa.toFixed(0) + '%</td>' +
    '<td style="background:' + CB + ';color:#0d0d0d;font-size:12px;font-weight:bold;padding:7px 10px;" align="right">' + esc_(B.name).toUpperCase() + ' ' + (100 - sa).toFixed(0) + '%</td></tr></table></td></tr>');
  // side-by-side table
  h.push(sec('Side by side — ' + mrMonthName_(ym), CA));
  var rows = [['Final Sale', 'sale'], ['Average sale / day', 'avg'], ['Days recorded', 'n', 1], ['Software Sale', 'software'], ['UPI', 'upi'], ['Card', 'card'], ['Cash (approx.)', 'cash'],
    ['Expenses', 'expenses'], ['Owner Bills', 'owners'], ['Vendor Pay', 'vendors'], ['Staff Bills', 'staff'], ['Unbilled', 'unbilled'], ['Variance (net)', 'variance', 'v'], ['Days with variance over ₹100', 'varDays', 1]];
  h.push('<tr><td style="padding:0 26px;"><table width="100%" cellpadding="7" cellspacing="0" style="border-collapse:collapse;font-size:11.5px;border:1px solid ' + K.bd + ';">' +
    '<tr style="background:#0d0d0d;color:#fff;font-size:9.5px;letter-spacing:1px;"><td><b>ITEM</b></td><td align="right"><b style="color:#c9b6ff;">' + esc_(A.name).toUpperCase() + '</b></td><td align="right"><b>CHANGE</b></td><td align="right"><b style="color:#ffb98f;">' + esc_(B.name).toUpperCase() + '</b></td><td align="right"><b>CHANGE</b></td><td align="right"><b>GAP (' + esc_(A.name.slice(0, 3)).toUpperCase() + '−' + esc_(B.name.slice(0, 3)).toUpperCase() + ')</b></td><td align="right" style="background:' + LIME + ';color:#0d0d0d;"><b>TOTAL</b></td></tr>');
  rows.forEach(function (r, i) {
    var k = r[1], va = a[k], vb = b[k], fmt = r[2] === 'v' ? mrSigned_ : r[2] ? String : inr_;
    var ch = function (S) { var pc = mrPct_(S.c[k], S.p[k]); return pc == null ? '—' : '<span style="color:' + (S.c[k] >= S.p[k] ? '#037a46' : RED) + ';">' + (pc >= 0 ? '▲' : '▼') + Math.abs(pc).toFixed(1) + '%</span>'; };
    var gap = va - vb, totv = k === 'avg' ? '—' : fmt(va + vb);
    h.push('<tr style="border-top:1px solid ' + K.ln + ';' + (i % 2 ? 'background:' + K.alt + ';' : '') + (i < 2 ? 'font-weight:bold;' : '') + '"><td>' + r[0] + '</td><td align="right">' + fmt(va) + '</td><td align="right" style="font-size:10px;">' + ch(A) + '</td>' +
      '<td align="right">' + fmt(vb) + '</td><td align="right" style="font-size:10px;">' + ch(B) + '</td><td align="right" style="font-weight:bold;color:' + (gap >= 0 ? CA : CB) + ';">' + (r[2] === 1 ? (gap > 0 ? '+' : '') + gap : mrSigned_(gap)) + '</td>' +
      '<td align="right" style="font-weight:bold;background:#f8ffc9;">' + totv + '</td></tr>');
  });
  h.push('</table><div style="font-size:10px;color:' + K.mu + ';margin-top:6px;">CHANGE = vs ' + mrMonthName_(A.p.ym) + ' for that branch. GAP = ' + esc_(A.name) + ' minus ' + esc_(B.name) + ' (purple: ' + esc_(A.name) + ' higher, orange: ' + esc_(B.name) + ' higher).</div></td></tr>');
  // at a glance bars
  h.push(sec('At a glance', CB));
  h.push('<tr><td style="padding:0 26px;"><table cellpadding="0" cellspacing="0" style="margin-bottom:8px;font-size:11px;"><tr><td style="width:10px;height:10px;background:' + CA + ';"></td><td style="padding:0 14px 0 6px;"><b>' + esc_(A.name) + '</b></td><td style="width:10px;height:10px;background:' + CB + ';"></td><td style="padding-left:6px;"><b>' + esc_(B.name) + '</b></td></tr></table>' +
    '<table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  [['Final Sale', 'sale'], ['Avg / day', 'avg'], ['UPI', 'upi'], ['Expenses', 'expenses'], ['Owner Bills', 'owners'], ['Vendor Pay', 'vendors'], ['Unbilled', 'unbilled']].forEach(function (r) {
    var mx = Math.max(a[r[1]], b[r[1]], 1);
    h.push('<tr><td width="90" style="font-weight:bold;">' + r[0] + '</td>' + bar2(a[r[1]], b[r[1]], mx) + '</tr><tr><td colspan="3" style="height:6px;"></td></tr>');
  });
  h.push('</table></td></tr>');
  // daily: paired bars
  h.push(sec('Daily Final Sale — both branches', CA));
  var da = {}, db = {}; a.days.forEach(function (d) { da[+d.date.slice(8, 10)] = d.sale; }); b.days.forEach(function (d) { db[+d.date.slice(8, 10)] = d.sale; });
  var cal = a.calDays || b.calDays, mx = 1, dn;
  for (dn = 1; dn <= cal; dn++) mx = Math.max(mx, da[dn] || 0, db[dn] || 0);
  var cw = Math.max(3, Math.floor((680 / cal - 3) / 2)), bars = '', labels = '';
  for (dn = 1; dn <= cal; dn++) {
    var ha = da[dn] ? Math.max(2, Math.round(da[dn] / mx * 150)) : 0, hb = db[dn] ? Math.max(2, Math.round(db[dn] / mx * 150)) : 0;
    bars += '<td valign="bottom" style="height:160px;padding:0 1px;"><table cellpadding="0" cellspacing="0"><tr>' +
      '<td valign="bottom"><div style="width:' + cw + 'px;height:' + ha + 'px;background:' + CA + ';"></div></td>' +
      '<td valign="bottom"><div style="width:' + cw + 'px;height:' + hb + 'px;background:' + CB + ';"></div></td></tr></table></td>';
    labels += '<td align="center" style="font-size:8px;color:' + K.mu + ';padding-top:4px;border-top:2px solid ' + K.bd + ';">' + dn + '</td>';
  }
  h.push('<tr><td style="padding:0 26px;"><table cellpadding="0" cellspacing="0"><tr>' + bars + '</tr><tr>' + labels + '</tr></table>' +
    '<div style="font-size:11px;color:' + K.mu + ';margin-top:8px;"><span style="display:inline-block;width:10px;height:10px;background:' + CA + ';"></span> ' + esc_(A.name) + ' &nbsp; <span style="display:inline-block;width:10px;height:10px;background:' + CB + ';"></span> ' + esc_(B.name) + '</div></td></tr>');
  // best days + weekday
  h.push(sec('Best day & day-of-week pattern', GRN));
  function wk(S) { return S.weekday.map(function (v, i) { return S.weekdayN[i] ? Math.round(v / S.weekdayN[i]) : 0; }); }
  var wa = wk(a), wb = wk(b), wmx = Math.max.apply(null, wa.concat(wb).concat([1]));
  h.push('<tr><td style="padding:0 26px;"><table cellpadding="0" cellspacing="0" style="margin-bottom:12px;"><tr>' +
    [[A, CA], [B, CB]].map(function (x, i) {
      var S = x[0].c; return (i ? '<td width="14"></td>' : '') + '<td style="border:2px solid ' + K.bd + ';border-right:5px solid ' + x[1] + ';border-bottom:5px solid ' + x[1] + ';padding:8px 12px;font-size:12px;"><b>' + esc_(x[0].name).toUpperCase() + '</b> best: ' +
        (S.best ? mrDdMon_(S.best.date) + ' ' + MR_DOW[mrDow_(S.best.date)] + ' · <b>' + inr_(S.best.sale) + '</b>' : '—') + '</td>';
    }).join('') + '</tr></table><table width="100%" cellpadding="3" cellspacing="0" style="font-size:12px;">');
  [1, 2, 3, 4, 5, 6, 0].forEach(function (i) { h.push('<tr><td width="44" style="font-weight:bold;">' + MR_DOW[i].toUpperCase() + '</td>' + bar2(wa[i], wb[i], wmx) + '</tr>'); });
  h.push('</table></td></tr>');
  // daily table
  h.push(sec('Day-by-day — Final Sale', '#0d0d0d'));
  h.push('<tr><td style="padding:0 26px 24px;"><table width="100%" cellpadding="5" cellspacing="0" style="border-collapse:collapse;font-size:10.5px;border:1px solid ' + K.bd + ';">' +
    '<tr style="background:#0d0d0d;color:#fff;font-size:9px;letter-spacing:1px;"><td><b>DATE</b></td><td align="right"><b>' + esc_(A.name).toUpperCase() + '</b></td><td align="right"><b>' + esc_(B.name).toUpperCase() + '</b></td><td align="right"><b>GAP</b></td><td align="right"><b>TOTAL</b></td><td align="right"><b>HIGHER</b></td></tr>');
  for (dn = 1; dn <= cal; dn++) {
    var x1 = da[dn], x2 = db[dn]; if (x1 == null && x2 == null) continue;
    var iso = ym + '-' + (dn < 10 ? '0' : '') + dn, g = (x1 || 0) - (x2 || 0);
    h.push('<tr style="border-top:1px solid ' + K.ln + ';' + (dn % 2 ? '' : 'background:' + K.alt + ';') + '"><td>' + mrDdMon_(iso) + ' ' + MR_DOW[mrDow_(iso)] + '</td><td align="right">' + (x1 == null ? '—' : inr_(x1)) + '</td><td align="right">' + (x2 == null ? '—' : inr_(x2)) + '</td>' +
      '<td align="right" style="font-weight:bold;color:' + (g >= 0 ? CA : CB) + ';">' + mrSigned_(g) + '</td><td align="right"><b>' + inr_((x1 || 0) + (x2 || 0)) + '</b></td><td align="right"><span style="display:inline-block;width:9px;height:9px;background:' + (g >= 0 ? CA : CB) + ';"></span></td></tr>');
  }
  h.push('<tr style="background:' + LIME + ';font-weight:bold;"><td>TOTAL</td><td align="right">' + inr_(a.sale) + '</td><td align="right">' + inr_(b.sale) + '</td><td align="right">' + mrSigned_(a.sale - b.sale) + '</td><td align="right">' + inr_(tot) + '</td><td></td></tr>');
  h.push('</table><div style="font-size:9px;color:' + K.mu + ';margin-top:14px;letter-spacing:1px;">GENERATED FROM THE DAILY SHIFT REGISTER · ' + Utilities.formatDate(new Date(), MR_TZ, 'dd MMM yyyy, hh:mm a').toUpperCase() + '</div></td></tr>');
  h.push('</table></div>');
  return h.join('');
}

function mrCompareXlsx_(ym, A, B) {
  var a = A.c, b = B.c, M = function (v) { return { v: Math.round(v || 0), s: 3 }; };
  var S = [{ ht: 28, cells: [{ v: 'Lalitha Naturals — ' + A.name + ' vs ' + B.name + ' — ' + mrMonthName_(ym), s: 1 }].concat([1, 2, 3, 4, 5, 6, 7].map(function () { return { v: '', s: 1 }; })) },
    [{ v: 'GAP = ' + A.name + ' minus ' + B.name + '. Change % = vs ' + mrMonthName_(A.p.ym) + ' for that branch.' }], [],
    [{ v: 'ITEM', s: 2 }, { v: A.name.toUpperCase(), s: 2 }, { v: B.name.toUpperCase(), s: 2 }, { v: 'GAP', s: 2 }, { v: 'TOTAL', s: 2 }, { v: A.name.toUpperCase() + ' CHANGE %', s: 2 }, { v: B.name.toUpperCase() + ' CHANGE %', s: 2 }, { v: 'SHARE OF ' + A.name.toUpperCase(), s: 2 }]];
  var rows = [['Final Sale', 'sale'], ['Average sale / day', 'avg'], ['Days recorded', 'n', 1], ['Software Sale', 'software'], ['UPI', 'upi'], ['Card', 'card'], ['Pluxee', 'pluxee'], ['Cash (approx.)', 'cash'],
    ['Expenses', 'expenses'], ['Owner Bills', 'owners'], ['Vendor Pay', 'vendors'], ['Staff Bills', 'staff'], ['Unbilled', 'unbilled'], ['Variance (net)', 'variance'], ['Days with variance over ₹100', 'varDays', 1]];
  rows.forEach(function (r, i) {
    var k = r[1], n = i + 5, st = r[2] ? 6 : (i < 2 ? 4 : 3);
    var pa = A.p[k] ? (a[k] - A.p[k]) / Math.abs(A.p[k]) : '', pb = B.p[k] ? (b[k] - B.p[k]) / Math.abs(B.p[k]) : '';
    S.push([{ v: r[0], s: i < 2 ? 10 : 0 }, { v: a[k], s: st }, { v: b[k], s: st }, { f: 'B' + n + '-C' + n, s: st }, k === 'avg' ? { v: '', s: 0 } : { f: 'B' + n + '+C' + n, s: st },
      { v: pa === '' ? '' : pa, s: 5 }, { v: pb === '' ? '' : pb, s: 5 }, k === 'avg' || k === 'n' || k === 'varDays' ? { v: '', s: 0 } : { f: 'IF(B' + n + '+C' + n + '=0,"",B' + n + '/(B' + n + '+C' + n + '))', s: 5 }]);
  });
  var sumXml = mrXSheet_(S, [30, 16, 16, 15, 16, 16, 18, 16], mrXDataBar_('B5:C5', '6A35FF'));
  var da = {}, db = {}; a.days.forEach(function (d) { da[d.date] = d.sale; }); b.days.forEach(function (d) { db[d.date] = d.sale; });
  var dates = Object.keys(da).concat(Object.keys(db)).filter(function (x, i, arr) { return arr.indexOf(x) === i; }).sort();
  var D = [{ ht: 26, cells: [{ v: 'Daily Final Sale — ' + A.name + ' vs ' + B.name + ' — ' + mrMonthName_(ym), s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }] },
    [{ v: 'DATE', s: 2 }, { v: 'DAY', s: 2 }, { v: A.name.toUpperCase(), s: 2 }, { v: B.name.toUpperCase(), s: 2 }, { v: 'GAP', s: 2 }, { v: 'TOTAL', s: 2 }]];
  dates.forEach(function (dt, i) {
    var n = i + 3;
    D.push([{ v: dt }, { v: MR_DOW[mrDow_(dt)] }, da[dt] == null ? { v: '', s: 0 } : M(da[dt]), db[dt] == null ? { v: '', s: 0 } : M(db[dt]), { f: 'C' + n + '-D' + n, s: 3 }, { f: 'C' + n + '+D' + n, s: 4 }]);
  });
  var last = dates.length + 2;
  D.push([{ v: 'TOTAL', s: 9 }, { v: dates.length + ' days', s: 9 }, { f: 'SUM(C3:C' + last + ')', s: 8 }, { f: 'SUM(D3:D' + last + ')', s: 8 }, { f: 'SUM(E3:E' + last + ')', s: 8 }, { f: 'SUM(F3:F' + last + ')', s: 8 }]);
  var dailyXml = mrXSheet_(D, [12, 7, 16, 16, 14, 16], dates.length ? mrXDataBar_('C3:C' + last, '6A35FF') + mrXDataBar_('D3:D' + last, 'FF8744') : '');
  var W = [{ ht: 26, cells: [{ v: 'Average sale by day of the week — ' + mrMonthName_(ym), s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }, { v: '', s: 1 }] },
    [{ v: 'DAY', s: 2 }, { v: A.name.toUpperCase() + ' AVG', s: 2 }, { v: B.name.toUpperCase() + ' AVG', s: 2 }, { v: 'GAP', s: 2 }]];
  [1, 2, 3, 4, 5, 6, 0].forEach(function (i, r) {
    var n = r + 3;
    W.push([{ v: MR_DOW[i], s: 10 }, M(a.weekdayN[i] ? a.weekday[i] / a.weekdayN[i] : 0), M(b.weekdayN[i] ? b.weekday[i] / b.weekdayN[i] : 0), { f: 'B' + n + '-C' + n, s: 3 }]);
  });
  var wkXml = mrXSheet_(W, [12, 18, 20, 14], mrXDataBar_('B3:B9', '6A35FF') + mrXDataBar_('C3:C9', 'FF8744'));
  return mrXPack_([{ name: 'Comparison', xml: sumXml }, { name: 'Daily', xml: dailyXml }, { name: 'Weekday', xml: wkXml }]);
}
