const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'lagos/index.html'), 'utf8');
const doc = new JSDOM(html).window.document;
const formId = '1FAIpQLSd4jv6N2khLsIOj4IiP7gVOlla0589H0QrTdO3GvT0-G_mvBA';
const formUrl = 'https://docs.google.com/forms/d/e/' + formId + '/viewform';
assert.match(doc.querySelector('meta[name="robots"]').content, /noindex/);
assert.match(doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content, /frame-src https:\/\/docs\.google\.com/);
assert.equal(doc.querySelectorAll('iframe').length, 1);
const frame = doc.querySelector('iframe');
assert.equal(frame.src, formUrl + '?embedded=true');
assert.equal(frame.title, 'Beyond Leadership RSVP form');
assert.equal(frame.getAttribute('referrerpolicy'), 'no-referrer');
assert.equal(doc.querySelector('a[href="'+formUrl+'"]').target, '_blank');
assert.equal(doc.querySelectorAll('form,script,input').length, 0, 'Storage and success confirmation belong to Google Forms');
assert.match(doc.body.textContent, /No payment is due today/);
assert.match(doc.body.textContent, /Lakowe Lakes & Golf Estate/);
assert.equal(doc.querySelectorAll('time[datetime^="2027-03-"]').length, 2);
assert.doesNotMatch(html, /£300|₦|800[,.]000|buy\.stripe|checkout\.stripe|Online RSVPs aren.t open/);
for (const resource of [...doc.querySelectorAll('link[href]'),...doc.querySelectorAll('img[src]')]) {
 const file = resource.getAttribute('href') || resource.getAttribute('src');
 if(!/^https?:/.test(file)) assert.ok(fs.existsSync(path.resolve(root,'lagos',file.split(/[?#]/)[0])), 'Missing '+file);
}
for (const filename of fs.readdirSync(root).filter(p=>/\.html$/.test(p)||/^sitemap/.test(p))) {
 assert.doesNotMatch(fs.readFileSync(path.join(root,filename),'utf8'), /href=["'][^"']*\/lagos\/?["']|<loc>[^<]*\/lagos\//, filename+' must not advertise the unlisted invitation');
}
console.log('Lagos page contract passed: published form, fallback, privacy, dates and no checkout.');
