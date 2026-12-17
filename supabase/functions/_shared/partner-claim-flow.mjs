import { findClaimEligibility } from './partner-claim.mjs';

const accepted = Object.freeze({ status: 'accepted' });
const notFound = Object.freeze({ status: 'disabled' });
const review = Object.freeze({ status: 'private-review' });
const bound = Object.freeze({ status: 'bound' });
const purpose = 'dpw-first-claim';
const validEmail = (value) => typeof value === 'string' && value.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const validClaimId = (value) => typeof value === 'string' &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export function makePartnerClaimFlow(deps = {}) {
  // Deliberate opt-in for a separate integration harness only. This flag is
  // not consumed by any production route or deployment configuration.
  if (deps.enabled !== 'synthetic-sandbox') {
    return Object.freeze({ request: async () => notFound, complete: async () => notFound });
  }
  const { startChallenge, consumeChallenge, bindClaim, clock = Date.now,
    stripe, authoritativeCustomers, existingBindings, config } = deps;
  if (config?.live !== false ||
      [startChallenge, consumeChallenge, bindClaim, clock].some((f) => typeof f !== 'function')) {
    throw new Error('Claim sandbox adapters are required');
  }

  return Object.freeze({
    async request({ email, rateContext } = {}) {
      // startChallenge must be an isolated, durable queue operation that
      // applies address/network limits before mailing and protects code material.
      // Never check Stripe here; this response discloses neither account nor gift.
      try {
        if (validEmail(email)) await startChallenge({
          email: email.trim().toLowerCase(), purpose, rateContext, nowMs: clock(),
        });
      } catch {
        // An adapter can record redacted operational failures internally.
      }
      return accepted;
    },

    async complete({ claimId, code, rateContext } = {}) {
      if (!validClaimId(claimId) || typeof code !== 'string' || !/^\d{6}$/.test(code)) return review;
      try {
        // This adapter must verify a short-lived, attempt-limited code and
        // atomically redeem it to one server-issued lease. It returns only
        // trusted account/verification context, never client-supplied values.
        const lease = await consumeChallenge({ claimId, code, purpose, rateContext, nowMs: clock() });
        if (!lease || lease.id !== claimId || !lease.user || !lease.proof) return review;
        const record = await findClaimEligibility({
          stripe, user: lease.user, inboxProof: lease.proof,
          authoritativeCustomers, existingBindings, config, nowMs: clock(),
        });
        // Binding must atomically finalize an unfinalized redeem lease and
        // reject all collisions across user/email/customer/subscription.
        // It must not touch Stripe or send anything. No lease or record
        // ever leaves this server boundary.
        if (await bindClaim({ leaseId: lease.id, purpose, record, nowMs: clock() }) !== true) return review;
        return bound;
      } catch {
        return review;
      }
    },
  });
}
