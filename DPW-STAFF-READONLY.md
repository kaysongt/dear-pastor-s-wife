# DPW staff pilot (off by default)

This separate route and function do not change the partner portal or Stripe. The sole output is the count of verified partner records, not paid memberships or balance data. No credentials, memberships, invites, roles or account grants are made by this branch.

For a later approved release, deploy the `dpw-staff` Edge Function with gateway JWT verification enabled (in addition to its live Auth check). Confirm the DPW-owned project and existing partner table, configure the public project origin/key on the staff page, and provision separate approved Auth identities. Grant both the server-managed `app_metadata.dpw_role=staff` and the specific Auth UUID in `DPW_STAFF_USER_IDS`; never reuse or modify a donor's account. Keep `DPW_STAFF_READONLY` off until approved. Revoke immediately by removing the UUID or disabling the route. Do not place any server credential in frontend assets.

Before rollout run `node --test tests/dpw-staff-auth.test.mjs` and verify in sandbox that anonymous visitors and partners cannot get the aggregate, staff cannot use the partner portal, and staff sign-out clears the screen. Verify production serves the canonical origin and the staff endpoint allows only that origin. Do not reuse the old pilot's contact or payment tables for this release.
