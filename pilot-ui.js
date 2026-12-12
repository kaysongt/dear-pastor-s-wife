// No host or credentials in this build. Only enable a verified same-origin gateway.
(() => {
  const byId = (id) => document.getElementById(id);
  async function request(path, body, token) {
    const response = await fetch('/api/dpw/' + path, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error('Unavailable');
    return response.json();
  }
  for (const name of ['booking', 'newsletter']) {
    const form = byId(name + 'Form');
    if (!form) continue;
    const status = byId(name + 'Status'),
      button = form.querySelector('button');
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (form.hidden || button.disabled || !form.reportValidity()) return;
      const data = Object.fromEntries(new FormData(form));
      button.disabled = true;
      status.textContent = 'Sending…';
      try {
        const receipt = await request(name, data);
        if (!receipt.accepted || !receipt.reference || receipt.kind !== name || receipt.track !== data.track)
          throw Error();
        form.reset();
        status.textContent =
          name === 'booking'
            ? 'Your request has reached the bookings team.'
            : 'You’re subscribed to ' + (data.track === 'partner' ? 'Vision and events.' : 'Heart-to-heart.');
      } catch {
        status.textContent = 'We couldn’t confirm your request. Please try again or email DPW.';
      } finally {
        button.disabled = false;
      }
    };
    if (form.dataset.verified === 'true') {
      form.hidden = false;
      if (name === 'newsletter') byId('newsletterFallback').hidden = true;
    }
  }
  const panel = byId('partnerPortal');
  if (panel?.dataset.verified !== 'true') return;
  const login = byId('partnerLogin'),
    verify = byId('partnerVerify'),
    amount = byId('partnerAmount'),
    preference = byId('partnerPreference'),
    message = byId('partnerMessage'),
    confirm = byId('partnerConfirm'),
    reset = byId('partnerReset');
  let token,
    email,
    reference,
    busy = false,
    epoch = 0;
  const money = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  function clear() {
    epoch++;
    busy = false;
    token = email = reference = null;
    for (const f of [login, verify, amount, preference]) {
      f.reset();
      f.hidden = f !== login;
    }
    message.textContent = '';
    confirm.hidden = reset.hidden = true;
    confirm.disabled = false;
  }
  panel.hidden = false;
  reset.onclick = clear;
  document.querySelectorAll('#donateBox [data-freq]').forEach((b) => b.addEventListener('click', clear));
  function action(control, path, data, done) {
    control[control === confirm ? 'onclick' : 'onsubmit'] = async (event) => {
      event.preventDefault();
      if (control.hidden || busy) return;
      const start = epoch;
      busy = true;
      reset.hidden = false;
      message.textContent = 'Please wait…';
      try {
        const result = await request(path, data(), token);
        if (start === epoch) done(result);
      } catch {
        if (start === epoch) {
          message.textContent =
            'We couldn’t confirm this request. Please contact DPW privately before making another change.';
          confirm.hidden = true;
        }
      } finally {
        if (start === epoch) busy = false;
      }
    };
  }
  action(
    login,
    'code',
    () => ({ email: (email = login.elements.email.value) }),
    () => {
      login.hidden = true;
      verify.hidden = false;
      verify.elements.code.focus();
      message.textContent = 'If we recognise this email, a short-lived code will arrive shortly.';
    },
  );
  action(
    verify,
    'verify',
    () => ({ email, code: verify.elements.code.value }),
    (r) => {
      token = r.token;
      verify.reset();
      verify.hidden = true;
      amount.hidden = preference.hidden = false;
      preference.elements.frequency.value = r.frequency;
      message.textContent = 'Your monthly gift is ' + money(r.current) + '.';
      amount.elements.amount.focus();
    },
  );
  action(
    preference,
    'preference',
    () => ({ frequency: preference.elements.frequency.value }),
    () => (message.textContent = 'Receipt preference saved.'),
  );
  action(
    amount,
    'quote',
    () => ({ amount: amount.elements.amount.value }),
    (r) => {
      reference = r.reference;
      amount.hidden = preference.hidden = true;
      message.textContent =
        'Current gift ' +
        money(r.current) +
        '. New gift ' +
        money(r.requested) +
        ' monthly from ' +
        new Date(r.renewal * 1000).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' }) +
        ' (UTC). No charge today.';
      confirm.hidden = false;
      confirm.focus();
    },
  );
  action(
    confirm,
    'confirm',
    () => ({ reference }),
    (r) => {
      if (!r.scheduled) throw Error();
      clear();
      message.textContent = 'Your change is scheduled for your next renewal.';
    },
  );
  window.addEventListener('pagehide', clear);
})();
