export const ORIGIN = 'https://dearpastorswife.org';
export const SOURCE = 'dpw_custom_monthly_v1';
export const MIN_CENTS = 100;
export const MAX_CENTS = 1000000;

export function parseRequest(body) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).sort().join(',') !== 'amount,attempt,confirmNew' || body.confirmNew !== true ||
      typeof body.amount !== 'string' || !/^\d{1,5}(?:\.\d{1,2})?$/.test(body.amount) ||
      typeof body.attempt !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.attempt)) return null;
  const [whole, tail = ''] = body.amount.split('.');
  const cents = Number(whole) * 100 + Number(tail.padEnd(2, '0'));
  if (cents < MIN_CENTS || cents > MAX_CENTS) return null;
  return {cents, attempt: body.attempt};
}

export function checkoutParams({cents}, product, identifier) {
  return {
    mode: 'subscription',
    line_items: [{quantity: 1, price_data: {
      product, currency: 'usd', unit_amount: cents, recurring: {interval: 'month'}
    }}],
    adaptive_pricing: {enabled: false},
    automatic_tax: {enabled: false},
    billing_address_collection: 'required',
    phone_number_collection: {enabled: true},
    name_collection: {individual: {enabled: true}},
    metadata: {source: SOURCE},
    subscription_data: {metadata: {source: SOURCE}},
    integration_identifier: identifier,
    success_url: ORIGIN + '/partnership.html?monthly_checkout=returned#give',
    cancel_url: ORIGIN + '/partnership.html#give'
  };
}

export function trustedCheckout(url) {
  try {
    const u = new URL(url);
    return u.origin === 'https://checkout.stripe.com' && !u.username && !u.password && /^\/(?:c|g)\/pay\/cs_(?:test|live)_[A-Za-z0-9]+$/.test(u.pathname);
  } catch { return false; }
}

export function paidInvoice(event, live) {
  if (event?.type !== 'invoice.paid' || event.livemode !== live) return null;
  const i = event.data?.object;
  const p = i?.parent?.subscription_details;
  if (i?.status !== 'paid' || i.paid_out_of_band === true || i.livemode !== live || i.currency !== 'usd' ||
      !Number.isSafeInteger(i.amount_paid) || i.amount_paid <= 0 ||
      !['subscription_create', 'subscription_cycle'].includes(i.billing_reason) ||
      i.collection_method !== 'charge_automatically' || p?.metadata?.source !== SOURCE ||
      typeof i.id !== 'string' || !/^in_[a-zA-Z0-9]+$/.test(i.id) ||
      typeof p.subscription !== 'string' || !/^sub_[a-zA-Z0-9]+$/.test(p.subscription) ||
      !Number.isSafeInteger(i.status_transitions?.paid_at) || i.status_transitions.paid_at <= 0) return null;
  return {invoice_id:i.id, subscription_id:p.subscription, amount_cents:i.amount_paid,
          paid_at:new Date(i.status_transitions.paid_at * 1000).toISOString(), live,
          gift_kind:i.billing_reason === 'subscription_create' ? 'initial' : 'renewal'};
}
