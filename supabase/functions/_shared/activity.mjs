import { SOURCE } from '../dpw-monthly/core.mjs';
import { requireReview as check } from './portal.mjs';

// Pending and failed attempts are never eligible for the paid register.
// Refunds require a link to an already reconciled charge.
export async function activity(event, live, product, lookup) {
  if (event.livemode !== live) return null;
  const o = event.data.object;
  if (o.livemode !== live || o.currency !== 'usd') return null;
  if (['refund.created', 'refund.updated'].includes(event.type) && o.status === 'succeeded') {
    const paid = await lookup(o.payment_intent);
    if (!paid) return null;
    check(
      paid.live === live &&
        paid.kind === 'paid' &&
        paid.evidence.charge === o.charge &&
        o.amount > 0 &&
        o.amount <= paid.cents,
    );
    return {
      live,
      kind: 'refund',
      reference: o.id,
      customer_id: paid.customer_id,
      invoice: paid.invoice,
      cents: o.amount,
      occurred_at: new Date(o.created * 1000).toISOString(),
      evidence: { charge: o.charge },
    };
  }
  if (
    !['invoice.finalized', 'invoice.payment_failed'].includes(event.type) ||
    o.parent?.subscription_details?.metadata?.source !== SOURCE ||
    !['subscription_create', 'subscription_cycle'].includes(o.billing_reason) ||
    o.lines?.data?.length !== 1 ||
    o.lines.data[0].pricing?.price_details?.product !== product ||
    o.amount_remaining <= 0
  )
    return null;
  return {
    live,
    kind: event.type === 'invoice.finalized' ? 'pending' : 'failed',
    reference: event.id,
    customer_id: o.customer,
    invoice: o.id,
    cents: o.amount_remaining,
    occurred_at: new Date(event.created * 1000).toISOString(),
    evidence: { subscription: o.parent.subscription_details.subscription },
  };
}
