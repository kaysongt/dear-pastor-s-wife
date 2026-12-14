import { parseRequest } from '../dpw-monthly/core.mjs';
export function requireReview(ok) {
  if (!ok) throw new Error('Staff review required');
}
export const normalize = (value) => value.trim().toLowerCase();
export function verifiedMember(user, now = Date.now()) {
  const age = now - Date.parse(user?.last_sign_in_at);
  requireReview(user?.email_confirmed_at && user.email && user.id && age >= 0 && age < 600000);
  return normalize(user.email);
}

// The private Giving record binds both identifiers. Never accept them from a form.
export async function snapshot(stripe, user, records, products, live = false) {
  const email = verifiedMember(user);
  requireReview(records.length === 1);
  const record = records[0];
  requireReview(record.user_id === user.id && record.email === email && record.verified === true);
  const customers = await stripe.customers.list({ email, limit: 2 });
  const c = customers.data[0];
  requireReview(
    !customers.has_more &&
      customers.data.length === 1 &&
      c.id === record.customer_id &&
      c.livemode === live &&
      c.email === email &&
      !c.delinquent &&
      !c.balance,
  );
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
      s.collection_method === 'charge_automatically' &&
      !s.automatic_tax?.enabled &&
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
      item.current_period_end > Date.now() / 1000 + 600,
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
  };
}
export function quote(state, amount) {
  const input = parseRequest({ amount, attempt: crypto.randomUUID(), confirmNew: true });
  requireReview(input && input.cents !== state.current);
  return { ...state, requested: input.cents };
}
export async function scheduleChange(stripe, prior, fresh, key) {
  requireReview(
    Object.keys(fresh).every((k) => prior[k] === fresh[k]) && fresh.renewal > Date.now() / 1000 + 600,
  );
  requireReview(
    Number.isSafeInteger(prior.requested) &&
      prior.requested >= 100 &&
      prior.requested <= 1000000 &&
      prior.requested !== fresh.current,
  );
  const schedules = stripe.subscriptionSchedules;
  const attached = await schedules.create(
    { from_subscription: fresh.subscription },
    { idempotencyKey: key + '-attach' },
  );
  const phase = attached.phases[0];
  requireReview(
    attached.subscription === fresh.subscription &&
      attached.phases.length === 1 &&
      phase.end_date === fresh.renewal &&
      phase.items.length === 1 &&
      phase.items[0].price === fresh.price &&
      phase.items[0].quantity === 1,
  );
  const updated = await schedules.update(
    attached.id,
    {
      end_behavior: 'release',
      proration_behavior: 'none',
      phases: [
        {
          start_date: phase.start_date,
          end_date: fresh.renewal,
          items: [{ price: fresh.price, quantity: 1 }],
          proration_behavior: 'none',
        },
        {
          start_date: fresh.renewal,
          duration: { interval: 'month', interval_count: 1 },
          items: [
            {
              price_data: {
                product: fresh.product,
                currency: 'usd',
                recurring: { interval: 'month' },
                unit_amount: prior.requested,
              },
              quantity: 1,
            },
          ],
          proration_behavior: 'none',
        },
      ],
    },
    { idempotencyKey: key + '-phases' },
  );
  requireReview(
    updated.subscription === fresh.subscription &&
      updated.phases.length === 2 &&
      updated.phases[1].start_date === fresh.renewal &&
      updated.phases.every((p) => p.items.length === 1),
  );
  return updated.id;
}
