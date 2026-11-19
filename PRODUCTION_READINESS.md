# BizBooks: production readiness

Honest status. "Done" means built and covered by an automated test.

## Done in the code

| Area | What the server does |
| --- | --- |
| Who is who | Every API route needs a signed token except a short list of public ones (sign-in, sign-up, invites, health, payment webhook). A test walks every route and fails if another one opens without a token. |
| Sign-in | Passwords hashed with bcrypt cost 12, 8+ characters with all four character kinds, emailed one-time code on every sign-in, device/IP allow-list, 5 wrong passwords lock the name for 15 minutes (also for names that do not exist), sessions end when the password changes or a member is removed. |
| Tokens | Only real session tokens (signed HS256, with a role) work. The half-signed-in token from the code step, reset and invite tokens are refused as sessions. |
| Many businesses, one system | Every request naming an organisation is checked against the signed-in owner. A test signs in as a second business and tries every route under every spelling of the organisation parameter; none shows the first business's data. |
| Permissions | The superadmin grants pages, features, per-person create limits and team roles; every API call is checked against them (default deny). |
| Privacy | Phone, PAN, Aadhaar, bank account and UPI values are masked by the server for team members without the "See full personal & bank details" permission and for every API key. A masked value that comes back in a saved form is dropped, never written. Users can download their data and file correction/erasure requests (Settings > Your data). |
| Input | Database operators (`$...`), prototype keys, wrong-format ids and oversized or odd import bodies are refused with a 400. Field formats (GSTIN, PAN, IFSC, email, phone) are validated centrally. |
| Files | Uploads go to ImageKit as private files (disk copy removed). Opened only through a 10-minute signed link made for the business that uploaded the file (or the superadmin). Type and size limits on upload; new names are 128-bit random. |
| Browser rules | CORS allows only the configured website origins (no localhost in production). API answers carry CSP, nosniff, frame, referrer and no-store headers. The website sets CSP, HSTS and frame headers and removes debug logging from production builds. |
| Scheduled jobs | Run only inside the server, never over HTTP. Each run is claimed in the database, so several servers do not send reminders or invoices twice. A failed job raises an alert. |
| Money and books | Double-entry journals, period locks, approvals, credit limits, payroll, GST returns, e-invoice JSON, audit trail of every change, signed webhooks. |
| Operations | The server refuses to start in production with weak or missing settings. Graceful shutdown on deploy. Health endpoint. Error, failed-job and crash alerts to a chat webhook. CI on every pull request. |
| Legal | Terms of Service and Privacy Policy pages, links at sign-up and in the footer, "Powered by Abielan Tech" (www.abielan.in) on every page, `COMPLIANCE.md`. |
| Dependencies | Production audit: website 0 vulnerabilities; API has only a moderate `uuid` advisory inside two libraries, not reachable. |

## Set up for your situation (free Render, Atlas, ImageKit, one verified email sender, no Razorpay)

- **Files:** set the three `IMAGEKIT_*` variables. If ImageKit is down, a new file stays on disk and is still served.
- **Database:** MongoDB Atlas (any Atlas cluster is a replica set, which transactions need). The free M0 tier has no backups: schedule your own export, or move to a
  tier with continuous backup before holding customers' books.
- **Free Render:** the service sleeps after about 15 idle minutes, and the daily jobs do not run while it sleeps. `.github/workflows/keepalive.yml` pings
  `/api-health` every 10 minutes (set the repository variable `API_URL`). GitHub's scheduler is best-effort, so reminders and recurring entries can still be late,
  and the first request after a long sleep is slow. Use one instance only.
- **Email:** the verified single sender works (`BREVO_API_KEY` and `EMAIL_FROM_ADDRESS`). Without a verified domain, sign-in codes can land in spam; tell new users to check it.
- **Secrets:** run `node scripts/generate-secrets.js` and paste the values into Render's environment (never into git or chat). Set the rest from your own accounts.
- **Payments:** Razorpay is not configured, so payment links report that they are unavailable. Nothing needs setting.
- **Monitoring:** set `ALERT_WEBHOOK_URL` to a Slack, Discord or Teams incoming webhook. Add an external uptime monitor on `/api-health` as well.
- **Pipeline:** `.github/workflows/ci.yml` in both repositories runs the audit, types, build and tests on every pull request and on `bizbooks_uat`.
  Turn on branch protection so a failing run blocks the merge.
- **Compliance:** have counsel review the Terms and Privacy texts and fill in the registered name and address and a real grievance email (`NEXT_PUBLIC_SUPPORT_EMAIL`).

## Still needs you
1. Counsel review of the legal texts; a real grievance email.
2. An independent penetration test before taking other people's money or tax data.
3. A database restore drill, and a paid always-on host when the daily jobs matter.

## Known limits
- The website keeps the session token in `localStorage`. A stolen token is also refused from another network (devices are IP-approved), and the strict CSP limits
  where script could send it, but a cookie session would be stronger. That needs the website and API on one registrable domain (for example app.example.in and
  api.example.in); across separate hosts (Vercel and Render) browsers increasingly block such cookies, so it was not switched.
- Old `.xls` files can no longer be imported (save as `.xlsx` or CSV): the vulnerable `xlsx` package was removed.
- Masking covers the listed field names; add any new personal-data field to `middleware/maskData.js`.
- Not load tested. The PDF libraries (jsPDF, html2pdf.js) were upgraded for security fixes and PDF downloads have not been checked in a browser.
- The full suite takes about 13 minutes. When the machine is busy, setup steps can time out waiting for the database; every file passes on its own and CI runs on a clean machine.
