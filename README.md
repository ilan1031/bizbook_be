# BizBooks API

Express + MongoDB backend for BizBooks.

## Run locally

```bash
npm install
cp .env.example .env   # then fill in DB_Coll, JWT_SECRET, SUPERADMIN_*
npm run dev            # auto-restarts on changes; `npm start` for production
```

The API listens on `PORT` (default 4000). `GET /api-health` reports server and database status.

## Access control

- **Superadmin.** The account in `SUPERADMIN_EMAIL` is created (or promoted) on startup. It can always sign in and manages everyone else under **Users & Access** in the app.
- **Sign-up needs approval.** New accounts start as *pending* and can't sign in until the superadmin activates them. Inactive accounts are refused too, including any sessions that are already open.
- **Pages and actions.** A user sees nothing until the superadmin switches pages on, each with view / create / edit / delete, plus **convert** on quotes, sales orders and delivery challans. Import, Classic (voucher) view, the AI assistant and the **Customer Portal** are pages too: with the portal off, that user's customers can't sign in to it. Portal sign-ins can only reach the portal's own endpoints (its quotes, the token check and their own contact record). The same permissions are enforced on every API call (`helpers/rbac.js`, `middleware/userMiddleware.js`).
- **Device (IP) limit.** Each user may sign in from up to `ip_limit` IP addresses (default 2). The sign-up IP is the first one. A new IP within the limit is added on sign-in (after the emailed code). Beyond the limit, sign-in is refused until the superadmin removes an old IP.
- **Sign-in codes by email.** With `LOGIN_OTP_ENABLED=true`, every sign-in (the superadmin's included) needs a 6-digit code emailed to the user. Set `LOGIN_OTP_MODE=new_device` to ask only from a new IP. In production, codes need `EMAIL_USER` / `EMAIL_PASS`; without them codes are off rather than locking anyone out. Locally, without them, emails are printed in the server log.
- **Account emails.** Every sign-up emails the superadmin (with a link to Users & Access), and activating a pending user emails them that they're approved. Same mailbox settings.
- **Gmail setup.** In the Google account you'll send from: turn on 2-Step Verification, open https://myaccount.google.com/apppasswords, create an app password (any name, e.g. BizBooks), and put the 16 letters in `EMAIL_PASS` with the address in `EMAIL_USER`. Check it with `node scripts/test-email.js you@example.com` or **Send test email** under Users & Access.

## Top bar and imports

- **Search** (`GET /api/v1/user/search?organization_id=&q=`) looks through customers, vendors, items and every document type, but only on pages the user may view.
- **Notifications** (`GET /api/v1/user/notifications?organization_id=`) are worked out from the books each time: overdue invoices and bills, bills due within 7 days, unsent drafts, unapplied credits, and pending sign-ups for the superadmin. Nothing is stored; the browser remembers what was read.
- **Profile** (`GET/PATCH /api/v1/user/profile`, `POST /api/v1/user/change-password`). Profile photos and organization logos are stored as validated image data in MongoDB; the profile page previews both before saving.
- **Imports** of customers, vendors and items (`POST /api/v1/import/customers|vendors|items?org_id=`, rows already mapped by the import screen). Names that already exist are skipped. Each needs create on that page.
- **Customer portal.** It is part of the web app at `/portal` (sign-in at `/portal/<organisation id>/login`, invitation links at `/portal/create-password`). Invite emails use `FRONTEND_URL`, or `PORTAL_URL` if the portal is served from another host (also allowed by CORS). Its sign-in page reads the organisation name without a token.

## AI assistants

Claude, ChatGPT and Gemini can create draft invoices, quotes, orders and bills over MCP at `/mcp`, after the person signs in and allows it. Setup, how to connect and limits: [docs/ai-assistants.md](docs/ai-assistants.md).

## Tests

```bash
TEST_DB_URL="mongodb://127.0.0.1:27017/bizbooks_test?replicaSet=rs0" npm test
```

The tests drop and recreate their own databases (`bizbooks_test`, `bizbooks_test_ledger`), so never point `TEST_DB_URL` at real data. Bills use transactions, so MongoDB must run as a replica set. `tests/integration/ledger.test.js` runs a full bookkeeping cycle and checks that every journal balances and that the P&L, balance sheet and dashboard agree.

## Books: what counts

Every invoice, bill, payment, expense and manual journal posts a journal. A journal's `posting_status` follows its document: journals of **draft** or **void** invoices and bills, and of online (Razorpay) payments not yet captured, are kept but left out of every report until the document is posted.

**Credit notes and vendor credits** (`/api/v1/credit-notes`, `/api/v1/vendor-credits`) post a journal when raised:
- A credit note debits the line accounts (Sales by default) and credits Accounts Receivable.
- A vendor credit debits Accounts Payable and credits the line accounts (COGS by default).

Applying a credit to an invoice or bill lowers both balances and posts no journal. A refund posts against a cash or bank account. A credit can be edited, voided or deleted only until it has been applied or refunded.

For data created before this rule, run once:

```bash
node scripts/backfill-posting-status.js           # dry run: lists what would change
node scripts/backfill-posting-status.js --apply   # writes it
```

## Deploy on Render

1. **Create the service.** New → Blueprint, pick this repo; `render.yaml` sets up the web service. Or create a Web Service by hand: build `npm install`, start `npm start`.
2. **Fill in the environment variables** Render asks for:
   - `DB_Coll`: the Atlas connection string.
   - `FRONTEND_URL`: your Vercel URL, without a trailing slash.
   - `SUPERADMIN_EMAIL` and `SUPERADMIN_PASSWORD`.
   - Any integrations you use.

   `TRUST_PROXY=1` is already set; it's required for correct client IPs behind Render's proxy (the API also assumes 1 hop whenever it runs on Render).
   - `FRONTEND_URL` may list several origins separated by commas, and an entry may use `*` for one hostname part, e.g. `https://my-app.vercel.app,https://*.vercel.app` to allow Vercel preview URLs. A blocked origin is named once in the log.
   - **Email.** Render's free plan blocks SMTP ports 25, 465 and 587, so Gmail can't connect from there (sign-in codes fail with "Connection timeout"). Use an HTTPS provider: set `BREVO_API_KEY` (free: 300 emails a day, a sender verified under Senders & IP) or `RESEND_API_KEY`, and `EMAIL_FROM_ADDRESS` (the verified sender). `EMAIL_USER` / `EMAIL_PASS` (Gmail) work on a paid plan. Check it with **Send test email** under Users & Access.
3. **Allow Render to reach the database.** In Atlas → Network Access, allow Render's outbound IPs, or `0.0.0.0/0`.

Uploaded files are stored on local disk (`uploads/`), which is temporary on Render. Use a persistent disk or move uploads to ImageKit for production.

--------->

MongoDB is up; the backend and frontend aren’t. Starting both.

Starting frontend dev server on port 3000
cd /e/gitFiles/Ongoing/bizbooks-backend && DB_Coll="mongodb://127.0.0.1:27018/bizbooks_qa?replicaSet=rs0" node ./bin/www
Command running in background with ID: bs10d4ptq. Output is being written to: C:\Users\ABI\AppData\Local\Temp\claude\E--gitFiles-Ongoing\6c5195ff-eef1-4030-9b25-31bc73a8a73d\tasks\bs10d4ptq.output. You will be notified when it completes — do not poll that file or sleep while waiting. Read the file only if the user asks for progress, or if you need a line it prints before you can go on, such as a server's ready line or port.
Session cwd remains E:\gitFiles\Ongoing; directory changes made by the backgrounded command do not apply to subsequent commands.
for i in $(seq 1 30); do b=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:4000/api-health); f=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/organisation/login); [ "$b" = 200 ] && [ "$f" = 200 ] && break; sleep 2; done; echo "backend $b frontend $f"
backend 503 frontend 200
The backend health check says 503, so checking its log.

Rechecked backend health and log
The running mongod isn’t the replica set on port 27018. Starting it.

Starting local MongoDB replica set on 27018
MongoDB is up now, but the backend gave up connecting earlier. Restarting it.

Restarting backend now that MongoDB is up
The project is running locally.

Frontend: http://localhost:3000
Backend API: http://localhost:4000. It reports connected to MongoDB.
Database: a local MongoDB replica set on port 27018, using the bizbooks_qa database.
Sign in at http://localhost:3000/organisation/login as the superadmin, abielanabielan@gmail.com. The sign-in code goes to that mailbox.

The customer portal is at http://localhost:3000/portal.

The full frontend lint and a production build had not finished when the last session ended, and I haven’t pushed either repo. The backend changes are committed locally (6ab4da3). I’ll run lint and the build next. I’ll push both repos to bizbooks_uat once they pass, unless you want to check the app first.

---------->