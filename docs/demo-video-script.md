# BizBooks demo video — shot list and narration

A complete feature tour of BizBooks, in the order a new user meets it. Nothing
superadmin. The narration is written to be read, not written. Target 10–12
minutes, 16:9, no music, no sound effects, one clear human voice.

## Recording brief (please follow)

- **Frame.** 1920×1080, 16:9, full desktop browser at 100% zoom. Hide other
  tabs, bookmark bars, notifications and the OS clock. No cursor trails.
- **Mic and room.**
  - Dynamic or cardioid condenser mic, 10–15 cm from the mouth, pop filter.
  - Quiet room, soft furnishings; no fan, air conditioner or phone in the
    room; mobile on silent, not vibrate.
  - Record a 3-second silent tail at the start of each take for noise sampling.
  - 48 kHz, 24-bit WAV, mono.
- **After recording.** In Audacity or similar:
  1) Noise Reduction from the silent tail (12 dB, sensitivity 6, smoothing 3).
  2) High-pass filter at 80 Hz (cuts rumble).
  3) Compressor (ratio 2.5:1, threshold −18 dB, attack 20 ms, release 150 ms).
  4) Loudness to −16 LUFS, true peak −1.5 dBTP.
  5) Export WAV, then AAC 192 kbps for the video.
- **Mix.** Voice only. No background music. No whooshes or clicks. The only
  audio in the final file is the narrator.
- **Pacing.** Read each caption at an unhurried pace. 2 seconds between scenes;
  3 seconds on a summary beat. The on-screen action should finish a half-second
  before the narration for the scene ends.
- **Captions.** Burn in on-screen subtitles in a plain sans-serif at the bottom,
  with a thin dark strip, so the video is usable on mute too.

## Setup before recording

A clean demo organisation with sensible seed data:

1. Create a business user **Priya at Lakshmi Traders** (new account), approved,
   with a full role (every page, every action) so the tour shows what the app
   can do, not what one narrow role can.
2. Import or hand-add:
   - 2 customers (one GST registered, one not), 2 vendors, 6 items (3 goods,
     3 services), 3 bank/cash accounts.
   - 1 open quote, 2 sent invoices (one partially paid), 1 bill in draft, 1
     expense from last month.
   - An existing payment, so the dashboard isn't zero.
3. Switch on Customer Portal for one of the customers so scene 24 has
   something to show.
4. Settings → App Tour: leave the first-login popup on; replay it for the
   opening shot.

## Scenes

Each scene lists: on-screen action, timing, and the voiceover line to read.

### Scene 1 — Opening (0:00–0:12)

**Show.** Sign-in page at `/organisation/login`. A clean fill of the email and
password, then click Sign in. (Trim the sign-in-code dialog in post if it
appears; the demo is about the product, not the security.)

**Say.** "This is BizBooks, an accounting and business-management app for small
Indian businesses. Let's walk through what you can do with it."

### Scene 2 — The first-time tour (0:12–0:30)

**Show.** The welcome dialog pops up. Advance through two slides, then dismiss.

**Say.** "The first time you sign in, a short tour shows you around. You can
replay it any time from the book icon in the top bar."

### Scene 3 — Dashboard (0:30–0:50)

**Show.** `/home`. Hover the money-in, money-out and overdue cards. Hover the
cash-flow chart.

**Say.** "Your home screen: today's cash in, cash out, who owes you, what you
owe. The chart is the last six months at a glance. Every card is a link to the
list behind it."

### Scene 4 — Items (0:50–1:10)

**Show.** `/items`. The list, then open one item: price, GST rate, HSN or SAC.

**Say.** "Items are what you sell or buy. Each one holds the price, the GST
rate and the HSN or SAC code, so every invoice gets them right without typing."

### Scene 5 — Customers (1:10–1:30)

**Show.** `/sales/customer`. Open one customer. The running balance; the
Statements, Credit limit and Portal buttons.

**Say.** "Customers have everything in one place: their GSTIN, contact details,
running balance, and from here you can send a statement, set a credit limit,
or invite them to the customer portal."

### Scene 6 — Quotes (1:30–1:55)

**Show.** `/sales/quotes`. Open an existing quote in the preview. Click
"Convert to invoice", pick Invoice, land on the draft.

**Say.** "Send a quote. When the customer accepts, one click turns it into a
sales order, delivery challan or invoice. The item lines, tax and discounts
carry across."

### Scene 7 — Invoices (1:55–2:30)

**Show.** `/sales/invoices`. Create one from scratch: pick the customer, add
two item lines, show GST calculated automatically, add notes, Save as Sent.

**Say.** "An invoice: pick the customer, add the lines, and the taxes work
themselves out. You can email it from here, print it, or attach a Razorpay
payment link so the customer can pay from the PDF." (Omit the Razorpay line
if payment links aren't wired on the demo account.)

### Scene 8 — Recurring invoices (2:30–2:45)

**Show.** `/sales/recurringInvoice`. Open one. The repeat schedule, next run date.

**Say.** "For the customers you bill every month, set up a recurring invoice
once and the app raises it on the right day."

### Scene 9 — Payments received (2:45–3:00)

**Show.** `/sales/paymentsReceived`. Create one: pick the invoice, amount and
the bank account. Save.

**Say.** "Record what's come in. Point it at an invoice and the balance clears
on the dashboard too."

### Scene 10 — Credit notes (3:00–3:15)

**Show.** `/sales/creditNotes`. Open one, apply it to an invoice.

**Say.** "A credit note handles a return or an adjustment. Apply it to an
invoice to clear the amount, or refund it."

### Scene 11 — Statements, reminders and credit limits (3:15–3:40)

**Show.** `/sales/statements` (customer tab, send one), `/sales/reminders`,
`/sales/creditlimits`.

**Say.** "Statements for a customer at any date. Payment reminders can go out
automatically on due dates you set. And a credit limit per customer stops you
from sending another invoice when they're already over."

### Scene 12 — Vendors and bills (3:40–4:10)

**Show.** `/purchase/vendor`, open a vendor. Then `/purchase/bills`, open a
draft bill, mark it Open.

**Say.** "The purchase side mirrors sales. Vendors here. Bills are what you
owe them. Open a draft and it's in your books; its payments land on the same
dashboard."

### Scene 13 — Expenses and receipt capture (4:10–4:35)

**Show.** `/purchase/expense`. Open one with its scanned receipt attached.
Then `/purchase/receipts`, show the capture screen and an uploaded image with
the amount, date and GSTIN picked out.

**Say.** "Day-to-day spending: fuel, internet, office rent. Snap a photo of
the receipt, the app reads the amount, the date and the vendor's GSTIN for
you, and it becomes an expense."

### Scene 14 — Expense claims (4:35–4:55)

**Show.** `/purchase/expenseclaims`. A staff claim submitted, approve it with a
click, then pay it from a bank account.

**Say.** "When a team member spends their own money, they file a claim. An
approver signs off, and a payment from any bank account settles it."

### Scene 15 — Purchase orders (4:55–5:10)

**Show.** `/purchase/purchaseorder`. Open a PO, convert it to a bill.

**Say.** "Purchase orders go to a supplier before the stock arrives. When the
bill comes, one click copies the lines across."

### Scene 16 — Inventory: stock summary and warehouses (5:10–5:40)

**Show.** `/inventory`, then `/inventory/warehouses`, then
`/inventory/transfers`. A short transfer between two warehouses.

**Say.** "Live stock levels, by warehouse. Move items between warehouses, and
the books follow. Batch and serial tracking are here if you need them."

### Scene 17 — Reorder planning, landed cost, manufacturing (5:40–6:10)

**Show.** `/inventory/reorder` (items under their reorder point),
`/inventory/landedcost` (one example), `/inventory/manufacturing` (a BOM, then
a build).

**Say.** "Reorder planning tells you what to buy. Landed cost spreads the
freight and duty into the item's cost. And if you assemble things to sell,
build them from a bill of materials; the parts come out of stock and the
finished item goes in, in the right amounts."

### Scene 18 — Banking and rules (6:10–6:40)

**Show.** `/banking`. Import a short statement (or pick a transaction), match
it to an invoice, categorise one as an expense. Then `/banking/rules`, show a
rule that auto-matches a recurring transaction. End with `/banking/cheques`.

**Say.** "Import a bank statement and match each line to an invoice, a bill or
a category. Rules handle the repeat ones so next month takes a minute instead
of an hour. Post-dated cheques are tracked here too, ready to deposit on the
date you set."

### Scene 19 — Accountant: chart of accounts, journals, period lock (6:40–7:15)

**Show.** `/accountant/chartOfAccounts`, then `/accountant/journals` (create a
manual journal), then `/accountant/recurringjournals`, then
`/accountant/periodlock` (lock last month).

**Say.** "The books themselves. The chart of accounts, manual journals for
anything that doesn't fit a form, recurring journals for monthly entries like
rent, and a period lock to keep last month from being edited once you've filed
returns."

### Scene 20 — Deferred revenue, retainers, cost centres, approvals (7:15–7:55)

**Show.** `/accountant/deferredrevenue` (a 12-month schedule), then
`/sales/retainers` (one retainer applied to an invoice), then
`/accountant/costcentres` (a profit report by cost centre), then `/approvals`
(settings and one request).

**Say.** "For a yearly contract, a deferred revenue schedule recognises a
share each month. Retainers hold a customer's advance until you earn it. Cost
centres split profit by branch or project. And approvals hold a big invoice,
bill or purchase order until the right person signs off."

### Scene 21 — Payroll, time and projects (7:55–8:25)

**Show.** `/payroll` (a monthly run with PF, ESI and PT), then `/time/projects`
(one project, its billable time), then mark time billed against an invoice.

**Say.** "Payroll runs month by month with PF, ESI and professional tax. Time
tracking records the hours your team work on a project; when you invoice the
customer, those hours become line items you can't accidentally bill twice."

### Scene 22 — Reports (8:25–9:05)

**Show.** Open each briefly: `/reports/profitandloss`, `/reports/balancesheet`,
`/reports/trialbalance`, `/reports/generalledger`, `/reports/agedreceivables`,
`/reports/cashflow`, `/reports/gstreturns`, `/reports/inventoryvaluation`,
`/reports/consolidated`.

**Say.** "Reports: profit and loss, balance sheet, trial balance, general
ledger, aged receivables and payables, cash flow, GST returns ready for the
portal, inventory valuation, and a summary across every organisation you run
in one view."

### Scene 23 — E-invoice and e-way bills (9:05–9:25)

**Show.** `/sales/einvoice` (one B2B invoice, generate the JSON), then
`/sales/ewaybills` (one e-way bill form).

**Say.** "For B2B invoices over the GST threshold, generate the e-invoice JSON
in the IRP format. E-way bills are prepared the same way, ready to upload."

### Scene 24 — Customer portal (9:25–9:55)

**Show.** Invite a customer from `/sales/customer`. Open the invite in a new
tab, sign in to the portal, show `/portal/home`, `/portal/quotes` and one
quote's view with Accept and Decline buttons.

**Say.** "Your customers have their own sign-in: a portal where they see the
quotes, invoices and statements you've shared, accept a quote with one click,
and download their own copies."

### Scene 25 — Imports, custom fields, templates, API keys, webhooks (9:55–10:30)

**Show.** `/import-files` with a short CSV preview, `/settings/customfields`
(one field added to invoices), `/settings/templates` (switch the invoice
template), `/settings/apikeys` (an API key created, show it is read-only),
`/settings/webhooks` (a webhook endpoint).

**Say.** "Bring your old data in from a spreadsheet. Add your own fields to
any document. Change the look of your invoice with a template. Share your
books with another tool through a read-only API key, or let that tool listen
to changes with a signed webhook."

### Scene 26 — AI assistant and the top-bar shortcuts (10:30–10:50)

**Show.** `/bot`, ask one plain-English question ("what was my profit last
month?"), then back to the navbar and the Quick Create + menu and the global
search.

**Say.** "An assistant that answers questions about your books in plain
English. The plus-menu creates anything in a hurry, and search finds any
customer, invoice or item from any screen."

### Scene 27 — Settings, organisation details and your profile (10:50–11:10)

**Show.** `/settings/organisation` (the fields that print on every document),
`/profile` (name, mobile, country, state, photo, password, email).

**Say.** "Your business details print at the top of every invoice. Your own
profile is here: the mobile and email you sign in with, your password, your
photo."

### Scene 28 — Your data and the legal pages (11:10–11:30)

**Show.** `/settings/privacy` (Download my data; make a correction request).
Then the footer: Powered by Abielan Tech, Terms, Privacy, My data.

**Say.** "Download everything the app holds under your account as one file,
or ask us to correct or erase something. Our Terms and Privacy Policy are
linked from every page."

### Scene 29 — Team and roles (11:30–11:55)

**Show.** `/settings/users` (one invite sent), then an invited member's
screen with fewer menu items. Keep this short so nothing superadmin shows.

**Say.** "Invite your team. Each person has a role you set, so a salesperson
sees what they need and no more."

### Scene 30 — Closing (11:55–12:10)

**Show.** Back on `/home`. Hold the dashboard for a beat.

**Say.** "That's BizBooks. Powered by Abielan Tech, at www.abielan.in. Thank
you for watching."

## Edit list

- Export at 1920×1080, 30 fps, H.264 MP4, voice track AAC 192 kbps mono, true
  peak −1.5 dBTP, integrated loudness −16 LUFS.
- No transitions between scenes beyond a simple cut; a 10-frame cross-fade on
  audio only to hide hard splices.
- Burn captions. Export the subtitle file (.srt) separately too, so the video
  works for a viewer who can't turn the sound on.

## What is left to you

- Record the voice; master to the targets above.
- Shoot the screens on the real demo organisation (nothing superadmin on
  screen; log out of that account before you begin).
- A freelancer on Fiverr or Upwork can read this script and record it cleanly
  in a few hours. If you need to shoot it in Tamil as well, keep the scene
  cuts identical and swap only the voice track.
