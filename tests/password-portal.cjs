// Mocked browser test of the partner sign-in page (no network). Live behaviour is covered by
// tests/portal-integration.mjs against local Supabase + Mailpit + a Stripe sandbox test clock.
const { JSDOM } = require('jsdom');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const html = readFileSync('partner-sign-in.html','utf8');
const script = readFileSync('dpw-password-portal.js','utf8');
const settle=()=>new Promise((yes)=>setTimeout(yes,0));
const renewal=Math.floor(Date.now()/1000)+86400;

function page(url, config) {
  const dom = new JSDOM(html,{runScripts:'outside-only',url});
  const w = dom.window;
  const id=(name)=>w.document.getElementById(name);
  const calls=[];
  if (config) Object.assign(id('dpw-password-portal').dataset, config);
  w.__calls = calls;
  return {w,id,calls,submit:(name)=>id(name).dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true})),run:()=>w.eval(script)};
}
const hosted={authOrigin:'https://dpwsandbox.supabase.co',publicKey:'sb_publishable_fixture'};
const localhost={authOrigin:'http://127.0.0.1:54321',publicKey:'sb_publishable_fixture'};

async function gates() {
  let p = page('https://dearpastorswife.org/partner-sign-in.html');
  p.run();
  assert(p.id('dpw-password-portal').hidden, 'unconfigured page stays closed');
  assert.equal(p.id('dpw-partner-login').querySelector('button').disabled, true, 'unconfigured sign-in stays disabled');
  assert(!p.id('dpw-portal-unavailable').hidden);
  p = page('https://dearpastorswife.org/partner-sign-in.html', localhost);
  p.run();
  assert(p.id('dpw-password-portal').hidden, 'a public page never talks to a local backend');
  p = page('http://127.0.0.1:8787/partner-sign-in.html', localhost);
  p.run();
  assert(!p.id('dpw-password-portal').hidden, 'a local page may use a local backend');
  p = page('https://dearpastorswife.org/partner-sign-in.html', {...hosted, publicKey:'eyJ-service-role'});
  p.run();
  assert(p.id('dpw-password-portal').hidden, 'only a publishable key is accepted');
}

async function signInAndChange() {
  const p = page('https://review.example.org/partner-sign-in.html', hosted);
  const {w,id,calls,submit} = p;
  let requestOk=false;
  w.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push({url,body,headers:opts.headers});
    if (url.includes('grant_type=password')) return {ok:requestOk,json:async()=>({ access_token:'fixture' })};
    if (url.includes('/logout')) return {ok:true,status:204};
    if (url.endsWith('/auth/v1/recover')) return {ok:true,json:async()=>({})};
    assert.equal(opts.headers.Authorization,'Bearer fixture');
    assert(!('password' in body));
    if (body.action==='overview') return {ok:true,json:async()=>({current:10000,renewal})};
    if (body.action==='quote') {
      assert.equal(body.amount,'250');
      return {ok:true,json:async()=>({current:10000,requested:25000,renewal,reference:'synthetic-preview'})};
    }
    assert.deepEqual(body,{action:'confirm',reference:'synthetic-preview'});
    return {ok:true,json:async()=>({scheduled:true})};
  };
  p.run();
  const password=id('dpw-partner-password');
  assert(!id('dpw-partner-login').hidden && !id('dpw-partner-forgot-toggle').hidden);
  assert.equal(id('dpw-partner-login').querySelector('button').disabled, false, 'configured sign-in can be clicked');
  id('dpw-partner-email').value='partner@example.org';
  password.value='synthetic password';
  submit('dpw-partner-login'); await settle();
  assert.equal(password.value,''); assert(id('dpw-partner-change').hidden);
  assert.match(id('dpw-partner-status').textContent,/Couldn’t open/);
  requestOk=true;
  id('dpw-partner-email').value='partner@example.org'; password.value='synthetic password';
  submit('dpw-partner-login'); await settle();
  assert(!id('dpw-partner-change').hidden); assert.equal(password.value,'');
  assert(id('dpw-partner-forgot-toggle').hidden);
  assert.match(id('dpw-partner-summary').textContent,/\$100\.00/);
  id('dpw-partner-amount').value='250'; submit('dpw-partner-change'); await settle();
  assert.match(id('dpw-partner-status').textContent,/\$250\.00.*No charge today/);
  id('dpw-partner-confirm').click(); id('dpw-partner-confirm').click(); await settle();
  assert.equal(calls.filter(x=>x.body?.action==='confirm').length,1, 'double-click sends one confirmation');
  assert.match(id('dpw-partner-summary').textContent,/will be \$250\.00/);
  assert(id('dpw-partner-change').hidden);
  id('dpw-partner-signout').click(); await settle();
  assert(!id('dpw-partner-login').hidden); assert(id('dpw-partner-summary').hidden);
  // Forgot password: same answer whatever the address.
  id('dpw-partner-forgot-toggle').click();
  assert(!id('dpw-partner-forgot').hidden);
  id('dpw-partner-forgot-email').value='someone@example.org';
  submit('dpw-partner-forgot'); await settle();
  assert.deepEqual(calls.at(-1).body,{email:'someone@example.org'});
  assert.equal(calls.at(-1).url,'https://dpwsandbox.supabase.co/auth/v1/recover?redirect_to='+encodeURIComponent('https://review.example.org/partner-sign-in.html'));
  assert.match(id('dpw-partner-status').textContent,/If that email belongs to a partner account/);
  assert.equal(w.localStorage.length,0); assert.equal(w.sessionStorage.length,0);
}

async function reviewState() {
  const p = page('https://review.example.org/partner-sign-in.html', hosted);
  p.w.fetch=async(url,opts)=>{
    if (url.includes('grant_type=password')) return {ok:true,json:async()=>({access_token:'fixture'})};
    return {ok:true,json:async()=>({current:10000,renewal,review:true})};
  };
  p.run();
  p.id('dpw-partner-email').value='partner@example.org'; p.id('dpw-partner-password').value='x';
  p.submit('dpw-partner-login'); await settle();
  assert.match(p.id('dpw-partner-summary').textContent,/with the DPW team for review/);
  assert(p.id('dpw-partner-change').hidden, 'no new change while one is under review');
}

async function lostConfirmation() {
  const p = page('https://review.example.org/partner-sign-in.html', hosted);
  p.w.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if (url.includes('grant_type=password')) return {ok:true,json:async()=>({access_token:'fixture'})};
    if (body.action==='overview') return {ok:true,json:async()=>({current:10000,renewal})};
    if (body.action==='quote') return {ok:true,json:async()=>({current:10000,requested:25000,renewal,reference:'r'})};
    throw new TypeError('network lost');
  };
  p.run();
  p.id('dpw-partner-email').value='partner@example.org'; p.id('dpw-partner-password').value='x';
  p.submit('dpw-partner-login'); await settle();
  p.id('dpw-partner-amount').value='250'; p.submit('dpw-partner-change'); await settle();
  p.id('dpw-partner-confirm').click(); await settle();
  assert.match(p.id('dpw-partner-status').textContent,/couldn’t confirm whether/);
  assert(p.id('dpw-partner-change').hidden && p.id('dpw-partner-confirm').hidden, 'no retry button after an uncertain result');
}

async function passwordLink() {
  const hash='pkce_0123456789abcdef0123456789abcdef';
  const p = page('https://review.example.org/partner-sign-in.html?token_hash='+hash+'&type=recovery', hosted);
  const order=[];
  p.w.fetch=async(url,opts)=>{
    order.push([opts.method,url.replace(hosted.authOrigin,''),JSON.parse(opts.body),opts.headers.Authorization]);
    if (url.endsWith('/auth/v1/verify')) return {ok:true,json:async()=>({access_token:'link-session'})};
    if (url.includes('/logout')) return {ok:true,status:204};
    return {ok:true,json:async()=>({})};
  };
  p.run();
  assert.equal(p.w.location.search,'', 'token removed from the address bar');
  assert.equal(order.length,0, 'opening the link alone spends nothing');
  assert(!p.id('dpw-partner-set-password').hidden && p.id('dpw-partner-login').hidden);
  p.id('dpw-partner-new-password').value='short'; p.id('dpw-partner-new-password-again').value='short';
  p.submit('dpw-partner-set-password'); await settle();
  assert.match(p.id('dpw-partner-status').textContent,/12 characters/); assert.equal(order.length,0);
  p.id('dpw-partner-new-password').value='a long synthetic passphrase'; p.id('dpw-partner-new-password-again').value='a long synthetic passphrase';
  p.submit('dpw-partner-set-password'); await settle(); await settle();
  assert.deepEqual(order.map(o=>o[0]+' '+o[1]),['POST /auth/v1/verify','PUT /auth/v1/user','POST /auth/v1/logout?scope=global']);
  assert.deepEqual(order[0][2],{type:'recovery',token_hash:hash});
  assert.equal(order[1][3],'Bearer link-session');
  assert.equal(p.id('dpw-partner-new-password').value,'');
  assert(!p.id('dpw-partner-login').hidden);
  assert.match(p.id('dpw-partner-status').textContent,/password is set/);
  p.submit('dpw-partner-set-password'); await settle();
  assert.equal(order.length,3, 'a link is used at most once');
}

async function presetsOnly() {
  const p = page('https://review.example.org/partner-sign-in.html', hosted);
  p.w.fetch=async(url,opts)=>{
    const body=JSON.parse(opts.body);
    if (url.includes('grant_type=password')) return {ok:true,json:async()=>({access_token:'fixture'})};
    if (body.action==='overview') return {ok:true,json:async()=>({current:10000,renewal})};
    return {ok:false,status:422,json:async()=>({presets:[2500,5000,25000]})};
  };
  p.run();
  p.id('dpw-partner-email').value='partner@example.org'; p.id('dpw-partner-password').value='x';
  p.submit('dpw-partner-login'); await settle();
  p.id('dpw-partner-amount').value='300'; p.submit('dpw-partner-change'); await settle(); await settle();
  assert.match(p.id('dpw-partner-status').textContent,/choose one of these monthly amounts: \$25\.00, \$50\.00, \$250\.00/);
  assert(p.id('dpw-partner-confirm').hidden);
}

async function defaultLinks() {
  const p = page('https://review.example.org/partner-sign-in.html#access_token=eyJfixture.session.token1234&expires_in=3600&type=recovery', hosted);
  const order=[];
  p.w.fetch=async(url,opts)=>{ order.push((opts.method)+' '+url.replace(hosted.authOrigin,'')+' '+opts.headers.Authorization); return url.includes('/logout')?{ok:true,status:204}:{ok:true,json:async()=>({})}; };
  p.run();
  assert.equal(p.w.location.hash,'#manage-partnership','token removed from the address bar');
  assert(!p.id('dpw-partner-set-password').hidden);
  p.id('dpw-partner-new-password').value='a long synthetic passphrase'; p.id('dpw-partner-new-password-again').value='a long synthetic passphrase';
  p.submit('dpw-partner-set-password'); await settle(); await settle();
  assert.deepEqual(order,['PUT /auth/v1/user Bearer eyJfixture.session.token1234','POST /auth/v1/logout?scope=global Bearer eyJfixture.session.token1234']);
  const expired = page('https://review.example.org/partner-sign-in.html#error=access_denied&error_code=otp_expired', hosted);
  expired.run();
  assert.match(expired.id('dpw-partner-status').textContent,/expired or was already used/);
  assert(!expired.id('dpw-partner-login').hidden);
}

(async()=>{
  await gates(); await presetsOnly(); await defaultLinks(); await signInAndChange(); await reviewState(); await lostConfirmation(); await passwordLink();
  console.log('PASS: closed by default, localhost only from a local page, sign-in, $100 → $250 preview, one confirmation on double-click, review state, lost confirmation, reset request, password link');
})().catch((err)=>{console.error(err);process.exitCode=1;});
