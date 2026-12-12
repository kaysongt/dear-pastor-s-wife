import { SOURCE, paidInvoice } from '../dpw-monthly/core.mjs';
import { requireReview as check } from './portal.mjs';

export async function signedEvent(stripe, raw, signature, secret, provider) {
  return stripe.webhooks.constructEventAsync(raw, signature, secret, 300, provider);
}
const iso = (seconds) => new Date(seconds * 1000).toISOString();
export async function reconcile(stripe, event, { live, product, account }) {
  const candidate = paidInvoice(event, live);
  check(candidate && (!event.account || event.account === account));
  const i = await stripe.invoices.retrieve(candidate.invoice_id);
  const subscription = candidate.subscription_id;
  check(
    i.id === candidate.invoice_id &&
      i.parent?.subscription_details?.subscription === subscription &&
      i.parent.subscription_details.metadata?.source === SOURCE &&
      i.livemode === live &&
      i.customer &&
      i.status === 'paid' &&
      !i.paid_out_of_band &&
      i.amount_paid === candidate.amount_cents &&
      i.currency === 'usd' &&
      i.billing_reason === event.data.object.billing_reason &&
      i.collection_method === 'charge_automatically' &&
      i.lines.data.length === 1 &&
      !i.lines.has_more &&
      i.lines.data[0].pricing?.price_details?.product === product,
  );
  const sessions = await stripe.checkout.sessions.list({ subscription, limit: 2 });
  const session = sessions.data[0];
  check(
    !sessions.has_more &&
      sessions.data.length === 1 &&
      session.metadata?.source === SOURCE &&
      session.subscription === subscription &&
      session.customer === i.customer &&
      session.mode === 'subscription' &&
      session.status === 'complete' &&
      session.livemode === live,
  );
  const payments = await stripe.invoicePayments.list({ invoice: i.id, status: 'paid', limit: 2 });
  const p = payments.data[0];
  check(
    !payments.has_more &&
      payments.data.length === 1 &&
      p.invoice === i.id &&
      p.status === 'paid' &&
      p.currency === 'usd' &&
      p.livemode === live &&
      p.payment.type === 'payment_intent' &&
      p.amount_paid === i.amount_paid,
  );
  const intent = await stripe.paymentIntents.retrieve(p.payment.payment_intent, {
    expand: ['latest_charge'],
  });
  const charge = intent.latest_charge;
  check(
    intent.id === p.payment.payment_intent &&
      intent.customer === i.customer &&
      intent.status === 'succeeded' &&
      intent.amount_received === p.amount_paid &&
      intent.currency === 'usd' &&
      intent.livemode === live &&
      charge?.id &&
      charge.payment_intent === intent.id &&
      charge.customer === i.customer &&
      charge.status === 'succeeded' &&
      charge.livemode === live &&
      charge.currency === 'usd' &&
      charge.paid &&
      charge.captured &&
      charge.amount_captured === p.amount_paid,
  );
  const billing = charge.billing_details ?? {},
    address = billing.address ?? {};
  const fields = {
    name: billing.name,
    email: billing.email,
    phone: billing.phone,
    street: [address.line1, address.line2].filter(Boolean).join(' '),
    city: address.city,
    state: address.state,
    zip: address.postal_code,
    country: address.country,
  };
  return {
    live,
    customer_id: i.customer,
    invoice: i.id,
    reference: intent.id,
    kind: 'paid',
    cents: p.amount_paid,
    occurred_at: iso(i.status_transitions.paid_at),
    missing: Object.keys(fields).filter((k) => !fields[k]?.trim()),
    evidence: {
      ...fields,
      subscription,
      charge: charge.id,
      invoicePayment: p.id,
      method: charge.payment_method_details?.type,
      session: session.id,
    },
  };
}
export async function exportPayment(row, tracker) {
  check(
    row.kind === 'paid' &&
      row.live === tracker.live &&
      tracker.tab === 'All donations' &&
      row.evidence.charge &&
      row.evidence.invoicePayment,
  );
  const d = row.evidence;
  const date = new Date(row.occurred_at).toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const values = [
    date,
    d.name,
    d.email,
    d.phone,
    d.street,
    d.city,
    d.state,
    d.zip,
    d.country,
    row.cents / 100,
    'USD',
    'Monthly',
    d.method,
    row.reference,
    'Paid',
  ].map((v) => v ?? '');
  // The single private writer must lock lookup + insert together, and use RAW values.
  return tracker.appendOnce({ reference: row.reference, aliases: [d.charge], values, missing: row.missing });
}
export function report(rows, month, partners) {
  check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month));
  const result = { paid: 0, refund: 0, pending: 0, failed: 0, commitment: 0, unknownCommitments: 0 };
  for (const p of partners)
    if (p.commitment == null) result.unknownCommitments++;
    else result.commitment += p.commitment;
  const settled = new Set(rows.filter((r) => r.kind === 'paid').map((r) => r.invoice));
  const latest = new Map();
  for (const r of rows) {
    if (['pending', 'failed'].includes(r.kind)) {
      if (
        !settled.has(r.invoice) &&
        (!latest.has(r.invoice) ||
          latest.get(r.invoice).occurred_at < r.occurred_at ||
          (latest.get(r.invoice).occurred_at === r.occurred_at && r.kind === 'failed'))
      )
        latest.set(r.invoice, r);
    } else if (r.occurred_at.slice(0, 7) === month) result[r.kind] += r.cents;
  }
  for (const r of latest.values()) if (r.occurred_at.slice(0, 7) === month) result[r.kind] += r.cents;
  return result;
}
