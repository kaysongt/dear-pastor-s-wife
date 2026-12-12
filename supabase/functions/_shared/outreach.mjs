import { normalize, requireReview } from './portal.mjs';
export function admin(user) {
  requireReview(user?.app_metadata?.dpw_role === 'giving_admin' && user.email_confirmed_at);
}
export function receipts(partner, history, period, owners) {
  const annual = partner.frequency === 'annual';
  requireReview(annual ? /^\d{4}$/.test(period) : /^\d{4}-\d\d$/.test(period));
  const rows = history.filter(
    (r) => r.customer_id === partner.customer_id && r.occurred_at.startsWith(period),
  );
  const paid = rows.filter((r) => r.kind === 'paid');
  const refunds = history.filter(
    (r) => r.kind === 'refund' && paid.some((gift) => gift.invoice === r.invoice),
  );
  if (
    !paid.length ||
    !partner.email ||
    !partner.verified ||
    refunds.length ||
    owners?.stripe !== false ||
    owners?.workflow !== false
  )
    return [];
  const money = (n) => '$' + (n / 100).toFixed(2);
  return [
    {
      key: [partner.customer_id, 'receipt', period].join('/'),
      to: partner.email,
      subject: 'DPW giving receipt · ' + period,
      text:
        'Thank you for supporting Dear Pastor’s Wife.\n' +
        paid
          .map((r) => r.occurred_at.slice(0, 10) + ' · ' + money(r.cents) + ' USD · ' + r.reference)
          .join('\n') +
        '\nTotal received ' +
        money(paid.reduce((sum, r) => sum + r.cents, 0)) +
        ' USD.',
      references: paid.map((r) => r.reference),
    },
  ];
}
export function failureNotice(partner, row, owners) {
  if (
    row.kind !== 'failed' ||
    row.customer_id !== partner.customer_id ||
    !partner.verified ||
    !partner.email ||
    owners?.stripe !== false ||
    owners?.workflow !== false
  )
    return [];
  return [
    {
      key: 'failure/' + row.invoice,
      to: partner.email,
      subject: 'Your monthly DPW payment',
      text: 'Your payment did not go through. Please contact DPW privately for help. Please leave out card or bank details.',
    },
  ];
}
// Drafts only. Marketing requires current explicit consent and clear suppression checks.
export async function preview(user, people, { sender, tag, subject, text }, consent) {
  admin(user);
  requireReview(
    /^[a-z0-9._+-]+@dearpastorswife\.org$/i.test(sender) &&
      tag?.trim() &&
      subject?.trim() &&
      text?.trim() &&
      !/[\r\n]/.test(subject) &&
      !/https?:|www\.|upgrade|partnership\.html|buy\.stripe/i.test(subject + ' ' + text),
  );
  const eligible = new Set();
  for (const p of people) {
    if (!p.verified || !p.email || !p.tags.includes(tag)) continue;
    const email = normalize(p.email);
    const state = await consent(email, tag);
    if (state?.explicit === true && state.systemeBlocked === false && state.workspaceBlocked === false)
      eligible.add(email);
  }
  return { sender, tag, subject, text, recipientCount: eligible.size, previewOnly: true };
}
