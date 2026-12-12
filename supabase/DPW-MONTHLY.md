# DPW Giving pilot · draft only

See [review, verification and rollback](../PILOT.md). Gateway JWT verification stays on. The code rejects new live custom checkouts. Do not deploy or change public function access.

### Verified Stripe sandbox behavior (2026-12-10)
- DPW’s actual sandbox Checkout rendered \$75.23 per month, required donor contact details, and a test card completed its first invoice. The registered monthly amount remained exactly \$75.23 USD. Stripe returned the newer /g/pay/ hosted path; the validator now accepts it alongside /c/pay/ and still requires the exact Stripe origin and a Checkout Session-shaped path.
- A separate synthetic donor on a Stripe test clock with the same amount/metadata produced a paid subscription_cycle invoice for \$75.23. Supabase webhook delivery and workbook ingestion were not part of those Stripe sandbox checks.
- For the existing managed tracker, use a server-side, DPW-account-scoped subscription search for the exact source metadata if supported; verify the exact launch product and custom checkout provenance, then fetch invoices only for the returned verified subscriptions. Alternatively ingest the private verified invoice queue. In both cases require exact paid InvoicePayment + captured positive PaymentIntent/Charge evidence and reuse the existing canonical payment-reference guard. Never broaden older payment-link, January pilot, gift-log, or email scope.
