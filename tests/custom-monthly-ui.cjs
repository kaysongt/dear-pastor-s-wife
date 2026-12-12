const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const read = file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');
async function check(ready) {
  const dom=new JSDOM(read('partnership.html'),{
    url:'https://dearpastorswife.org/partnership.html',runScripts:'outside-only'
  });
  const {window:w}=dom, d=w.document;
  const sel=x=>d.querySelector(x);
  w.matchMedia=()=>({matches:true,addEventListener(){}});
  w.IntersectionObserver=class {observe(){} disconnect(){}};
  const calls=[];
  w.fetch=async (url, opts)=>{calls.push([String(url),JSON.parse(opts.body)]);return {ok:false}};
  if (ready) sel('#customMonthly').dataset.endpoint='https://dearpastorswife.org/functions/v1/dpw-monthly/checkout';
  w.eval(read('script.js'));
  w.eval(read('custom-monthly.js'));
  assert.equal(sel('#customMonthly').hidden,!ready);
  const original=sel('#donateGo').href;
  assert.match(original,/^https:\/\/buy\.stripe\.com\//);
  sel('[data-freq=once]').click();
  assert.equal(sel('#customMonthly').hidden,true);
  assert.equal(sel('#donateOnceEmbed a').href,'https://buy.stripe.com/14A3cvdeg87v346aCN6Vq0e');
  sel('[data-freq=monthly]').click();
  assert.equal(sel('#donateGo').href,original);
  if(ready){
    sel('#customMonthlyConfirm').checked=true;
    const submit=amount=>{
      sel('#customMonthlyAmount').value=amount;
      sel('#customMonthlyForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
    };
    submit('0.01');
    assert.match(sel('#customMonthlyStatus').textContent,/between/);
    submit('75.23');
    await new Promise(setImmediate);
    assert.match(sel('#customMonthlyStatus').textContent,/Could not open/);
    submit('75.23');
    await new Promise(setImmediate);
    assert.equal(calls.length,2);
    assert.equal(calls[0][1].amount,'75.23');
    assert.equal(calls[0][1].attempt,calls[1][1].attempt);
  }
  dom.window.close();
}
Promise.resolve().then(()=>check(false)).then(()=>check(true)).then(()=>console.log('PASS gated UI, original links and exact amount/retry with mocked checkout')).catch(err=>{console.error(err);process.exitCode=1});
