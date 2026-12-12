// Private server component only. A signed-in order lookup supplies the session ID.
// No client-supplied paths, storage URLs or redirects.
export async function devotional({ stripe, product, account, live, order, user, readPrivate }) {
  if (
    !user?.id ||
    !user.email_confirmed_at ||
    !order?.userId ||
    user.id !== order.userId ||
    !product ||
    !account ||
    (await stripe.accounts.retrieve(null)).id !== account
  )
    throw Error('Unavailable');
  const session = await stripe.checkout.sessions.retrieve(order.session, {
    expand: ['line_items', 'payment_intent.latest_charge'],
  });
  const lines = session.line_items,
    pi = session.payment_intent,
    charge = pi?.latest_charge;
  if (
    session.id !== order.session ||
    session.livemode !== live ||
    session.mode !== 'payment' ||
    session.status !== 'complete' ||
    session.payment_status !== 'paid' ||
    session.currency !== 'usd' ||
    session.amount_total !== 799 ||
    lines?.has_more ||
    lines?.data?.length !== 1 ||
    lines.data[0].price?.product !== product ||
    lines.data[0].quantity !== 1 ||
    pi?.livemode !== live ||
    pi?.status !== 'succeeded' ||
    pi?.amount_received !== 799 ||
    pi?.currency !== 'usd' ||
    !charge?.captured ||
    !charge.paid ||
    charge.livemode !== live ||
    charge.payment_intent !== pi.id ||
    charge.disputed ||
    charge.amount_refunded !== 0 ||
    charge.amount_captured !== 799
  )
    throw Error('Payment unverified');
  const bytes = await readPrivate('delivered-from-opinions');
  if (!(bytes instanceof Uint8Array) || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-')
    throw Error('Unavailable');
  return new Response(bytes, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="delivered-from-opinions.pdf"',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
