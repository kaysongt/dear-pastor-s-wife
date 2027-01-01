const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'europe-retreat-2027.html'), 'utf8');
const dom = new JSDOM(html, {url: 'https://dearpastorswife.org/europe-retreat-2027.html'});
const doc = dom.window.document;

// Visitors with JavaScript off or a stale device clock must still get enquiries only.
assert.doesNotMatch(html, /early[ -]?(bird|registration)|£|GBP|advance registration|DPWEARLY2027|prefilled_promo_code|stripe|checkout|retreat-2027\.js|register for 2027|registration is open/i);
assert.doesNotMatch(html, /pic-time|pricing review|UK team|Interim rate|Later registration/);
assert.equal(doc.querySelector('.hero-actions a').hash, '#registration');
const enquiry = doc.querySelector('#registration .retreat27-booking a');
assert.equal(enquiry.protocol, 'mailto:');
assert.equal(enquiry.pathname, 'admin@dearpastorswife.org');
assert.equal(new URL(enquiry.href).searchParams.get('subject'), 'Europe Retreat 2027 registration');
assert.equal(doc.querySelectorAll('form').length, 1);
assert.ok(doc.querySelector('#stayInformedForm input[name=consent][required]:not(:checked)'));
assert.ok(doc.querySelector('#retreat-gallery img'));
dom.window.close();
console.log('Europe 2027 passed: no expired price, checkout or timer. Email enquiry, gallery and separate consent retained.');
