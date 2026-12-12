const { chromium } = require('playwright'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const base = 'http://localhost:4444/';
const links = {
  25: 'dRmbJ15LO2Nb3463al6Vq08',
  50: 'aFaaEX8Y0bjHbAC9yJ6Vq09',
  100: '14AfZh2zC0F3awyeT36Vq0a',
  250: '7sY28ra24gE18oq9yJ6Vq0b',
  500: 'dRmbJ1a24cnL0VY5it6Vq0c',
};
for (const width of [390, 1440])
  test('offline Chromium, keyboard and gates at ' + width, async () => {
    const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
    try {
      const page = await browser.newPage({
        viewport: { width, height: width === 390 ? 844 : 950 },
        reducedMotion: 'reduce',
      });
      page.setDefaultTimeout(3500);
      let stage = false,
        ack = false;
      const calls = [],
        errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.route('**/*', async (route) => {
        const url = route.request().url();
        if (!url.startsWith(base)) return route.abort();
        const file = new URL(url).pathname.slice(1);
        if (file === 'api/dpw/staff')
          return route.fulfill({
            contentType: 'text/html',
            body: require('../supabase/functions/dpw-pilot/staff.mjs').view,
          });
        if (file.startsWith('api/dpw/')) {
          const data = route.request().postDataJSON(),
            kind = file.split('/').at(-1);
          calls.push({ kind, data });
          const results = {
            code: {},
            verify: { token: 'synthetic', frequency: 'monthly', current: 10000 },
            quote: { reference: 'quote', requested: 25000, current: 10000, renewal: 1799712839 },
            confirm: { scheduled: true },
            admin: {
              people: [],
              history: [],
              summary: {
                paid: 7523,
                refund: 0,
                pending: 0,
                failed: 0,
                commitment: 10000,
                unknownCommitments: 0,
              },
            },
          };
          return route.fulfill({
            json:
              results[kind] ?? (ack ? { accepted: true, kind, track: data.track, reference: 'test' } : {}),
          });
        }
        const f = path.resolve(root, file);
        if (!f.startsWith(root + path.sep) || !fs.existsSync(f)) return route.abort();
        if (file.endsWith('.html') && stage)
          return route.fulfill({
            contentType: 'text/html',
            body: fs
              .readFileSync(f, 'utf8')
              .replace(/id="(bookingForm|newsletterForm|partnerPortal)"/g, 'id="$1" data-verified="true"'),
          });
        return route.fulfill({ path: f });
      });
      const el = (s) => page.locator(s);
      async function visit(file) {
        await page.goto(base + file);
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          file + ' overflow',
        );
      }
      const key = async (selector) => {
        await el(selector).focus();
        await page.keyboard.press('Enter');
      };
      await visit('partnership.html');
      assert.ok(await el('#customMonthly').isHidden());
      for (const [amount, code] of Object.entries(links)) {
        await key('[data-amount="' + amount + '"]');
        assert.equal(await el('#donateGo').getAttribute('href'), 'https://buy.stripe.com/' + code);
      }
      await el('[data-freq=monthly]').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      assert.ok(await el('#manageGift a').isVisible());
      assert.ok(await el('#donateGo').isHidden());
      assert.ok(await el('#partnerPortal').isHidden());
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      assert.ok(await el('#donateOnceEmbed a').isVisible());
      assert.equal(
        await el('#donateOnceEmbed a').getAttribute('href'),
        'https://buy.stripe.com/14A3cvdeg87v346aCN6Vq0e',
      );
      await visit('booking.html');
      assert.ok(await el('#bookingForm').isHidden());
      assert.ok(await el('a[href="mailto:bookings@dearpastorswife.org"]').first().isVisible());
      await visit('index.html#newsletter');
      assert.ok(await el('#newsletterForm').isHidden());
      await visit('resources.html');
      const book = el('.resource-card')
        .filter({ hasText: 'Coming soon' })
        .filter({ hasText: 'Delivered from Opinions' });
      assert.equal(await book.count(), 1);
      assert.equal(await book.locator('a').count(), 0);
      stage = true;
      await visit('booking.html');
      const fields = {
        email: 'synthetic@example.com',
        name: 'QA Test',
        organization: 'Test org',
        event: 'Test event',
        date: '2027-01-12',
        message: 'Line 1\nLine 2',
      };
      for (const [name, v] of Object.entries(fields)) await el('#bookingForm [name=' + name + ']').fill(v);
      await el('#bookingForm input[type=email]').fill('invalid');
      await key('#bookingForm button');
      assert.equal(calls.length, 0);
      await el('#bookingForm input[type=email]').fill(fields.email);
      await key('#bookingForm button');
      await page.getByText(/couldn’t confirm/).waitFor();
      assert.deepEqual(calls[0].data, fields);
      ack = true;
      await key('#bookingForm button');
      await page.getByText(/has reached/).waitFor();
      await visit('index.html#newsletter');
      for (const track of ['ministry', 'partner']) {
        await el('#newsletterForm input[value=' + track + ']').press('Space');
        await el('#newsletterForm input[name=firstName]').fill('Test');
        await el('#newsletterForm input[name=email]').fill(track + '@example.com');
        ack = false;
        await key('#newsletterForm button');
        await page.getByText(/couldn’t confirm/).waitFor();
        ack = true;
        await key('#newsletterForm button');
        await page.getByText(/You’re subscribed/).waitFor();
        assert.equal(calls.at(-1).data.track, track);
      }
      await visit('partnership.html');
      await key('[data-freq=manage]');
      for (const [id, v] of [
        ['partnerLogin', 'test@example.com'],
        ['partnerVerify', '123456'],
        ['partnerAmount', '250'],
      ]) {
        await el('#' + id + ' input').fill(v);
        await key('#' + id + ' button');
      }
      await el('#partnerConfirm').waitFor();
      assert.match(await el('#partnerMessage').innerText(), /100.00.*250.00.*2027.*No charge today/);
      await page.keyboard.press('Enter');
      await page.getByText(/change is scheduled/).waitFor();
      await visit('api/dpw/staff');
      await el('#records').waitFor();
      assert.match(await el('#totals').innerText(), /75.23/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  });
