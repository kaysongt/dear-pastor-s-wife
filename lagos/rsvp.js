(() => {
  // Set both public values only after the private destination passes review.
  const endpoint = '';
  const sitekey = '';
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint) || !sitekey) return;

  const form = document.querySelector('#rsvp');
  const closed = document.querySelector('#closed');
  const status = document.querySelector('#status');
  const fields = form.querySelector('fieldset');
  const button = form.querySelector('button');
  let token, widget, sending = false;

  function problem() {
    token = null;
    button.disabled = true;
    status.dataset.verificationError = 'true';
    status.textContent = 'We couldn’t verify this visit. Refresh the page or contact DPW below.';
  }

  const loader = document.createElement('script');
  loader.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  loader.onerror = problem;
  loader.onload = () => {
    try {
      form.hidden = false;
      closed.hidden = true;
      fields.disabled = false;
      widget = window.turnstile.render('#check', {
        sitekey, action: 'lagos_rsvp', size: 'flexible',
        'response-field': false,
        callback(value) {
          if (status.dataset.verificationError) {
            status.textContent = '';
            delete status.dataset.verificationError;
          }
          token = value;
          button.disabled = false;
        },
        'expired-callback'() { token = null; button.disabled = true; window.turnstile.reset(widget); },
        'error-callback': problem
      });
    } catch { problem(); }
  };

  form.addEventListener('input', event => event.target.setCustomValidity(''));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending || !token) return;
    const data = Object.fromEntries(new FormData(form));
    for (const key of ['firstName', 'lastName', 'email', 'phone']) {
      data[key] = data[key].trim();
      let error = '';
      if (!data[key]) error = 'Please fill in this field.';
      if (key === 'email' && !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(data.email)) error = 'Enter a valid email address.';
      if (key === 'phone' && !/^\+?\d{7,15}$/.test(data.phone.replace(/[ ().-]/g, ''))) error = 'Enter a phone number with 7 to 15 digits.';
      if (error) {
        form.elements[key].setCustomValidity(error);
        form.reportValidity();
        return;
      }
    }
    sending = fields.disabled = true;
    delete status.dataset.verificationError;
    const request = crypto.randomUUID();
    status.textContent = 'Saving your RSVP…';
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'omit', cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ ...data, token, request }),
        signal: AbortSignal.timeout(20000)
      });
      const result = await response.json();
      if (!response.ok || result.saved !== true || result.request !== request || result.event !== 'lagos-2027') throw Error();
      form.reset();
      form.hidden = true;
      document.querySelector('#intro').hidden = true;
      document.querySelector('#heading').textContent = 'Thank you!';
      status.textContent = 'We’ve received your RSVP for Beyond Leadership. We’ll email you the retreat package and payment details when they’re ready.';
      status.focus();
    } catch {
      status.textContent = 'We couldn’t confirm your RSVP. Check your details and try again, or contact DPW below.';
      sending = fields.disabled = false;
      button.disabled = true;
      token = null;
      status.focus();
      window.turnstile.reset(widget);
    }
  });
  document.head.append(loader);
})();
