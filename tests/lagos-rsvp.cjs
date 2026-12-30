// Offline only. Intercept every request, including Google and Cloudflare.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const rows = [];
const config = { MASTER_SHEET_ID: 'fixture', TURNSTILE_SECRET: 'fixture' };
let proof = { success: true, action: 'lagos_rsvp', hostname: 'dearpastorswife.org' };
let locked = false, partial = false;
const context = vm.createContext({
  PropertiesService: { getScriptProperties: () => ({ getProperties: () => config }) },
  ContentService: { MimeType: {}, createTextOutput: s => ({ setMimeType: () => JSON.parse(s) }) },
  LockService: { getScriptLock: () => ({
    tryLock() { assert(!locked); return locked = true; },
    releaseLock() { locked = false; }
  }) },
  UrlFetchApp: { fetch: (url, opts) => ({
    getResponseCode: () => opts.payload.response === 'good' ? 200 : 400,
    getContentText: () => JSON.stringify(proof)
  }) },
  Sheets: { Spreadsheets: { Values: {
    get(id, range) {
      assert(locked);
      assert.equal(id, 'fixture');
      assert.equal(range, "'Event RSVPs'!A1:I");
      return { values: rows };
    },
    append({ values }, id, range, options) {
      assert(locked);
      assert.equal(id, 'fixture');
      assert.equal(range, "'Event RSVPs'!A:I");
      assert.equal(options.valueInputOption, 'RAW');
      assert.equal(options.includeValuesInResponse, true);
      rows.push(...values);
      return { updates: { updatedRows: 1, updatedCells: 9, updatedData: { values: partial ? [[]] : values } } };
    }
  } } }
});
vm.runInContext(read('integrations/lagos/Code.gs'), context);
const tabs = new Map();
context.SpreadsheetApp = { openById(id) {
  assert.equal(id, 'fixture');
  return {
    getSheetByName: name => tabs.get(name),
    insertSheet(name) {
      assert(!tabs.has(name));
      const tab = {
        getRange() { return this; }, setValues(values) { this.values = values; return this; },
        setBackground() { return this; }, setFontColor() { return this; }, setFontWeight() {},
        setFrozenRows() {}, setColumnWidths() {}, setColumnWidth() {}, getMaxRows() { return 1000; },
        createFilter() {}
      };
      tabs.set(name, tab);
      return tab;
    }
  };
} };
context.prepareEmptyTab_();
context.preparePartnersTab_();
assert.equal(tabs.size, 2);
assert.equal(tabs.get('Event RSVPs').values[0][0], 'Event ID');
assert.equal(tabs.get('Partners').values[0].at(-1), 'Marketing permission');
assert.throws(() => context.preparePartnersTab_(), /existing tab/);
const submit = data => context.doPost({ postData: { contents: JSON.stringify(data) } });
const data = { firstName: '=1+1', lastName: 'Test', email: 'fixture@example.invalid', phone: '+234 800 000 0000',
  request: crypto.randomUUID(), token: 'good' };
rows.push(vm.runInContext('HEADERS.slice()', context));
assert.deepEqual(submit(data), { saved: false });
config.LAGOS_ENABLED = 'yes';
assert.throws(() => context.prepareEmptyTab_(), /configuration/);
for (const bad of [{ email: 'invalid' }, { phone: 'a1234567' }, { firstName: ' ' }, { lastName: null },
  { token: 'wrong' }, { marketing: true }, { request: 'invalid' }, { country: 'Nigeria' }]) {
  assert.deepEqual(submit({ ...data, ...bad }), { saved: false });
}
proof.hostname = 'other.invalid';
assert.equal(submit(data).saved, false);
proof.hostname = 'dearpastorswife.org';
rows[0][0] = 'Wrong';
assert.equal(submit(data).saved, false);
rows[0][0] = 'Event ID';
assert.equal(rows.length, 1);
partial = true;
assert.equal(submit(data).saved, false);
partial = false;
assert.equal(submit({ ...data, request: crypto.randomUUID() }).saved, true);
assert.equal(submit({ ...data, phone: '0000000000' }).saved, false);
assert.equal(rows.length, 2);
assert.equal(rows[1][3], '=1+1');
assert.equal(rows[1][6], data.phone);
assert.equal(rows[1][8], 'Retreat only');
assert(!locked);
console.log('Offline writer passed: disabled, invalid, origin, schema, partial acknowledgement, retry, conflict, RAW and scope.');

async function test() {
  const browser = await chromium.launch({ channel: process.env.RSVP_BROWSER || 'msedge', timeout: 12000, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    let enabled = false, posts = 0, mode;
    const origin = 'https://dearpastorswife.org';
    const endpoint = 'https://script.google.com/macros/s/fixture/exec';
    await page.route('**/*', route => {
      const req = route.request();
      const url = req.url();
      if (url === origin + '/lagos/') return route.fulfill({ contentType: 'text/html', body: read('lagos/index.html') });
      if (url === origin + '/lagos/rsvp.js') {
        const source = read('lagos/rsvp.js');
        return route.fulfill({ contentType: 'text/javascript', body: enabled ?
          source.replace("endpoint = ''", "endpoint = '" + endpoint + "'").replace("sitekey = ''", "sitekey = 'fixture'") : source });
      }
      if (url === origin + '/lagos/invitation.css') return route.fulfill({ contentType: 'text/css', body: read('lagos/invitation.css') });
      if (url === origin + '/assets/brand/logomark-tyrian.svg' || url === origin + '/assets/favicon.svg') {
        return route.fulfill({ contentType: 'image/svg+xml', body: read(new URL(url).pathname.slice(1)) });
      }
      if (enabled && url.startsWith('https://challenges.cloudflare.com/turnstile/')) {
        return route.fulfill({ contentType: 'text/javascript', body:
          "window.turnstile={render(_,opts){this.cb=opts.callback;this.cb('good');return 1},reset(){this.cb('good')}}" });
      }
      if (enabled && url === endpoint && req.method() === 'POST') {
        posts++;
        const result = mode === 'stale' ? { saved: true, event: 'lagos-2027', request: 'earlier' } : submit(req.postDataJSON());
        return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: result });
      }
      errors.push(url);
      return route.abort();
    });
    const go = () => page.goto(origin + '/lagos/');
    await go();
    assert(await page.locator('form').isHidden());
    assert(await page.locator('#closed').isVisible());
    assert.equal(posts, 0);
    enabled = true;
    for (const width of [320, 390, 768, 1366]) {
      await page.setViewportSize({ width, height: width === 1366 ? 840 : 844 });
      await go();
      await page.locator('button:enabled').waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(await page.locator('input').count(), 4);
      if (process.env.RSVP_PREVIEW) {
        await page.screenshot({ path: path.join(process.env.RSVP_PREVIEW, 'lagos-' + width + '.png'), fullPage: true });
      }
      for (const [key, value] of Object.entries({ firstName: 'Ada', lastName: 'Example', email: 'ADA@example.invalid', phone: '123' })) {
        await page.keyboard.press('Tab');
        assert.equal(await page.locator(':focus').getAttribute('name'), key);
        await page.keyboard.insertText(value);
      }
      const before = posts;
      await page.keyboard.press('Enter');
      assert.equal(posts, before);
      await page.locator('[name=phone]').fill(width < 390 ? '08000000000' : '+234 800 000 0000');
      await page.keyboard.press('Tab');
      assert(await page.locator('button:focus').count());
      mode = 'stale';
      await page.keyboard.press('Enter');
      await page.locator('#status').filter({ hasText: 'couldn’t confirm' }).waitFor();
      assert(await page.locator('form').isVisible());
      mode = 'save';
      await page.evaluate(() => { const f = document.querySelector('form'); f.requestSubmit(); f.requestSubmit(); });
      await page.locator('#status').filter({ hasText: 'received your RSVP' }).waitFor();
      assert.equal(posts, before + 2);
      assert(await page.locator('form').isHidden());
      assert(await page.locator('#status:focus').count());
      console.log('Browser passed at ' + width + 'px: layout, keyboard, validation, stale response, double submit and success.');
    }
    assert.equal(rows.length, 3);
    assert.equal(tabs.get('Partners').values.length, 1);
    assert.deepEqual(Array.from(rows[2].slice(0, 7)), ['lagos-2027', 'Lagos', 'Nigeria', 'Ada', 'Example', 'ada@example.invalid', '08000000000']);
    assert.deepEqual(errors, []);
    console.log('One synthetic RSVP across four widths. No live traffic.');
  } finally { await browser.close(); }
}
test().catch(err => { console.error(err); process.exitCode = 1; });
