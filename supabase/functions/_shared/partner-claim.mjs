import { normalize, requireReview as check, snapshot, verifiedMember } from './portal.mjs';

// Review-only staging adapter. No route imports this file. Every dependency and
// identifier here must come from the backend, never from the public request.
export async function findClaimEligibility({ stripe, user, inboxProof, authoritativeCustomers, existingBindings, config, nowMs = Date.now() }) {
  const email = verifiedMember(user, nowMs);
  check(inboxProof?.purpose === 'dpw-first-claim' && inboxProof.email === email &&
    inboxProof.userId === user.id && inboxProof.consumed === true &&
    Number.isSafeInteger(inboxProof.verifiedAtMs) && inboxProof.verifiedAtMs <= nowMs &&
    nowMs - inboxProof.verifiedAtMs < 300000);
  check(typeof config?.account === 'string' &&
    (await stripe.accounts.retrieve(null)).id === config.account);
  // The adapter must use a fully synchronized, normalized private roster.
  // An exact-case Stripe email query, a partial page or a stale roster is not proof of uniqueness.
  const roster = await authoritativeCustomers(email);
  check(roster?.complete === true && roster.account === config.account && roster.live === config.live &&
    (roster.clock ?? null) === (config.clock ?? null) &&
    Number.isSafeInteger(roster.checkedAtMs) && roster.checkedAtMs <= nowMs &&
    nowMs - roster.checkedAtMs < 60000 && Array.isArray(roster.matches) && roster.matches.length === 1);
  const [customer] = roster.matches;
  check(/^cus_[A-Za-z0-9]+$/.test(customer.id) && typeof customer.email === 'string' &&
    normalize(customer.email) === email);
  const subscriptions = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 });
  const possible = subscriptions.data.filter((s) => !['canceled', 'incomplete_expired'].includes(s.status));
  check(subscriptions.has_more === false && possible.length === 1 && /^sub_[A-Za-z0-9]+$/.test(possible[0].id));
  const record = {
    customer_id: customer.id, subscription_id: possible[0].id,
    user_id: user.id, email, verified: true,
  };
  // Must query for *any* matching user, email, customer, or subscription in the
  // existing mapping table; no 'verified' filter and no incomplete result.
  const collisions = await existingBindings(record);
  check(Array.isArray(collisions) && collisions.length === 0);
  // Reuse all existing paid/monthly/product/item/account checks. It cannot
  // charge a card, create a subscription, create an Auth user, or insert a row.
  await snapshot(stripe, user, [record], config);
  return Object.freeze(record);
}
