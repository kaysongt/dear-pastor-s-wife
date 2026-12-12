(() => {
  'use strict';
  const panel = document.getElementById('customMonthly');
  if (!panel?.dataset.endpoint) return; // release gate; no production endpoint assumed
  const endpoint = new URL(panel.dataset.endpoint, location.href);
  if (endpoint.origin !== location.origin || endpoint.protocol !== 'https:' || !endpoint.pathname.endsWith('/dpw-monthly/checkout')) return;
  const widget = panel.closest('#donateBox');
  const form = document.getElementById('customMonthlyForm');
  const amount = document.getElementById('customMonthlyAmount');
  const confirm = document.getElementById('customMonthlyConfirm');
  const go = document.getElementById('customMonthlyGo');
  const status = document.getElementById('customMonthlyStatus');
  let attempt = null, submittedAmount = null, busy = false;
  const sync = () => {
    panel.hidden = widget.querySelector('[data-freq="monthly"]')?.getAttribute('aria-pressed') !== 'true';
    if (panel.hidden) panel.open = false;
  };
  widget.addEventListener('click', sync);
  sync();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || panel.hidden) return;
    const value = amount.value.trim();
    if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(value) || Number(value) < 1 || Number(value) > 10000) {
      status.textContent = 'Enter a monthly gift between $1 and $10,000, with up to two decimal places.';
      amount.focus();
      return;
    }
    if (!confirm.checked) return;
    const normalized = Number(value).toFixed(2);
    if (normalized !== submittedAmount || !attempt) {
      submittedAmount = normalized;
      attempt = crypto.randomUUID();
    }
    busy = true;
    go.disabled = true;
    status.textContent = 'Opening secure monthly checkout…';
    try {
      const request = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type':'application/json'},
        credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
        body:JSON.stringify({amount:normalized,attempt,confirmNew:true})
      });
      if (request.status===409) {
        status.textContent='Please choose “Manage my monthly gift” above or contact DPW privately.';
        go.disabled=false;
        busy=false;
        return;
      }
      if (!request.ok) throw new Error('Checkout unavailable');
      const result = await request.json();
      const u = new URL(result.url);
      if (u.username || u.password || u.origin !== 'https://checkout.stripe.com' || !/^\/(?:c|g)\/pay\/cs_(?:test|live)_[A-Za-z0-9]+$/.test(u.pathname)) throw new Error('Invalid checkout URL');
      location.assign(u.href);
    } catch {
      status.textContent = 'Could not open checkout. Try again or choose a preset amount.';
      go.disabled = false;
      busy = false;
    }
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { go.disabled = false; busy = false; status.textContent = ''; }
  });
})();
