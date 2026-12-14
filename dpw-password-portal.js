(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const root = byId('dpw-password-portal');
  if (!root) return;
  const {authOrigin, publicKey} = root.dataset;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(authOrigin) ||
      !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey)) return;
  const login = byId('dpw-partner-login');
  const loginButton = login.querySelector('button');
  const change = byId('dpw-partner-change');
  const confirm = byId('dpw-partner-confirm');
  const signout = byId('dpw-partner-signout');
  const status = byId('dpw-partner-status');
  const summary = byId('dpw-partner-summary');
  let token = null, terms = null, pending = false;
  const money = (n) => {
    if (!Number.isSafeInteger(n) || n < 100) throw Error('Bad amount');
    return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
  };
  const date = (n) => {
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('Bad date');
    return new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeZone:'America/Chicago'}).format(n*1000);
  };
  async function request(path, body, bearer) {
    const r = await fetch(authOrigin + path, {
      method:'POST', redirect:'error', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(15000),
      headers:{apikey:publicKey,'Content-Type':'application/json',...(bearer ? {Authorization:'Bearer ' + bearer} : {})},
      body:JSON.stringify(body)
    });
    if (!r.ok) throw Error('Unavailable');
    if (r.status === 204) return {};
    return r.json();
  }
  const call = (action, payload = {}) => request('/functions/v1/dpw-password-portal',{ action,...payload },token);
  function reset() {
    token = terms = null;
    summary.textContent = '';
    login.hidden = false;
    change.hidden = confirm.hidden = signout.hidden = summary.hidden = true;
    login.reset();
    change.reset();
  }
  function render(state) {
    summary.textContent = 'Current monthly gift: ' + money(state.current) + '. Next renewal: ' + date(state.renewal) + ' (Central time).' +
      (state.pending ? ' Scheduled monthly amount: ' + money(state.pending) + '.' : '');
    summary.hidden = signout.hidden = false;
    login.hidden = true;
    change.hidden = Boolean(state.pending);
    signout.focus();
  }
  async function action(work, message) {
    if (pending) return;
    pending = true;
    loginButton.disabled = true;
    status.textContent = 'Please wait…';
    try { await work(); }
    catch { status.textContent = message; }
    finally { pending = false; loginButton.disabled = false; }
  }
  login.addEventListener('submit', (event) => {
    event.preventDefault();
    if (pending) return;
    action(async () => {
      const body = { email:login.elements.email.value.trim(), password:login.elements.password.value };
      login.elements.password.value = '';
      try {
        const auth = await request('/auth/v1/token?grant_type=password',body);
        if (typeof auth.access_token !== 'string' || !auth.access_token) throw Error('Unavailable');
        token = auth.access_token;
        render(await call('overview'));
        status.textContent = 'Signed in.';
      } catch (error) { reset(); throw error; }
      finally { body.password = ''; }
    },'Couldn’t open your partnership. Check your sign-in details or contact DPW privately.');
  });
  change.addEventListener('input', () => {terms = null; confirm.hidden = true;});
  change.addEventListener('submit', (event) => {
    event.preventDefault();
    if (pending || !token) return;
    terms = null;
    confirm.hidden = true;
    action(async () => {
      const amount = change.elements.amount.value.trim();
      if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(amount)) {
        status.textContent = 'Enter a monthly amount in US dollars.';
        return;
      }
      const result = await call('quote',{amount});
      if (typeof result.reference !== 'string' || change.elements.amount.value.trim() !== amount) throw Error('Unavailable');
      status.textContent = 'Change ' + money(result.current) + ' to ' + money(result.requested) +
        ' per month on ' + date(result.renewal) + ' (Central time). No charge today.';
      terms = result;
      confirm.hidden = false;
      confirm.focus();
    },'Couldn’t prepare the change. Sign in again or contact DPW privately.');
  });
  confirm.addEventListener('click', () => {
    if (pending || !terms || !token) return;
    const selected = terms;
    confirm.hidden = change.hidden = true;
    terms = null;
    action(async () => {
      const result = await call('confirm',{reference:selected.reference});
      if (result.scheduled !== true) throw Error('Unavailable');
      render({current:selected.current,renewal:selected.renewal,pending:selected.requested});
      status.textContent = 'Your change is scheduled. No payment was taken today.';
    },'We couldn’t confirm whether this change was scheduled. Contact DPW before trying again.');
  });
  signout.addEventListener('click', () => {
    if (pending) return;
    action(async () => {
      const access = token;
      reset();
      login.elements.email.focus();
      status.textContent = 'Signed out on this device.';
      if (access) await request('/auth/v1/logout?scope=local',{},access).catch(() => {});
    },'Signed out on this device.');
  });
  root.hidden = false;
  byId('dpw-portal-unavailable').hidden = true;
  loginButton.disabled = false;
})();
