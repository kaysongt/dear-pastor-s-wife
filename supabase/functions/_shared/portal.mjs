import { parseRequest } from '../dpw-monthly/core.mjs';

// Any unexpected state stops the request and leaves it for DPW staff.
export function requireReview(ok) {
  if (!ok) throw new Error('Staff review required');
}
export const normalize = (value) => value.trim().toLowerCase();

// A partner must hold a confirmed Auth identity, signed in within the last ten minutes.
// Staff identities (any dpw_role) are never accepted here: staff use the dashboards, not this portal.
export function verifiedMember(user, now = Date.now()) {
  const age = now - Date.parse(user?.last_sign_in_at);
  requireReview(user?.email_confirmed_at && user.email && user.id && age >= 0 && age < 600000);
  requireReview(!user.app_metadata?.dpw_role);
  return normalize(user.email);
}

const clockOf = (customer) =>
  typeof customer.test_clock === 'string' ? customer.test_clock : customer.test_clock?.id ?? null;

// The private dpw_partners record binds the Auth user, email, customer and subscription.
// Never accept any of those identifiers from the browser.
// `clock` is only ever the sandbox test clock from the server's own configuration.
export async function snapshot(stripe, user, records, { products, live, clock, now }) {
  const email = verifiedMember(user);
  requireReview(records.length === 1);
  const record = records[0];
  requireReview(record.user_id === user.id && record.email === email && record.verified === true);
  clock = clock ?? null;
  requireReview(live ? clock === null : clock === null || /^clock_[A-Za-z0-9]+$/.test(clock));
  const c = await stripe.customers.retrieve(record.customer_id);
  requireReview(
    !c.deleted &&
      c.id === record.customer_id &&
      c.livemode === live &&
      typeof c.email === 'string' &&
      c.email === email &&
      !c.delinquent &&
      !c.balance &&
      clockOf(c) === clock,
  );
  // Another customer with the same email means the mapping is ambiguous: staff decide.
  // Stripe omits test-clock customers from this list unless the clock is named.
  const sameEmail = await stripe.customers.list({ email, limit: 2, ...(clock ? { test_clock: clock } : {}) });
  requireReview(!sameEmail.has_more && sameEmail.data.length === 1 && sameEmail.data[0].id === c.id);
  const list = await stripe.subscriptions.list({
    customer: c.id,
    status: 'all',
    limit: 100,
    expand: ['data.latest_invoice'],
  });
  const active = list.data.filter((s) => !['canceled', 'incomplete_expired'].includes(s.status));
  requireReview(!list.has_more && active.length === 1);
  const s = active[0],
    item = s.items.data[0],
    price = item?.price;
  requireReview(
    s.livemode === live &&
      s.id === record.subscription_id &&
      s.customer === c.id &&
      s.status === 'active' &&
      s.latest_invoice?.status === 'paid' &&
      s.latest_invoice.amount_paid > 0 &&
      !s.schedule &&
      !s.pending_invoice_item_interval &&
      !s.billing_thresholds &&
      !s.pending_update &&
      !s.cancel_at &&
      !s.cancel_at_period_end &&
      !s.pause_collection &&
      (!s.trial_end || s.trial_end < now),
  );
  requireReview(
    s.collection_method === 'charge_automatically' &&
      // Automatic tax is allowed only while it charges nothing on top of the gift: the last
      // invoice must have charged exactly the gift amount, with no tax. Its setting is left as is.
      s.latest_invoice.amount_paid === price.unit_amount &&
      !(s.latest_invoice.total_taxes ?? []).some((t) => t.amount !== 0) &&
      (!s.automatic_tax?.enabled || s.automatic_tax.disabled_reason == null) &&
      !s.discounts?.length &&
      !s.default_tax_rates?.length &&
      !s.items.has_more &&
      s.items.data.length === 1 &&
      item.quantity === 1 &&
      !item.billing_thresholds &&
      !item.discounts?.length &&
      !item.tax_rates?.length &&
      products.includes(price.product) &&
      price.currency === 'usd' &&
      price.recurring?.interval === 'month' &&
      price.recurring.interval_count === 1 &&
      price.recurring.usage_type === 'licensed' &&
      Number.isSafeInteger(price.unit_amount) &&
      price.unit_amount > 0 &&
      Number.isSafeInteger(now) &&
      item.current_period_end > now + 600,
  );
  return {
    customer: c.id,
    subscription: s.id,
    item: item.id,
    product: price.product,
    price: price.id,
    current: price.unit_amount,
    renewal: item.current_period_end,
    invoice: s.latest_invoice.id,
    tax_behavior: price.tax_behavior ?? 'unspecified',
    automatic_tax: Boolean(s.automatic_tax?.enabled),
  };
}

// Which product a new monthly amount goes on, so receipts name it correctly: the preset product
// for that exact amount ("Monthly Partnership — $250/month"), else the one custom-amount product.
// Parsed from server configuration only.
export function productRules(amountProducts, customProduct) {
  const presets = new Map();
  for (const pair of (amountProducts ?? '').split(',').filter(Boolean)) {
    const m = /^(\d{3,7}):(prod_[A-Za-z0-9]+)$/.exec(pair.trim());
    if (!m || presets.has(Number(m[1]))) throw new Error('Bad DPW_AMOUNT_PRODUCTS');
    presets.set(Number(m[1]), m[2]);
  }
  const custom = customProduct ? (/^prod_[A-Za-z0-9]+$/.test(customProduct) ? customProduct : null) : null;
  if (customProduct && !custom) throw new Error('Bad DPW_CUSTOM_PRODUCT');
  return { presets, custom, all: [...presets.values(), ...(custom ? [custom] : [])] };
}

export function quote(state, amount, rules) {
  const input = parseRequest({ amount, attempt: crypto.randomUUID(), confirmNew: true });
  requireReview(input && input.cents !== state.current);
  const target = rules.presets.get(input.cents) ?? rules.custom;
  requireReview(typeof target === 'string');
  return { ...state, requested: input.cents, target_product: target };
}

// Changes the price on the same subscription item with no proration: nothing is invoiced today,
// the current paid period is untouched, and the next renewal invoice bills the new amount.
// One idempotent call, so a retried or lost confirmation can never create a second change.
export async function applyChange(stripe, prior, fresh, key, now) {
  requireReview(
    Object.keys(fresh).every((k) => prior[k] === fresh[k]) && fresh.renewal > now + 600,
  );
  requireReview(
    Number.isSafeInteger(prior.requested) &&
      prior.requested >= 100 &&
      prior.requested <= 1000000 &&
      prior.requested !== fresh.current &&
      /^prod_[A-Za-z0-9]+$/.test(prior.target_product),
  );
  const updated = await stripe.subscriptions.update(
    fresh.subscription,
    {
      items: [
        {
          id: fresh.item,
          quantity: 1,
          price_data: {
            product: prior.target_product,
            currency: 'usd',
            recurring: { interval: 'month', interval_count: 1 },
            unit_amount: prior.requested,
            // Same tax treatment as the gift it replaces.
            ...(fresh.tax_behavior !== 'unspecified' ? { tax_behavior: fresh.tax_behavior } : {}),
          },
        },
      ],
      proration_behavior: 'none',
      metadata: { dpw_portal_change: key },
    },
    { idempotencyKey: 'dpw-portal-' + key },
  );
  const item = updated.items?.data?.[0];
  const latest = typeof updated.latest_invoice === 'string' ? updated.latest_invoice : updated.latest_invoice?.id;
  requireReview(
    updated.id === fresh.subscription &&
      updated.status === 'active' &&
      !updated.schedule &&
      !updated.pending_update &&
      latest === fresh.invoice &&
      updated.items.data.length === 1 &&
      item.id === fresh.item &&
      item.quantity === 1 &&
      item.current_period_end === fresh.renewal &&
      item.price.product === prior.target_product &&
      Boolean(updated.automatic_tax?.enabled) === fresh.automatic_tax &&
      item.price.unit_amount === prior.requested &&
      item.price.currency === 'usd' &&
      item.price.recurring?.interval === 'month' &&
      item.price.recurring.interval_count === 1,
  );
  return item.price.id;
}
