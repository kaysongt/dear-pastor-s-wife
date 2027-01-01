# Beyond Leadership RSVP

## Live flow

The unlisted page is `/lagos/`. It embeds the published Google Form and provides a direct-form fallback link. Guests enter first name, last name, email and phone. All four questions are required. Email uses email-format validation; phone is a short-answer string so Nigerian local numbers, leading zeroes and international prefixes are preserved.

The Google Form writes directly to the **Event RSVPs** tab in the private **DPW Master Contacts** Google Sheet. The separate **Partners** tab contains the 21 distinct contacts whose monthly gifts are marked confirmed in the US Partner Breakfast source log. That dated source status is not a claim that a subscription is still active today. Marketing permission remains unrecorded unless DPW supplies consent evidence.

The spreadsheet is restricted to the operating accounts and DPW's nominated administrator. Do not put contact data, source exports, spreadsheet sharing links, credentials or WhatsApp screenshots in this public repository.

## Guest experience

- Beyond Leadership: 10–11 March 2027, Lakowe Lakes & Golf Estate, Lagos.
- No Google account is required. The form is open to anyone with its direct link.
- No price, package selection or checkout is offered. DPW will email details when ready.
- Only the four requested contact questions are collected; no automatic marketing signup or response email is enabled.
- Google's saved-response confirmation is the success signal. The parent page does not infer success from an iframe load, redirect, timeout or opaque request.
- The page is omitted from public menus and sitemaps and has `noindex,nofollow,noarchive`. Unlisted does not mean access-controlled: someone with the link can forward it.
- Response summaries are not shared with respondents. The public form does not expose the private master list.

## Operations

Keep the form linked to the existing master workbook. Renaming the response tab does not change the destination. The spreadsheet timezone is Africa/Lagos (WAT); historical breakfast timestamps remain labelled CT.

The existing Apps Script/Turnstile draft has been replaced by native Google Forms storage. No Apps Script deployment, custom CORS proxy, CAPTCHA secret or client-side POST is required for this release.

The form is currently administered by Cozy Digital's Google account, with DPW staff access to the private master workbook. A later ownership transfer can be coordinated with DPW without changing the guest-facing `/lagos/` URL.

Do not add a price or send package/payment messages until DPW approves the package. Existing one-time gifts and pending payments remain in the original breakfast financial log and are not promoted to active monthly partners.

## Verification on 1 January 2027

- Confirmed four required short-answer questions, email validation, sign-in limit off, response-summary sharing off and no automatic email.
- A clearly labelled setup submission reached the correct workbook with all four values intact, including the local Nigerian phone's leading zero.
- Removed that setup row from **Event RSVPs** after checking it. Google Forms retains the labelled QA response in its response history, so its initial response counter includes one setup test.
- Verified the partner import against the source, including 21 distinct receipt-email identities. No historical Nigeria attendee list was fabricated.

Run the local page contract check with `node tests/lagos-rsvp.cjs`. Live Google Form settings and the private response destination require separate checks in Google Forms/Sheets whenever the form changes.
