(() => {
  'use strict';
  const root = document.getElementById('staff');
  const params = new URLSearchParams(location.search);
  const type = params.get('type'), hash = params.get('token_hash');
  const link = ['invite','recovery'].includes(type) && /^[A-Za-z0-9_-]{20,128}$/.test(hash ?? '') ? {type,token_hash:hash} : null;
  if (params.has('token_hash') || params.has('type')) history.replaceState(null,'',location.pathname);
  const { authOrigin, publicKey } = root.dataset;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(authOrigin) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey)) return;
  const form = root.querySelector('form'), button = form.querySelector('button');
  const status = document.getElementById('staff-status'), out = document.getElementById('staff-sign-out');
  const recover = document.getElementById('staff-recover'), setup = document.getElementById('staff-setup');
  let token = null, expiry;
  async function request(path, body, bearer, method = 'POST') {
    const r = await fetch(authOrigin + path,{method,credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),headers:{apikey:publicKey,'Content-Type':'application/json',...(bearer ? {Authorization:'Bearer '+bearer} : {})},body:JSON.stringify(body)});
    if (!r.ok) throw Error('Unavailable');
    if (r.status === 204) return null;
    return r.json();
  }
  function reset() {
    clearTimeout(expiry);
    const previous = token;
    token = null;
    form.hidden = false;
    out.hidden = true;
    form.reset();
    return previous;
  }
  form.hidden = Boolean(link);
  recover.hidden = Boolean(link);
  setup.hidden = !link;
  recover.addEventListener('submit', async event => {
    event.preventDefault();
    const b = recover.querySelector('button');
    if (b.disabled) return;
    b.disabled = true;
    try {
      await request('/auth/v1/recover?redirect_to=' + encodeURIComponent('https://dearpastorswife.org/staff-sign-in.html'),Object.fromEntries(new FormData(recover)));
    } catch { /* Don't disclose whether an address is registered. */ }
    finally { b.disabled = false; recover.reset(); status.textContent = 'If the account can receive reset email, a link will arrive shortly.'; }
  });
  setup.addEventListener('submit', async event => {
    event.preventDefault();
    const b = setup.querySelector('button');
    if (!link || b.disabled || !setup.reportValidity()) return;
    b.disabled = true;
    let temporary;
    try {
      const password = new FormData(setup).get('password');
      setup.reset();
      temporary = (await request('/auth/v1/verify',link)).access_token;
      await request('/functions/v1/dpw-staff',{},temporary);
      await request('/auth/v1/user',{password},temporary,'PUT');
      status.textContent = 'Password set. Sign in with your staff account.';
    } catch { status.textContent = 'This link could not set a staff password. Request a new link or contact DPW.'; }
    finally {
      if (temporary) void request('/auth/v1/logout?scope=local',{},temporary).catch(() => {});
      setup.hidden = true; recover.hidden = false; form.hidden = false; b.disabled = false;
    }
  });
  status.textContent = link ? 'Choose a password for your staff account.' : 'Sign in with your authorized staff account.';
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      form.reset();
      const auth = await request('/auth/v1/token?grant_type=password',data);
      token = auth.access_token;
      const result = await request('/functions/v1/dpw-staff',{},token);
      if (!Number.isSafeInteger(result.verifiedPartnerCount) || result.verifiedPartnerCount < 0) throw Error('Unavailable');
      form.hidden = true;
      out.hidden = false;
      status.textContent = 'Verified partner records: ' + result.verifiedPartnerCount;
      expiry = setTimeout(() => { reset(); status.textContent = 'Session expired. Please sign in again.'; }, 540000);
    } catch {
      const previous = reset();
      if (previous) void request('/auth/v1/logout?scope=local',{},previous).catch(() => {});
      status.textContent = 'Staff sign-in unavailable. Confirm that your account is approved.';
    } finally { button.disabled = false; }
  });
  out.addEventListener('click',() => {
    const previous = reset();
    if (previous) void request('/auth/v1/logout?scope=local',{},previous).catch(() => {});
    status.textContent = 'Signed out.';
  });
  window.addEventListener('pagehide',() => { reset(); status.textContent = 'Sign in with your authorized staff account.'; });
})();
