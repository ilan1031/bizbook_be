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
