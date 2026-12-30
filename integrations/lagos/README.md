# Beyond Leadership RSVP | review only

Planned direct invitation path `/lagos/`. No navigation changes, analytics, checkout, reservation of a room, marketing opt-in, list import or outgoing email. The supplied graphic and voice notes stay out of the public repository. The page uses the site's brand mark and the invitation's colours and details. Confirm the contact address and artwork with DPW.

## Review locally

Use Node 24, playwright-core 1.66.1 and installed Edge (or set RSVP_BROWSER to chrome). Install the dependency outside the site and set NODE_PATH to its node_modules folder. Run `node tests/lagos-rsvp.cjs` from the root. Set RSVP_PREVIEW to an existing local directory for screenshots. The test intercepts all page requests and runs Code.gs against in-memory fixtures. For the closed state serve the repository with `python -m http.server 4173 --bind 127.0.0.1` and open http://127.0.0.1:4173/lagos/.

## Before release

1. Confirm the restricted DPW Workspace owner, approved reviewers, retention/deletion period and a separate test workbook. Keep the gift log and donor contacts separate. Use a private standalone Apps Script project with the advanced Google Sheets service enabled. Do not put keys or workbook identifiers in this repository.
2. Set script properties MASTER_SHEET_ID (isolated workbook first), TURNSTILE_SECRET and LAGOS_ENABLED=no. Run prepareEmptyTab_ manually only on an approved destination without an Event RSVPs tab. Review the schema before reuse. Restrict edits to the writer, use filter views for staff and keep the table contiguous. Do not sort or edit records during intake. The script serializes writes within one project. One row per event and normalized email. Exact retries succeed. Changed details or a shared email require private staff follow-up via Contact DPW.
3. Confirm a dedicated Turnstile widget restricted to the approved hostname. Obtain explicit permission before exposing any handler. Test in isolation under an approved host and use a separate test-only hostname allowlist if needed. The web app needs to execute as the designated owner, expose only POST for intake and never share the Sheet. Check the deployment's anonymous access policy, rate limits, quotas, abuse controls, browser redirect and readable CORS response. Do not use opaque submission as success. The client and server switches are independent. Use only the approved Apps Script exec URL and public sitekey on the page, and set LAGOS_ENABLED=yes only for an approved test or release.
4. With synthetic data verify the four fields, literal phone and formula-like text, duplicate retries, failed challenge, conflicting details, disabled state, private permissions and exact saved row. Check keyboard, phone and desktop with the real widget. Keep the page closed until these pass and DPW approves release. No production tests, mail or rollout in this draft.
5. Filter Event ID = lagos-2027 to prepare the later retreat package follow-up. Event city and country describe the retreat only. Do not infer a guest's residence, enroll anyone in marketing or bypass suppression. Future invitations require independently recorded permission.

## Partner records

An authorised owner can run `preparePartnersTab_` separately while intake is off. This creates headers only. All workbook viewers can see every tab. Confirm the same readers are authorised for both lists before using a shared file. Otherwise keep partners in a separate restricted workbook. The public handler writes only to Event RSVPs.

Use verified partner records from the US breakfast as a starting point after access and import approval. Attendance or a one-time gift alone does not establish partnership. Leave unknown locations and permission blank. Do not infer marketing permission, copy donation details, or reconstruct missing attendance lists. An event RSVP permits follow-up for that event only.

## Stop intake

Set LAGOS_ENABLED=no and remove the public endpoint and sitekey from the page. Disable the dedicated web app deployment if needed. Preserve approved records according to DPW's retention policy. No giving or other event paths depend on this integration.
