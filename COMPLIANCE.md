# Compliance record (India: DPDP Act 2023, IT Act, GST and accounting record rules)

This is an engineering record of what the system does with personal data, kept so the operator can answer
questions and a lawyer can review the policies. It is not legal advice. Have the Terms and Privacy Policy
(`/legal/terms` and `/legal/privacy` on the website) reviewed by counsel, and fill in the operator's registered name and
address, the grievance contact (`NEXT_PUBLIC_SUPPORT_EMAIL`) and the governing court before launch.

## Who is who
- **Data fiduciary** for account holders' own data: Abielan Tech (operator of BizBooks).
- **Data processor** for what an organisation enters about its customers, vendors and employees: the organisation is the
  fiduciary; BizBooks processes it on its instruction.

## Personal data held
| Data | Where | Why | Who sees it | Protection |
| --- | --- | --- | --- | --- |
| Name/company, email, mobile, password hash | `users` | sign-in, contact | the person; superadmin | bcrypt cost 12, one-time sign-in code, lockout |
| Customer/vendor/employee contact and bank details, PAN, GSTIN | business collections | bookkeeping, invoices, payroll | the owning organisation and its team within permissions | server-side masking for roles without "See full personal & bank details" and for API keys; per-organisation isolation tested on every route |
| Attached documents | ImageKit (private files) | supporting records | owning organisation only | private storage, 10-minute signed links, owner check |
| Free invoice account: email, password hash, terms acceptance time, last sign-in | `freeinvoiceaccounts` | the free invoice generator (`/free-invoice`), separate from BizBooks users | the person only (own token, role `free_invoice`) | bcrypt cost 12, lockout, rate limits, token refused by the main API |
| Free invoice data (party details, GSTIN/PAN, bank details, logo, signature, lines) | `freeinvoices` | the person's own invoices | the person only; every query is limited to the token's account | server-side validation, HTML stripped, logo/signature as private data URLs, never logged |
| Used-email registry: keyed hash (HMAC-SHA256) of the normalised email and a count of free invoices used | `freeinvoiceregistry` | stops erased accounts from getting the 3 free invoices again (abuse prevention) | nobody; no API returns it | no readable address stored; keyed with `FREE_INVOICE_EMAIL_KEY` |
| Sign-in devices, IPs, times; audit trail | `users`, audit collections | security, accountability | the person; superadmin | superadmin access is logged |

## Processors
MongoDB Atlas (database), ImageKit (files), Brevo or Resend (email), Render (hosting), GitHub (code and CI; no customer data).

## Rights handling (built)
- Access and portability: **Settings > Your data** downloads everything under the account as JSON (`GET /api/v1/privacy/export`).
- Correction, erasure, consent withdrawal: requests from the same page (`POST /api/v1/privacy/requests`) create a record with a
  30-day due date; the superadmin answers them (`/api/v1/admin/privacy-requests`). Erasure itself is carried out by the operator by hand
  and recorded in the reply; records that tax or accounting law requires are kept for the statutory period, then deleted.
- Consent: acceptance of the Terms and Privacy Policy is required at sign-up (`agreeToTerms`).
- Grievance: reply within 7 days, resolve within 30 days; escalation to the Data Protection Board of India.

## Free invoice generator (`/free-invoice`)
- Free accounts need only an email, a password and acceptance of the Terms and Privacy Policy (recorded with a time). They have no organisation and cannot reach any BizBooks page or API (separate token role, refused by `middleware/userMiddleware.js`).
- Limit: 3 free invoices per email address (counted when an invoice is first downloaded, enforced on the server). The count lives in the used-email registry.
- **Retention:** account and invoices are kept while the account is in use and removed on request (the page tells people to write to the support address; the operator runs `node scripts/freeInvoiceErase.js <email>`, within 30 days) or after 12 months without sign-in (`node scripts/freeInvoiceErase.js --inactive-months 12 --apply`, run by the operator). The registry row is **kept** after removal, for abuse prevention only (legitimate use); it holds no readable email. Set `FREE_INVOICE_EMAIL_KEY` in production and never change it.
- Access and portability: signed-in people can download their data (`GET /api/v1/free-invoice/me/export`). There is no self-service account deletion by design.
- The browser keeps a draft in `localStorage` until the person signs in; the PDF is made in the browser.

## AI assistants (MCP)

- Off by default per account; the person allows each app for one organisation on a consent page, and can disconnect it at any time.
- What an app reads (names, addresses, document lines, amounts) goes to the company that runs the assistant, under the person's own agreement with it. Masking applies as on the website.
- Stored: app name, who allowed it, when, last use, and hashed tokens. Documents made this way are marked in the audit trail.
- The public privacy page describes this (section "Connecting AI assistants", approved by the owner, 18 December 2026).

## Breach response (operator procedure)
1. An alert arrives (the error and failed-job channel, host or database alerts, or a user report).
2. Contain: rotate `JWT_SECRET` (signs everyone out), revoke API keys, disable affected accounts, block the source.
3. Assess what personal data was affected using the audit trail and the superadmin access log.
4. Notify affected people and the Data Protection Board as the law requires, without undue delay, and keep a written record.
5. Fix the cause, add a test, and note it in the change log.

## Retention
Accounts and records: while active, then as the law requires. Failed-sign-in counters and scheduled-job claims expire on their own (15 minutes, 7 days).
Server logs hold no tokens or request bodies (tokens in addresses are redacted).

## Review checklist (every release)
`npm audit --omit=dev` free of critical issues; the route sweep test passing; any new personal-data field added to `middleware/maskData.js`;
policy text updated if a new processor or purpose is added.
