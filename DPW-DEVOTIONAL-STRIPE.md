# Delivered from Opinions: direct DPW Stripe launch

Status: candidate only. No changes to the public Buy control, partner portal, receipts, newsletter or donations. Use the existing teaser anchor as the stable marketing URL.

## Sandbox
Use an isolated non-production Supabase project and DPW Stripe Sandbox, with a controlled buyer inbox. Create one USD 799 one-time devotional product/price and Payment Link in the sandbox. No discounts, custom prices, adjustable quantities, add-ons, shipping or currency conversion. Determine DPW's digital-product tax treatment separately before enabling any live checkout. Do not change payment methods for the account. Set the post-payment page to a confirmation message that explains that the PDF is delivered by email after payment clears, not a redirect to the asset. This is not a donation.

Review the named migration in isolation; do not apply unrelated branches or pending migrations. Confirm there is no existing broad storage allow policy for the new bucket. Upload the approved original PDF to `dpw-devotional-private/delivered-from-opinions.pdf` in private storage; an unauthenticated request must not retrieve it. Never place the book PDF in Git, a public bucket or a public redirect.

Deploy only `dpw-devotional` with JWT verification disabled for this specific function (the handler verifies Stripe signatures or order tokens itself). Scope the Stripe restricted API key to account read, Checkout Sessions read, PaymentIntents read and Charges read, adding only a permission proven necessary. This function is not the donor logger. Configure two events for its dedicated endpoint: checkout.session.completed and checkout.session.async_payment_succeeded. Keep endpoint and key mode/account consistent.

Use protected environment variables only:
- DPW_BOOK_MODE (sandbox or live), DPW_BOOK_STRIPE_ACCOUNT, DPW_BOOK_STRIPE_KEY, DPW_BOOK_STRIPE_WEBHOOK_SECRET
- DPW_BOOK_PAYMENT_LINK, DPW_BOOK_PRICE, DPW_BOOK_PRODUCT and DPW_BOOK_PUBLIC_DOWNLOAD_URL (the exact HTTPS function URL, no query)
- DPW_BOOK_DOWNLOAD_KEY (independent random >=32 chars), DPW_BOOK_RESEND_KEY (scoped sending), DPW_BOOK_SENDER, DPW_BOOK_REPLY_TO (DPW-approved purchase-delivery identity; do not assume the partnership mailbox is authorized for this purpose)
- Standard Supabase injected project URL and service key.

Verify a sandbox $7.99 paid purchase, including closing Checkout before the return page, real email arrival, correct From/Reply-To, download contents against the approved original, signature failures, abandoned and delayed checkout, exact one email on Stripe replay, denied access after refund, and no public asset access. Tests: `node --test tests/dpw-devotional.mjs` exercises the handler with fixtures; it does not substitute for these hosted tests. Ensure staff has an audited manual recovery procedure for any order in the ledger after 23 hours, and Stripe event delivery failure alerts. Link expiry is seven days. The ledger stores Checkout Session IDs and send state, not email addresses or download signatures. Resend click tracking should be disabled for this sending domain/identity so download URLs are not rewritten; no marketing additions.

## Live
After sandbox signoff, configure the isolated book endpoint/storage on DPW-approved infrastructure and verify exact account, price and sender. Verify deployment is ready, then use the inactive live USD 799 catalog item already staged in DPW Stripe. Enable only the matching product and dedicated link, and only when ready for the controlled launch check. Confirm the website link opens the intended Stripe Checkout, then publish the approved Buy control on the existing teaser. Never run a live charge without authorization. Rollback: hide Buy and deactivate only the book Payment Link. Keep the signed endpoint and private book available for already-paid orders; do not touch donations, subscriptions or older products.
