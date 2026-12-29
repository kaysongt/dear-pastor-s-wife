// Standalone Apps Script. Keep this project private and use the advanced Sheets service.
const EVENT = 'lagos-2027';
const TAB = "'Event RSVPs'!";
const HEADERS = ['Event ID', 'Event city', 'Event country', 'First name', 'Last name',
  'Email', 'Phone', 'Received UTC', 'Contact purpose'];

// Manual setup only. Never initialize or replace a tab during a public request.
function prepareEmptyTab_() {
  const config = PropertiesService.getScriptProperties().getProperties();
  if (!config.MASTER_SHEET_ID || config.LAGOS_ENABLED === 'yes') throw Error('Check private configuration');
  const book = SpreadsheetApp.openById(config.MASTER_SHEET_ID);
  if (book.getSheetByName('Event RSVPs')) throw Error('Review the existing tab');
  const sheet = book.insertSheet('Event RSVPs');
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS])
    .setBackground('#601938').setFontColor('#ffffff').setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidths(1, HEADERS.length, 155);
  sheet.setColumnWidth(6, 260);
  sheet.setColumnWidth(8, 220);
  sheet.getRange('A:I').createFilter();
}

function clean(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\x00-\x1f\x7f]/.test(value)) throw Error();
  return value.trim();
}

function validate(data) {
  if (!data || Object.keys(data).sort().join() !== 'email,firstName,lastName,phone,request,token') throw Error();
  const first = clean(data.firstName, 80);
  const last = clean(data.lastName, 80);
  const email = clean(data.email, 254).toLowerCase();
  const phone = clean(data.phone, 40);
  if (!/^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) ||
      !/^\+?\d{7,15}$/.test(phone.replace(/[ ().-]/g, '')) ||
      !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(clean(data.request, 36))) throw Error();
  clean(data.token, 2048);
  return [EVENT, 'Lagos', 'Nigeria', first, last, email, phone];
}

function verify(token, secret) {
  const response = UrlFetchApp.fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',
    { method: 'post', payload: { secret, response: token }, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) return false;
  const proof = JSON.parse(response.getContentText());
  return proof.success === true && proof.action === 'lagos_rsvp' &&
    ['dearpastorswife.org', 'www.dearpastorswife.org'].includes(proof.hostname);
}

function save(id, values) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw Error();
  try {
    const sheet = Sheets.Spreadsheets.Values;
    const rows = sheet.get(id, TAB + 'A1:I', { valueRenderOption: 'UNFORMATTED_VALUE' }).values;
    if (!rows || JSON.stringify(rows[0]) !== JSON.stringify(HEADERS)) throw Error();
    const matches = rows.slice(1).filter(r => r[0] === EVENT && String(r[5]).trim().toLowerCase() === values[5]);
    if (matches.length > 1) throw Error();
    // A different name or number requires private review. Never overwrite an existing RSVP.
    if (matches.length === 1) {
      const row = matches[0];
      return values.every((v, i) => v === row[i]) && !!row[7] && row[8] === 'Retreat only';
    }
    const row = values.concat(new Date().toISOString(), 'Retreat only');
    // RAW preserves leading zeros, international prefixes and literal user input.
    const result = sheet.append({ values: [row] }, id, TAB + 'A:I',
      { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', includeValuesInResponse: true,
        responseValueRenderOption: 'UNFORMATTED_VALUE' });
    const updates = result.updates;
    return updates.updatedRows === 1 && updates.updatedCells === row.length &&
      JSON.stringify(updates.updatedData.values) === JSON.stringify([row]);
  } finally { lock.releaseLock(); }
}

function doPost(e) {
  const reply = value => ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
  try {
    const config = PropertiesService.getScriptProperties().getProperties();
    if (config.LAGOS_ENABLED !== 'yes' || !config.MASTER_SHEET_ID || !config.TURNSTILE_SECRET ||
        !e.postData || e.postData.contents.length > 4096) throw Error();
    const data = JSON.parse(e.postData.contents);
    const values = validate(data);
    if (!verify(data.token, config.TURNSTILE_SECRET) || !save(config.MASTER_SHEET_ID, values)) throw Error();
    return reply({ saved: true, event: EVENT, request: data.request });
  } catch {
    return reply({ saved: false });
  }
}
