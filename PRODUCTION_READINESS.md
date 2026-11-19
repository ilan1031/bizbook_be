# BizBooks: production readiness

Honest status as of this review. "Done" means built and covered by an automated test. "Your setup" means it needs
a decision or an account that code can't supply.

## Done in the code

| Area | What the server does |
| --- | --- |
| Who is who | Every API route needs a signed token except a short list of public ones (sign-in, sign-up, invites, health, payment webhook). A test walks every route and fails if another one opens without a token. |
| Sign-in | Passwords hashed with bcrypt cost 12, 8+ characters with all four character kinds, emailed one-time code on every sign-in, device/IP allow-list, 5 wrong passwords lock the name for 15 minutes (also for names that don't exist), sessions end when the password changes or a member is removed. |
| Tokens | Only real session tokens (signed HS256, with a role) work. The half-signed-in token from the code step, reset and invite tokens are refused as sessions. |
| Many businesses, one system | Every request naming an organisation is checked against the signed-in owner. A test signs in as a second business and tries every route under every spelling of the organisation parameter; none shows the first business's data. |
| Permissions | Superadmin grants pages, features, per-person create limits and team roles; every API call is checked against them (default deny). |
| Privacy | Phone, PAN, Aadhaar, bank account and UPI values are masked by the server for team members without the "See full personal & bank details" permission and for every API key. A masked value that comes back in a saved form is dropped, never written. |
| Input | Database operators (`$...`), prototype keys, wrong-format ids and oversized/odd import bodies are refused with a 400. Field formats (GSTIN, PAN, IFSC, email, phone) are validated centrally. |
| Files | Uploads are private: opened only through a 10-minute signed link made for a signed-in person; new file names are 128-bit random; type and size limits on upload. |
| Browser rules | CORS allows only the configured website origins (no localhost in production). API answers carry CSP, nosniff, frame, referrer and no-store headers. The website sets CSP, HSTS and frame headers and removes debug logging from production builds. |
| Scheduled jobs | Run only inside the server, never over HTTP. Each run is claimed in the database, so several servers don't send reminders or invoices twice. |
| Money and books | Double-entry journals, period locks, approvals, credit limits, payroll, GST returns, e-invoice JSON, audit trail of every change, webhooks with signatures. |
| Operations | Server refuses to start in production with weak or missing settings (secret length, database, https website address, proxy, sign-in codes on, strong superadmin password). Graceful shutdown on deploy. Health endpoint. |
| Dependencies | Backend: `npm audit` high/critical cleared except `uuid` inside two libraries (not reachable). Website: Next.js on 16.4.6, jsPDF 4. |

## Needs your setup before real customers

1. **File storage.** Render's disk is wiped on every deploy and restart, so uploaded attachments disappear. Use object
   storage (S3 / Cloudflare R2 / the existing ImageKit account) or a paid Render persistent disk. Nothing else here is as likely to
   cause visible data loss.
2. **Database.** MongoDB Atlas on a paid tier with a replica set (transactions need it), continuous backups with
   point-in-time restore, an IP/network allow-list, and a restore drill you have actually run.
3. **Hosting plan.** The free Render plan sleeps when idle: scheduled jobs (reminders, recurring invoices, deferred revenue)
   then don't run. Use an always-on plan, and one instance until you have watched the job lock work.
4. **Secrets.** Set every variable in `render.yaml` in the host's secret store, rotate `JWT_SECRET` and the superadmin password once
   after first deploy, never reuse local values. Razorpay live keys and the webhook secret.
5. **Email.** A verified sender domain (SPF, DKIM, DMARC) with Brevo or Resend; without it sign-in codes land in spam.
6. **Monitoring.** Error tracking (e.g. Sentry), uptime checks on `/api-health`, alerts on 5xx rate and failed jobs.
7. **Pipeline.** Run `npm test` on every pull request and block merges on failure; keep a staging copy that mirrors production.
8. **Legal.** Privacy policy, terms, consent and data-retention/deletion process for India's DPDP Act; a data-processing record for
   the personal data you hold (names, phones, PAN, bank details).
9. **External review.** An independent penetration test before you take real money or other people's financial data.

## Known limits (not fixed)

- The website keeps the session token in `localStorage`. A successful script injection could read it. The strict CSP limits where it
  could be sent, but the proper fix is an httpOnly cookie with a CSRF token, which touches sign-in on both sides.
- Files uploaded before this change have guessable names, and the signed link checks for a signed-in person, not for the file's owner.
  Fix: record the owning business at upload and check it when making a link.
- The website still depends on `xlsx` (used only to read the user's own import file in their browser) and `immutable` v3 (via the rich-text
  editor); both have advisories with no drop-in fix.
- Masking covers the listed field names; a new field holding personal data must be added to `middleware/maskData.js`.
- The full test suite is long (~13 min) and was observed to stall once in the sign-in-code file under load; each file passes alone.
- Not load tested. Money is held as decimal numbers with paise rounding in the helpers; a financial audit of the posting rules is still advisable.
