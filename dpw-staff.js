(() => {
  'use strict';
  const root = document.getElementById('staff');
  const { authOrigin, publicKey } = root.dataset;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(authOrigin) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey)) return;
  const form = root.querySelector('form'), button = form.querySelector('button');
  const status = document.getElementById('staff-status'), out = document.getElementById('staff-sign-out');
  let token = null, expiry;
  async function request(path, body, bearer) {
    const r = await fetch(authOrigin + path,{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),headers:{apikey:publicKey,'Content-Type':'application/json',...(bearer ? {Authorization:'Bearer '+bearer} : {})},body:JSON.stringify(body)});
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
  form.hidden = false;
  status.textContent = 'Sign in with your authorized staff account.';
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
