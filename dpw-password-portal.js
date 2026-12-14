(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const root = byId('dpw-password-portal');
  if (!root) return;
  const {authOrigin, publicKey} = root.dataset;
  // Production talks only to a hosted Supabase project. A local Supabase stack is accepted
  // only when this page itself is served from the same machine (local testing).
  const localPage = location.protocol === 'http:' && /^(?:127\.0\.0\.1|localhost)$/.test(location.hostname);
  const hosted = /^https:\/\/[a-z0-9]+\.supabase\.co$/.test(authOrigin);
  const local = localPage && /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/.test(authOrigin);
  if (!(hosted || local) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publicKey)) return;
  const login = byId('dpw-partner-login');
  const loginButton = login.querySelector('button');
  const forgot = byId('dpw-partner-forgot');
  const forgotToggle = byId('dpw-partner-forgot-toggle');
  const setPassword = byId('dpw-partner-set-password');
  const change = byId('dpw-partner-change');
  const confirm = byId('dpw-partner-confirm');
  const signout = byId('dpw-partner-signout');
  const status = byId('dpw-partner-status');
  const summary = byId('dpw-partner-summary');
  let token = null, terms = null, pending = false, link = null;
  const money = (n) => {
    if (!Number.isSafeInteger(n) || n < 100) throw Error('Bad amount');
    return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
  };
  const date = (n) => {
    if (!Number.isSafeInteger(n) || n <= 0) throw Error('Bad date');
    return new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeZone:'America/Chicago'}).format(n*1000);
  };
  async function request(path, body, bearer, method = 'POST') {
    const r = await fetch(authOrigin + path, {
      method, redirect:'error', credentials:'omit', cache:'no-store', signal:AbortSignal.timeout(15000),
      headers:{apikey:publicKey,'Content-Type':'application/json',...(bearer ? {Authorization:'Bearer ' + bearer} : {})},
      body:JSON.stringify(body)
    });
    if (!r.ok) {
      const error = Error('Unavailable');
      if (r.status === 422) error.presets = (await r.json().catch(() => ({}))).presets;
      throw error;
    }
    if (r.status === 204) return {};
    return r.json();
  }
  const call = (action, payload = {}) => request('/functions/v1/dpw-password-portal',{ action,...payload },token);
  function show(view) {
    login.hidden = view !== 'login';
    forgot.hidden = view !== 'forgot';
    setPassword.hidden = view !== 'set';
    forgotToggle.hidden = view !== 'login';
  }
  function reset() {
    token = terms = null;
    summary.textContent = '';
    show('login');
    change.hidden = confirm.hidden = signout.hidden = summary.hidden = true;
    login.reset();
    change.reset();
  }
  function render(state) {
    summary.textContent = 'Current monthly gift: ' + money(state.current) + '. Next renewal: ' + date(state.renewal) + ' (Central time).' +
      (state.pending ? ' From that renewal your monthly gift will be ' + money(state.pending) + '.' : '') +
      (state.review ? ' A recent change request is with the DPW team for review. Please contact DPW before requesting another change.' : '');
    summary.hidden = signout.hidden = false;
    show('none');
    change.hidden = Boolean(state.pending || state.review);
    signout.focus();
  }
  async function action(work, message) {
    if (pending) return;
    pending = true;
    for (const b of root.querySelectorAll('button')) b.disabled = true;
    status.textContent = 'Please wait…';
    try { await work(); }
    catch { status.textContent = message; }
    finally { pending = false; for (const b of root.querySelectorAll('button')) b.disabled = false; }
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
  forgotToggle.addEventListener('click', () => {
    if (pending) return;
    show('forgot');
    forgot.elements.email.value = login.elements.email.value.trim();
    status.textContent = '';
    forgot.elements.email.focus();
  });
  forgot.addEventListener('submit', (event) => {
    event.preventDefault();
    const email = forgot.elements.email.value.trim();
    // The same answer whether or not the address has an account.
    const sent = 'If that email belongs to a partner account, a reset link is on its way. It works once and expires within an hour.';
    action(async () => {
      await request('/auth/v1/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname),{email});
      show('login');
      status.textContent = sent;
    }, sent);
  });
  // Links from invite and reset emails carry a one-time token hash. Take it out of the address
  // bar straight away, and only use it once the partner chooses a password (so a mail scanner
  // that opens the link cannot spend it).
  const params = new URLSearchParams(location.search);
  const linkType = params.get('type'), linkHash = params.get('token_hash');
  if (linkHash && (linkType === 'recovery' || linkType === 'invite')) {
    history.replaceState(null, '', location.pathname + '#manage-partnership');
    if (/^[A-Za-z0-9_-]{20,128}$/.test(linkHash)) link = {type:linkType, token_hash:linkHash};
  }
  // Supabase's default email links arrive as #access_token=…&type=recovery|invite (or #error=…).
  const fragment = new URLSearchParams(location.hash.slice(1));
  let linkError = false;
  if (fragment.has('access_token') || fragment.has('error')) {
    history.replaceState(null, '', location.pathname + '#manage-partnership');
    const t = fragment.get('type'), access = fragment.get('access_token');
    if ((t === 'recovery' || t === 'invite') && /^[A-Za-z0-9._-]{20,4096}$/.test(access ?? '')) link = {type:t, access_token:access};
    else linkError = true;
  }
  setPassword.addEventListener('submit', (event) => {
    event.preventDefault();
    const first = setPassword.elements.password.value, second = setPassword.elements.again.value;
    if (first.length < 12 || first.length > 72) { status.textContent = 'Use at least 12 characters.'; return; }
    if (first !== second) { status.textContent = 'The two passwords don’t match.'; return; }
    if (!link) return;
    const used = link;
    link = null;
    action(async () => {
      setPassword.reset();
      try {
        const session = used.access_token ? {access_token:used.access_token} : await request('/auth/v1/verify', used);
        if (typeof session.access_token !== 'string' || !session.access_token) throw Error('Unavailable');
        try {
          await request('/auth/v1/user',{password:first},session.access_token,'PUT');
        } finally {
          // End every session for this account, including the one the link created.
          await request('/auth/v1/logout?scope=global',{},session.access_token).catch(() => {});
        }
      } finally {
        show('login');
      }
      status.textContent = 'Your password is set. Sign in with it now.';
      login.elements.email.focus();
    },'We couldn’t set your password. The link may have expired or already been used, or the password wasn’t accepted. Use “Forgot your password?” for a new link.');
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
      let result;
      try { result = await call('quote',{amount}); }
      catch (error) {
        if (!Array.isArray(error.presets) || !error.presets.every(Number.isSafeInteger)) throw error;
        status.textContent = 'Please choose one of these monthly amounts: ' + error.presets.map(money).join(', ') + '. For another amount, contact DPW privately.';
        return;
      }
      if (typeof result.reference !== 'string' || change.elements.amount.value.trim() !== amount) throw Error('Unavailable');
      status.textContent = 'Change ' + money(result.current) + ' to ' + money(result.requested) +
        ' per month from your renewal on ' + date(result.renewal) + ' (Central time). No charge today.';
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
  loginButton.disabled = false;
  root.hidden = false;
  byId('dpw-portal-unavailable').hidden = true;
  if (linkError) {
    show('login');
    status.textContent = 'That link has expired or was already used. Use “Forgot your password?” for a new one.';
  } else if (link) {
    show('set');
    status.textContent = link.type === 'invite' ? 'Welcome. Choose a password for your partner account.' : 'Choose a new password.';
    setPassword.elements.password.focus();
  } else {
    show('login');
  }
})();
