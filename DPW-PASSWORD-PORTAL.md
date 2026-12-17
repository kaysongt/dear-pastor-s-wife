# Manage my partnership — partner sign-in

Existing monthly partners sign in with their own email and password at `partner-sign-in.html`, see their current monthly gift and next renewal, preview a new monthly amount, and confirm it. The change is made on the **same Stripe subscription item** with `proration_behavior: none`: nothing is charged today, the paid period is untouched, and the next renewal invoice bills the new amount. No second subscription is ever created.

The public giving links, one-time gift, donor logging, receipts, newsletter, devotional teaser and the private "Request a change privately" email stay exactly as they are. The sign-in page has no analytics or third-party scripts.

## How it is built

| Piece | What it does |
|---|---|
| `partner-sign-in.html` + `dpw-password-portal.js` | Sign-in, "Forgot your password?", choose-password (invite/reset links), gift summary, preview, confirm. Tokens stay in page memory only. Accepts a hosted `https://<ref>.supabase.co` backend; a local `http://127.0.0.1` backend only when the page itself is served from localhost. |
| Supabase Auth | Passwords (min 12 chars), invite and reset emails, sessions. Public sign-up is **off**: staff invite verified partners only. |
| `supabase/functions/dpw-password-portal` | `overview`, `quote`, `confirm`. JWT verification on. Answers 404 unless fully configured. |
| `supabase/functions/_shared/portal.mjs` | The rules: identity, mapping, Stripe checks, the one change. |
| `supabase/migrations/202612140001_dpw_partner_portal.sql` | `dpw_partners` (mapping) and `dpw_changes` (every preview/confirmation). RLS on; no browser role can read either table. |
| `supabase/templates/*.html` | Invite and reset emails. The link carries a one-time token hash that is used only when the partner submits a new password (mail scanners that open links can't spend it). |

### Safety rules (each one sends the request to staff instead of guessing)
- The partner must have a confirmed email, a sign-in less than 10 minutes old, and no staff role. Staff (Fifi) use the Stripe and Supabase dashboards; a staff identity is refused by the portal.
- Exactly one verified `dpw_partners` row may match **either** the Auth user ID **or** the email, and both must agree. The Stripe customer and subscription IDs come only from that row, never from the browser.
- The Stripe customer must have that email, no other customer may share it, it must be in the right mode (live/sandbox), not delinquent, no balance. In the sandbox the customer must belong to the configured test clock (`DPW_TEST_CLOCK`, set only in server config) and the duplicate lookup filters by that clock, because Stripe leaves test-clock customers out of email searches otherwise.
- One active monthly USD subscription, one item, quantity 1, last invoice paid, no schedule, discount, tax, pause, trial or pending cancellation, product on the allow-list, renewal more than 10 minutes away.
- A preview lasts 5 minutes. Confirming re-reads Stripe and must match the preview exactly, then claims the change in the database. A unique index allows **one** applied/applying/uncertain change per subscription renewal, so a double-click, a second tab or a second preview cannot apply another.
- The Stripe call uses an idempotency key from the preview's reference, so a retried or lost confirmation replays the same result. If the outcome is uncertain the record moves to `review`, the partner is told it's with the DPW team, and nothing else can be changed until staff resolve it.

## Testing (no live money, no paid plans)

Offline (any machine, deps outside the web root):

```powershell
npm install --prefix ../dpw-pilot-deps jsdom@29.1.1 stripe@23.2.0 playwright@1.66.0 @electric-sql/pglite@0.6.3
$env:NODE_PATH=(Resolve-Path ../dpw-pilot-deps/node_modules).Path
node tests/password-portal.cjs
node --test tests/portal-core.test.mjs
node tests/site-audit.cjs
deno check --no-lock supabase/functions/dpw-password-portal/index.ts
```

End to end (`tests/portal-integration.mjs`): local Supabase in Docker with Mailpit, DPW's Stripe **sandbox** on a new test clock, two fictional `@example.com` partners ($100 and $50) and a staff identity, real browser. It checks invite → password setup (link works once), sign-in, $100 → $250 preview, double-click + second tab + lost confirmation (one update, same subscription item, no invoice today), partner B can't see or confirm A's change, an uncertain (`applying`) change blocks further changes and shows "with the DPW team", no/forged/signed-out/stale tokens and staff are refused, password reset via Mailpit (old password and old sessions stop working; unknown address gets no email), then advances the clock and requires exactly one **paid** $250 `subscription_cycle` invoice and exactly two payments ($100, $250) on the same subscription, with B renewing unchanged at $50.

Run it on GitHub's runner (Docker is available there; nothing to install locally). The `dpw-sandbox` environment accepts only `portal-sandbox-*` tags and holds:

| Name | Kind | Value |
|---|---|---|
| `DPW_SETUP_KEY` | secret | DPW sandbox secret key (`sk_test_…`) or a restricted sandbox key that can create/advance test clocks and create customers (with `pm_card_visa`), products and subscriptions, and read prices, invoices, invoice items and payment intents. Test fixtures only. |
| `DPW_PORTAL_TEST_KEY` | secret | Restricted sandbox key (`rk_test_…`) for the function: **Customers: Read, Subscriptions: Write, Invoices: Read, Test clocks: Read**, everything else None (the live key gets the same minus Test clocks). The setup step checks each exact call the function makes works, and that creating customers/payments/refunds, advancing clocks and reading payment methods or charges is refused. |
| `DPW_SANDBOX_ACCOUNT` | variable | The sandbox's `acct_…` (the setup key must belong to it; the portal key must read what the setup key creates there). |
| `DPW_PRODUCTS` | variable | The sandbox's active monthly-giving `prod_…` (must have an active monthly USD price). |

Start a run by pushing a tag on the reviewed commit, e.g. `git tag portal-sandbox-1 <sha>; git push origin portal-sandbox-1`. The run summary lists every check with sandbox IDs; logs never print keys, tokens, email links or headers. Locally (with Docker):

```powershell
supabase start
node tests/portal-integration.mjs setup      # with the four DPW_* values in the environment
supabase functions serve --env-file supabase/functions/.env.local
node tests/portal-integration.mjs run
node tests/portal-integration.mjs cleanup    # deletes the test clock and its fictional data
```

**Cleanup of fixtures.** Each run uses one sandbox test clock named `DPW portal <date>` (fictional partners A, B, D with their subscriptions and invoices; a clock holds at most 3 customers) plus a short-lived `DPW portal preflight …` clock for partner C, deleted as soon as the key check ends. Fixture products are tagged `dpw_fixture=portal-sandbox`. A passing run's clock is kept for review; the next run's setup deletes every earlier `DPW portal …` clock and archives earlier fixture products, so a failed run leaves nothing behind for long. To clean up by hand: `node tests/portal-integration.mjs cleanup <clock_id>` (DPW_SETUP_KEY and DPW_SANDBOX_ACCOUNT set; refuses anything that is not a DPW portal test clock), or the sandbox Dashboard under Billing → Test clocks. Local Supabase data disappears with the runner.

Localhost is allowed only in this test setup: `supabase/config.toml` (local stack only), the page CSP/backend injected by the test server, `DPW_LOCAL_TEST=1` with sandbox mode in the function. Production stays HTTPS-only and the function accepts only `https://dearpastorswife.org` in live mode.

Real email: Mailpit proves the flow, not delivery. Before launch, configure DPW's sender as custom SMTP on the production project and send one reset to a DPW-controlled inbox; confirm it arrives (not spam), the link opens `https://dearpastorswife.org/partner-sign-in.html` and a password can be set.

## Production setup (only after the sandbox run passes)

Production is DPW Giving's existing Supabase project (not Cozy Hub). Everything runs through `.github/workflows/partner-portal-production.yml` from tags; the `dpw-production` environment accepts only `portal-prod-*` tags and holds `SUPABASE_ACCESS_TOKEN` (secret) and `DPW_SUPABASE_REF` (variable). Logs are public, so the script prints only yes/no facts and counts.

1. `portal-prod-inspect-<n>` (read-only): project name (refuses Cozy Hub), existing `dpw_*` tables and columns, Auth user count, sign-up on/off, site URL, return URL allowed, password length, custom SMTP and sender, template style, other providers, functions, `DPW_*` secret names. Read it before deploying: Auth settings are project-wide, so if anything else signs in through this project (staff, the community forum) the project-wide changes in step 3 need a decision.
2. Owner, in the Supabase dashboard (never in source or chat):
   - Edge Functions → Secrets: `DPW_PORTAL_LIVE_KEY` = a restricted **live** Stripe key with Customers: Read, Subscriptions: Write, Invoices: Read and nothing else.
   - Authentication → Emails → SMTP: DPW's sender (host, port, username, password, sender email, sender name "Dear Pastor's Wife").
3. `portal-prod-deploy-<n>`: creates `dpw_partners` and `dpw_changes` only if neither exists (an existing table must already have every needed column and the one-change index, otherwise nothing is applied; nothing is ever dropped or overwritten), deploys the function with JWT checks on, sets the non-secret config (`DPW_PORTAL_ORIGIN`, `DPW_PRODUCTS`, `DPW_AMOUNT_PRODUCTS`) with `DPW_PASSWORD_PORTAL=off`, and adds `https://dearpastorswife.org/partner-sign-in.html` to the redirect allow-list. Only with variable `DPW_AUTH_CHANGES=approved` does it also turn sign-up off, set password length ≥12 and link expiry 1 h; only with `DPW_AUTH_TEMPLATES=approved` does it install the DPW invite/reset templates. The page works with either Supabase's default links or the DPW templates.
   - Live products (read from DPW's payment links): current gifts may be on any of the nine monthly presets or the three older $25 "Friend of the Ministry" products. New amounts go on the preset product for that amount. There is no custom-amount product yet, so partners choose among $25, $50, $75, $100, $250, $500, $750, $1,000 and $2,500 until DPW adds one (`DPW_CUSTOM_PRODUCT`).
   - Automatic tax: 15 of 24 live gifts have it on and no tax has ever been charged. The portal accepts those while the last invoice charged exactly the gift with no tax, and leaves the setting as it is.
4. Partner mappings: staff check each partner in Stripe (one active monthly subscription, the email is theirs), invite the email from Supabase Auth with redirect URL `https://dearpastorswife.org/partner-sign-in.html`, then add the row:
   ```sql
   insert into public.dpw_partners (customer_id, subscription_id, user_id, email, full_name, verified, verified_by, verified_at)
   values ('cus_…', 'sub_…', '<auth user id>', lower('<email>'), '<name>', true, '<staff name>', now());
   ```
   Never map by name or a similar email. Anyone with two customers or subscriptions stays on the private request path until staff tidy the account. No sandbox users or keys ever go into production.
5. Merge the portal with the button still hidden and the page's `data-auth-origin` / `data-public-key` (publishable key) and CSP `connect-src` set to the project origin. `portal-prod-on-<n>`. Verify in a DPW-controlled inbox: invite arrives from DPW's sender, link opens the exact return URL, password setup, reset, sign-in. Signed-in gift view needs that inbox to own a live monthly gift; never bind a real donor for testing and never confirm a change.
6. Show the Partner sign-in button (remove `hidden` in `partnership.html`), merge, and check the live page on a phone and a desktop: button, sign-in page, giving links, private request link.

## Staff review
Uncertain or stuck changes:
```sql
select id, user_id, state, terms->>'subscription' sub, terms->>'requested' cents, created_at
from public.dpw_changes where state in ('applying', 'review') order by created_at;
```
Look up the subscription in Stripe. If its price already shows the requested amount (metadata `dpw_portal_change` = the row id), set the row to `scheduled`. If not, either leave it and contact the partner, or apply the change by hand, then set `scheduled`. Never apply a second change on top.

## Turning self-service off (rollback)
1. Push a tag `portal-prod-off-<n>` (or set `DPW_PASSWORD_PORTAL=off` in Supabase → Edge Functions → Secrets). The function answers 404 at once; signed-in partners see "Couldn't open your partnership… contact DPW privately".
2. Hide the Partner sign-in button again (add `hidden` back in `partnership.html`, or revert the launch commit on `main`). The private request email stays.
3. Leave everything else alone: subscriptions, changes already made (they are ordinary subscription prices that bill at the next renewal), the tables and Auth users. Reverting a confirmed change is a staff decision per partner. Turn it back on with `portal-prod-on-<n>`.
