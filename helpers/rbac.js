// Role-based access control.
//
// One catalog of pages drives everything: the superadmin's permission matrix,
// which sidebar entries/routes a user sees (sent to the frontend via
// GET /api/v1/user/me), and which API calls a user may make (enforced in
// middleware/userMiddleware.js). Permissions are stored on the user as
//   { [pageKey]: ["view", "create", "edit", "delete", "convert"] }
// "convert" exists only on documents that turn into others (quote ->
// invoice / sales order, sales order -> invoice, challan -> invoice).

const ACTIONS = ["view", "create", "edit", "delete"];
const VIEW_ONLY = ["view"];
const WITH_CONVERT = [...ACTIONS, "convert"];
const ALL_ACTIONS = WITH_CONVERT;

// `routes` are frontend path prefixes (matched on whole path segments).
// Profile fields a user can be allowed to change (see /user/profile).
const PROFILE_FIELDS = [
  { key: "edit_company_name", label: "Company name", field: "company_name" },
  { key: "edit_mobile", label: "Mobile number", field: "mobile" },
  { key: "edit_country", label: "Country", field: "country" },
  { key: "edit_state", label: "State", field: "state" },
  { key: "edit_photo", label: "Profile photo", field: "profile_image" },
  { key: "change_password", label: "Password", field: "password" },
];

// Organisation fields a user can be allowed to change (Settings > Organisation details).
const ORG_FIELDS = [
  { key: "edit_org_name", label: "Business name", field: "org_name" },
  { key: "edit_org_logo", label: "Business logo", field: "logo" },
  { key: "edit_contact_name", label: "Contact person", field: "contact_name" },
  { key: "edit_industry", label: "Industry", field: ["industry_name", "industry_type"] },
  { key: "edit_email", label: "Business email", field: "email" },
  { key: "edit_phone", label: "Business phone", field: "phone" },
  { key: "edit_website", label: "Website", field: "website" },
  { key: "edit_pan", label: "PAN", field: "pan_no" },
  { key: "edit_gstin", label: "GSTIN", field: "gst_in" },
  { key: "edit_tagline", label: "Tagline", field: "tagline" },
  { key: "edit_trade_name", label: "Trade name", field: "trade_name" },
  { key: "edit_address", label: "Address (street, city, zip)", field: ["first_street", "second_street", "city", "zip"] },
  { key: "edit_country", label: "Country", field: ["country", "country_code"] },
  { key: "edit_state", label: "State", field: ["state", "state_code"] },
  { key: "edit_org_type", label: "Business type", field: "org_type" },
  { key: "edit_fiscal_year", label: "Fiscal year start", field: "fiscal_year_start_month" },
  { key: "edit_language", label: "Language", field: "language_code" },
  { key: "edit_timezone", label: "Time zone", field: ["time_zone", "time_zone_formatted"] },
  { key: "edit_date_format", label: "Date format", field: "date_format" },
  { key: "edit_currency", label: "Currency", field: ["currency_code", "currency_symbol"] },
  { key: "edit_tax_basis", label: "Tax basis (cash / accrual)", field: "tax_basis" },
  { key: "edit_theme", label: "Theme", field: "theme" },
  { key: "edit_portal_name", label: "Customer portal name", field: "portal_name" },
];

const PAGES = [
  { key: "home", label: "Dashboard", group: "General", routes: ["/home"], actions: VIEW_ONLY },
  { key: "items", label: "Items", group: "General", routes: ["/items", "/item"] },
  { key: "banking", label: "Banking", group: "General", routes: ["/banking"] },

  { key: "customers", label: "Customers", group: "Sales", routes: ["/sales/customer"] },
  { key: "quotes", label: "Quotes", group: "Sales", routes: ["/sales/quotes", "/print/quote"], actions: WITH_CONVERT },
  { key: "salesOrders", label: "Sales Orders", group: "Sales", routes: ["/sales/salesOrder"], actions: WITH_CONVERT },
  { key: "deliveryChallans", label: "Delivery Challans", group: "Sales", routes: ["/sales/deliveryChallan"], actions: WITH_CONVERT },
  { key: "invoices", label: "Invoices", group: "Sales", routes: ["/sales/invoices", "/print/invoice"] },
  { key: "paymentsReceived", label: "Payments Received", group: "Sales", routes: ["/sales/paymentsReceived"] },
  { key: "recurringInvoices", label: "Recurring Invoices", group: "Sales", routes: ["/sales/recurringInvoice"] },
  { key: "creditNotes", label: "Credit Notes", group: "Sales", routes: ["/sales/creditNotes"] },

  { key: "vendors", label: "Vendors", group: "Purchase", routes: ["/purchase/vendor"] },
  { key: "expenses", label: "Expenses", group: "Purchase", routes: ["/purchase/expense"] },
  { key: "recurringExpenses", label: "Recurring Expenses", group: "Purchase", routes: ["/purchase/recurringexpenses"] },
  { key: "purchaseOrders", label: "Purchase Orders", group: "Purchase", routes: ["/purchase/purchaseorder"] },
  { key: "bills", label: "Bills", group: "Purchase", routes: ["/purchase/bills"] },
  { key: "paymentMade", label: "Payments Made", group: "Purchase", routes: ["/purchase/paymentmade"] },
  { key: "recurringBills", label: "Recurring Bills", group: "Purchase", routes: ["/purchase/recurringbills"] },
  { key: "vendorCredits", label: "Vendor Credits", group: "Purchase", routes: ["/purchase/vendorcredits"] },

  // Stock on hand and its history (view only); adjustments post stock and a journal.
  { key: "inventory", label: "Stock Summary", group: "Inventory", routes: ["/inventory"], actions: VIEW_ONLY },
  { key: "reorderPlanning", label: "Reorder Planning", group: "Inventory", routes: ["/inventory/reorder"], actions: ["view", "edit"] },
  { key: "landedCost", label: "Landed Cost", group: "Inventory", routes: ["/inventory/landedcost"], actions: ["view", "create", "delete"] },
  { key: "warehouses", label: "Warehouses", group: "Inventory", routes: ["/inventory/warehouses"], actions: ["view", "create", "edit", "delete"] },
  { key: "stockTransfers", label: "Stock Transfers", group: "Inventory", routes: ["/inventory/transfers"], actions: ["view", "create", "delete"] },
  { key: "batchTracking", label: "Batch & Serial Tracking", group: "Inventory", routes: ["/inventory/batches"], actions: ["view", "create", "edit", "delete"] },
  { key: "inventoryAdjustments", label: "Inventory Adjustments", group: "Inventory", routes: ["/inventory/adjustments"] },

  { key: "timesheets", label: "Timesheets", group: "Time Tracking", routes: ["/time/timesheets"], actions: ["view", "create", "edit", "delete"] },
  { key: "projects", label: "Projects", group: "Time Tracking", routes: ["/time/projects"], actions: ["view", "create", "edit", "delete", "approve"] },

  { key: "chartOfAccounts", label: "Chart of Accounts", group: "Accountant", routes: ["/accountant/chartOfAccounts"] },
  { key: "fixedAssets", label: "Fixed Assets", group: "Accountant", routes: ["/accountant/fixedassets"] },
  // Closing a period: entries dated on or before the lock date can't change.
  { key: "auditTrail", label: "Audit Trail", group: "Accountant", routes: ["/accountant/audittrail"], actions: VIEW_ONLY },
  { key: "cheques", label: "Cheques (post-dated)", group: "General", routes: ["/banking/cheques"], actions: ["view", "create", "edit", "delete"] },
  { key: "lateInterest", label: "Late Payment Interest", group: "Reports", routes: ["/reports/lateinterest"], actions: VIEW_ONLY },
  { key: "ewayBills", label: "E-way Bills", group: "Sales", routes: ["/sales/ewaybills"], actions: ["view", "edit"] },
  { key: "customFields", label: "Custom Fields", group: "General", routes: ["/settings/customfields"], actions: ["view", "create", "edit", "delete", "fill"] },
  { key: "approvals", label: "Approvals", group: "General", routes: ["/approvals"], actions: ["view", "create", "approve", "edit"] },
  { key: "costCentres", label: "Cost Centres", group: "Accountant", routes: ["/accountant/costcentres"], actions: ["view", "create", "edit", "delete"] },
  { key: "apiKeys", label: "API Keys", group: "General", routes: ["/settings/apikeys"], actions: ["view", "create", "delete"] },
  { key: "webhooks", label: "Webhooks", group: "General", routes: ["/settings/webhooks"], actions: ["view", "create", "edit", "delete"] },
  { key: "statements", label: "Customer Statements", group: "Sales", routes: ["/sales/statements"], actions: ["view", "create"] },
  { key: "creditLimits", label: "Credit Limits", group: "Sales", routes: ["/sales/creditlimits"], actions: ["view", "edit"] },
  { key: "eInvoice", label: "E-invoice (IRN) File", group: "Sales", routes: ["/sales/einvoice"], actions: VIEW_ONLY },
  { key: "consolidated", label: "All Organisations Summary", group: "Reports", routes: ["/reports/consolidated"], actions: VIEW_ONLY },
  { key: "manufacturing", label: "Manufacturing (Bill of Materials)", group: "Inventory", routes: ["/inventory/manufacturing"], actions: ["view", "create", "edit", "delete"] },
  { key: "bankRules", label: "Bank Rules", group: "General", routes: ["/banking/rules"], actions: ["view", "create", "edit", "delete", "approve"] },
  { key: "priceLists", label: "Price Lists", group: "Sales", routes: ["/sales/pricelists"], actions: ["view", "create", "edit", "delete"] },
  { key: "recurringJournals", label: "Recurring Journals", group: "Accountant", routes: ["/accountant/recurringjournals"], actions: ["view", "create", "edit", "delete"] },
  { key: "sensitiveData", label: "See Full Personal & Bank Details", group: "Features", routes: [], apiOnly: true, actions: ["view"] },
  { key: "expenseClaims", label: "Expense Claims", group: "Purchase", routes: ["/purchase/expenseclaims"], actions: ["view", "create", "edit", "approve"] },
  { key: "deferredRevenue", label: "Deferred Revenue", group: "Accountant", routes: ["/accountant/deferredrevenue"], actions: ["view", "create", "edit"] },
  { key: "retainers", label: "Retainer Invoices", group: "Sales", routes: ["/sales/retainers"], actions: ["view", "create", "edit", "delete"] },
  { key: "budgets", label: "Budgets", group: "Accountant", routes: ["/accountant/budgets"] },
  { key: "exchangeRates", label: "Exchange Rates", group: "Accountant", routes: ["/accountant/exchangerates"], actions: ["view", "create", "delete"] },
  { key: "receipts", label: "Receipt Capture", group: "Purchase", routes: ["/purchase/receipts"], actions: ["view", "create", "edit", "delete"] },
  { key: "investments", label: "Company Investments", group: "Wealth", routes: ["/wealth/investments", "/wealth/networth", "/wealth/goals"], actions: ["view", "create", "edit", "delete"] },
  { key: "cashForecast", label: "Cash Forecast", group: "Wealth", routes: ["/wealth/forecast"], actions: ["view", "create", "delete"] },
  { key: "personalWealth", label: "Personal Wealth", group: "Wealth", routes: ["/wealth/personal"], actions: ["view", "create", "edit", "delete"] },
  { key: "paymentLinks", label: "Payment Links", group: "Sales", routes: ["/sales/paymentlinks"], actions: ["view", "create", "delete"] },
  { key: "paymentReminders", label: "Payment Reminders", group: "Sales", routes: ["/sales/reminders"], actions: ["view", "create", "edit"] },
  { key: "periodLock", label: "Period Locking", group: "Accountant", routes: ["/accountant/periodlock"], actions: ["view", "edit"] },
  { key: "journalEntries",label: "Journal Entries", group: "Accountant", routes: ["/accountant/journals"] },

  { key: "profitAndLoss", label: "Profit and Loss", group: "Reports", routes: ["/reports/profitandloss"], actions: VIEW_ONLY },
  { key: "balanceSheet", label: "Balance Sheet", group: "Reports", routes: ["/reports/balancesheet"], actions: VIEW_ONLY },
  { key: "journalReport", label: "Journal Report", group: "Reports", routes: ["/reports/journalreport"], actions: VIEW_ONLY },
  { key: "trialBalance", label: "Trial Balance", group: "Reports", routes: ["/reports/trialbalance"], actions: VIEW_ONLY },
  { key: "generalLedger", label: "General Ledger", group: "Reports", routes: ["/reports/generalledger"], actions: VIEW_ONLY },
  { key: "agedReceivables", label: "Aged Receivables", group: "Reports", routes: ["/reports/agedreceivables"], actions: VIEW_ONLY },
  { key: "agedPayables", label: "Aged Payables", group: "Reports", routes: ["/reports/agedpayables"], actions: VIEW_ONLY },
  { key: "dayBook", label: "Day Book", group: "Reports", routes: ["/reports/daybook"], actions: VIEW_ONLY },
  { key: "cashFlow", label: "Cash Flow", group: "Reports", routes: ["/reports/cashflow"], actions: VIEW_ONLY },
  { key: "gstSummary", label: "GST Summary", group: "Reports", routes: ["/reports/gstsummary"], actions: VIEW_ONLY },
  { key: "gstReturns", label: "GST Returns (GSTR-1, GSTR-3B)", group: "Reports", routes: ["/reports/gstreturns"], actions: VIEW_ONLY },
  { key: "inventoryValuation", label: "Inventory Valuation", group: "Reports", routes: ["/reports/inventoryvaluation"], actions: VIEW_ONLY },

  // Features: switched on per user like pages. apiOnly ones have no screen
  // of their own (they're buttons, menus or behaviour inside other screens).
  { key: "tally", label: "Classic view & toggle", group: "Features", routes: ["/tally"] },
  { key: "imports", label: "Import Data", group: "Features", routes: ["/import", "/import-files"], actions: ["view", "create"] },
  { key: "assistant", label: "AI Assistant", group: "Features", routes: ["/bot"], actions: VIEW_ONLY },
  { key: "leads", label: "Leads", group: "CRM", routes: ["/crm/leads", "/crm"], actions: WITH_CONVERT },
  { key: "deals", label: "Deals / Pipeline", group: "CRM", routes: ["/crm/deals"], actions: ACTIONS },
  { key: "crmKnowledgeBase", label: "CRM Knowledge Base", group: "CRM", routes: ["/crm/knowledge-base"], actions: ACTIONS, planned: true },
  { key: "crmAgent", label: "CRM AI Agent", group: "Features", routes: ["/crm/agent"], actions: VIEW_ONLY, planned: true },
  // Lets the user invite customers to the customer portal; while it's off,
  // that user's customers can't use the portal either.
  { key: "customerPortal", label: "Customer Portal", group: "Features", routes: [], apiOnly: true, actions: ["view", "create"] },
  // Emailing quotes, orders, invoices, bills and statements to customers and vendors.
  { key: "sendEmail", label: "Send Email (documents to customers & vendors)", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  // The account's own units of measure, offered on items and every line-item form.
  { key: "units", label: "Units of Measure (add your own)", group: "Features", routes: [], apiOnly: true, actions: ["view", "create", "delete"] },
  { key: "templates", label: "Invoice & Quote Templates", group: "Features", routes: ["/settings/templates"], actions: ["view", "edit"] },
  // Organisation details (business name, GSTIN, address, contact, logo) and what the
  // "Apply to all documents" choice on a preview changes. Per-document changes need "templates".
  // Organisation details: like the user profile, each field is its own switch so
  // the superadmin may let someone read it but only edit the fields chosen.
  {
    key: "orgProfile",
    label: "Organisation Details: fields they may change",
    group: "Features",
    routes: ["/settings/organisation"],
    fieldLevel: true,
    fields: ORG_FIELDS,
    actions: ["view", ...ORG_FIELDS.map((f) => f.key)],
  },
  // The signed-in user's own profile, field by field. Each action lets them change that one field.
  {
    key: "profile",
    label: "My Profile: fields they may change",
    group: "Features",
    routes: [],
    apiOnly: true,
    fieldLevel: true,
    fields: PROFILE_FIELDS,
    actions: PROFILE_FIELDS.map((f) => f.key),
  },
  // Lets the user connect Claude, ChatGPT, Gemini and the like, which can then
  // read and create draft documents as them. Separate from the in-app "AI Assistant".
  { key: "aiConnect", label: "Connect AI apps (ChatGPT, Claude, Gemini)", group: "Features", routes: ["/settings/connected-apps"], actions: VIEW_ONLY },
  // A walk-through of the app that pops up the first time a user signs in, and
  // can be re-opened from the Navbar. Each tour step is tied to a page or
  // feature and is only shown to a user who has that page/feature.
  { key: "appTour", label: "App Tour (walk-through)", group: "Features", routes: [], apiOnly: true, actions: ["view"] },
  { key: "quickCreate", label: "Quick Create (+) menu", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  { key: "globalSearch", label: "Global Search", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  { key: "notifications", label: "Notifications", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  { key: "bulkActions", label: "Bulk Actions on lists", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  { key: "exportData", label: "Export & Print", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  // The org admin may invite and manage a team (Settings > Users & Roles).
  // Team members never have this (helpers/teamAccess.js). Limit: per org.
  { key: "teamUsers", label: "Team users", group: "Features", routes: [], apiOnly: true, actions: VIEW_ONLY },
  { key: "documents", label: "Documents", group: "Other", routes: ["/documents"], planned: true },
  { key: "payroll", label: "Payroll", group: "Other", routes: ["/payroll"], actions: ["view", "create", "edit", "delete", "approve"] },
  { key: "configure", label: "Configure Features", group: "Other", routes: ["/configure"], planned: true },
].map((p) => ({ actions: ACTIONS, ...p }));

const PAGE_KEYS = new Set(PAGES.map((p) => p.key));

// Pages that exist in the app today. "Planned" modules (no screens yet) stay
// in PAGES so their API rules keep working, but they aren't offered in the
// permission matrix or the sidebar.
const CATALOG = PAGES.filter((p) => !p.planned);

// Frontend routes every logged-in, active user may open regardless of page
// permissions (own company setup), and helper routes that belong to whatever
// page a user is working in (allowed once they have any page at all).
const ALWAYS_ALLOWED_ROUTES = ["/organisation", "/organization-list", "/no-access", "/profile", "/settings/privacy", "/connect-app"];
const SHARED_ROUTES = ["/common"];

// Feature switches that apply on top of the page rules below: a request
// matching one of these also needs that feature (and action).
const FEATURE_RULES = [
  { re: /^\/api\/v1\/user\/search$/, feature: "globalSearch", action: "view" },
  // Organisation details and logo; per-document details use "templates" (below).
  // Organisation details edit: any of the field-level actions on orgProfile is enough.
  // The controller then enforces the field-by-field rules for whichever fields actually change.
  { re: /^\/api\/v1\/organization\/[^/]+$/, methods: ["PUT"], feature: "orgProfile", anyAction: ORG_FIELDS.map((f) => f.key) },
  { re: /^\/api\/v1\/user\/change-password$/, feature: "profile", action: "change_password" },
  { re: /^\/api\/v1\/user\/notifications$/, feature: "notifications", action: "view" },
  { re: /^\/api\/v1\/(sales|purchase|common)\/export$/, feature: "exportData", action: "view" },
  { re: /^\/api\/v1\/org\/(templates|doc-overrides)(\/|$)/, methods: ["PUT", "POST", "PATCH", "DELETE"], feature: "templates", action: "edit" },
  { re: /^\/api\/v1\/team(\/|$)/, feature: "teamUsers", action: "view" },
  { re: /^\/api\/v1\/(email\/(send|po-email\/send|po-email\/resend\/[^/]+)|statements\/customer\/[^/]+\/email)$/, feature: "sendEmail", action: "view" },
];

// Backend API rules, checked in order; the first match wins.
//   pages: [...]  - needs the action on ANY of these pages
//   open: true    - any logged-in active user (account / company setup)
//   shared: true  - any user who has been granted at least one page
//                   (lookups used by many forms: dropdowns, columns, email)
const API_RULES = [
  { re: /^\/api\/v1\/(user|client)\//, open: true },
  { re: /^\/api\/v1\/(verify-token|verifyEmail)$/, open: true },
  // Connecting AI apps: the routes check the switch themselves, and anyone may
  // see and end their own connections.
  { re: /^\/api\/v1\/connect\//, open: true },
  { re: /^\/api\/v1\/(org|organization)(\/|$)/, open: true },
  // Team management: the feature gate above decides who may use it.
  { re: /^\/api\/v1\/team(\/|$)/, open: true },

  // CRM. Stages and the timeline are shared by leads and deals; the activity
  // controller also checks the page that matches the record type.
  { re: /^\/api\/v1\/crm\/leads\/[^/]+\/convert$/, pages: ["leads"], action: "convert" },
  { re: /^\/api\/v1\/crm\/leads\/import(\/|$)/, pages: ["leads"], action: "create" },
  { re: /^\/api\/v1\/crm\/leads(\/|$)/, pages: ["leads"] },
  { re: /^\/api\/v1\/crm\/deals\/stage$/, pages: ["deals"], action: "edit" },
  { re: /^\/api\/v1\/crm\/deals(\/|$)/, pages: ["deals"] },
  { re: /^\/api\/v1\/crm\/pipeline-stages$/, methods: ["GET"], pages: ["deals", "leads"], action: "view" },
  { re: /^\/api\/v1\/crm\/pipeline-stages$/, pages: ["deals"] },
  { re: /^\/api\/v1\/crm\/activities\/complete$/, pages: ["leads", "deals"], action: "edit" },
  { re: /^\/api\/v1\/crm\/(timeline|activities)$/, pages: ["leads", "deals"] },
  { re: /^\/api\/v1\/files\/link$/, shared: true },
  { re: /^\/api\/v1\/privacy\/(requests|export)$/, shared: true },
  { re: /^\/api\/v1\/app-tour(\/|$)/, shared: true },
  { re: /^\/api\/v1\/kpi\//, pages: ["home"] },
  // Units of measure: every form needs the list; adding or removing one needs the feature.
  { re: /^\/api\/v1\/units$/, methods: ["GET"], shared: true },
  { re: /^\/api\/v1\/units(\/|$)/, pages: ["units"] },
  // Stock: the settings are read by anyone with a page, changed with the items page;
  // the valuation report and adjustments have their own pages.
  { re: /^\/api\/v1\/inventory\/reorder(\/|$)/, pages: ["reorderPlanning"] },
  { re: /^\/api\/v1\/inventory\/landed-cost(\/|$)/, pages: ["landedCost"] },
  { re: /^\/api\/v1\/inventory\/warehouses(\/|$)/, pages: ["warehouses"] },
  { re: /^\/api\/v1\/inventory\/batches\/[^/]+\/issue$/, pages: ["batchTracking"], action: "edit" },
  { re: /^\/api\/v1\/inventory\/batches(\/|$)/, pages: ["batchTracking"] },
  { re: /^\/api\/v1\/inventory\/transfers(\/|$)/, pages: ["stockTransfers"] },
  { re: /^\/api\/v1\/inventory\/settings$/, pages: ["items"], sharedRead: true },
  { re: /^\/api\/v1\/inventory\/valuation$/, pages: ["inventoryValuation"] },
  { re: /^\/api\/v1\/inventory\/adjustments(\/|$)/, pages: ["inventoryAdjustments"] },
  { re: /^\/api\/v1\/inventory\/lookups$/, pages: ["inventoryAdjustments", "inventory"], sharedRead: true },
  { re: /^\/api\/v1\/inventory(\/|$)/, pages: ["inventory"] },
  // Lookups that document forms need for their dropdowns (customers,
  // vendors, items, employees...) are readable by anyone with at least one
  // page (sharedRead); changing them still needs the page itself.
  { re: /^\/api\/v1\/items?(\/|$)/, pages: ["items"], sharedRead: true },

  // Contacts serve both customers and vendors.
  { re: /^\/api\/v1\/customers$/, pages: ["customers"], sharedRead: true },
  { re: /^\/api\/v1\/(bills|purchase-orders)\/get-vendors$/, pages: ["vendors"], sharedRead: true },
  { re: /^\/api\/v1\/vendors(\/|$)/, pages: ["vendors"], sharedRead: true },
  { re: /^\/api\/v1\/vendor(\/|$)/, pages: ["vendors", "bills", "purchaseOrders"] },
  { re: /^\/api\/v1\/(contact|contacts|contact-person|individual-contact-person)(\/|$)/, pages: ["customers", "vendors"], sharedRead: true },

  { re: /^\/api\/v1\/(estimates|estimate-id|estimate|clientestimates)(\/|$)/, pages: ["quotes"] },
  { re: /^\/api\/v1\/import\/quote$/, pages: ["quotes"] },
  { re: /^\/api\/v1\/import\/customers$/, pages: ["customers"], action: "create" },
  { re: /^\/api\/v1\/import\/vendors$/, pages: ["vendors"], action: "create" },
  { re: /^\/api\/v1\/import\/items$/, pages: ["items"], action: "create" },
  { re: /^\/api\/v1\/import\/accounts$/, pages: ["chartOfAccounts"], action: "create" },
  { re: /^\/api\/v1\/ask$/, pages: ["assistant"], action: "view" },
  { re: /^\/api\/v1\/(invoices|invoice-id|invoice)(\/|$)/, pages: ["invoices"] },
  { re: /^\/api\/v1\/(salesorders|sales-order)(\/|$)|^\/api\/v1\/sales\/unique-id$/, pages: ["salesOrders"] },
  { re: /^\/api\/v1\/sales\/export$/, pages: ["customers", "quotes", "salesOrders", "deliveryChallans", "invoices", "paymentsReceived", "recurringInvoices", "creditNotes"], action: "view" },
  { re: /^\/api\/v1\/(deliverychallans|delivery-challans|deliveryunique-id|deliverychallan)(\/|$)/, pages: ["deliveryChallans"] },
  { re: /^\/api\/v1\/payment(\/|$)/, pages: ["paymentsReceived"] },
  { re: /^\/api\/v1\/RecurringInvoices(\/|$)/, pages: ["recurringInvoices"] },
  { re: /^\/api\/v1\/credit-notes(\/|$)/, pages: ["creditNotes"] },
  { re: /^\/api\/v1\/salesperson(\/|$)/, pages: ["quotes", "salesOrders", "invoices", "deliveryChallans"], sharedRead: true },

  { re: /^\/api\/v1\/bills(\/|$)|^\/api\/v1\/import\/import-bills$/, pages: ["bills"] },
  { re: /^\/api\/v1\/(purchase-orders|purchaseorders|purchaseorder)(\/|$)|^\/api\/v1\/import\/purchase-order$/, pages: ["purchaseOrders"] },
  { re: /^\/api\/v1\/purchase\/export$/, pages: ["vendors", "expenses", "purchaseOrders", "bills", "paymentMade", "recurringBills", "recurringExpenses", "vendorCredits"], action: "view" },
  { re: /^\/api\/v1\/expense(\/|$)/, pages: ["expenses"] },
  { re: /^\/api\/v1\/recurring-expense(\/|$)/, pages: ["recurringExpenses"] },
  { re: /^\/api\/v1\/recurring-bill(\/|$)/, pages: ["recurringBills"] },
  { re: /^\/api\/v1\/vendor-credits(\/|$)/, pages: ["vendorCredits"] },
  { re: /^\/api\/v1\/(payments|payment-email)(\/|$)/, pages: ["paymentMade"] },
  { re: /^\/api\/v1\/employee(\/|$)/, pages: ["payroll", "expenses"], sharedRead: true }, // mileage form adds employees

  // Account lists feed dropdowns everywhere; changing accounts needs the page.
  { re: /^\/api\/v1\/COA\/(coa-list-view|coa-details|get-coa-transaction)$/, pages: ["chartOfAccounts"] },
  { re: /^\/api\/v1\/COA\//, pages: ["chartOfAccounts"], sharedRead: true },
  { re: /^\/api\/v1\/manual-journals(\/|$)/, pages: ["journalEntries"] },
  // A document's own journal entry is shown on its detail page.
  { re: /^\/api\/v1\/get-individual-journal$/, pages: ["journalReport", "journalEntries"], action: "view", sharedRead: true },
  { re: /^\/api\/v1\/get-journal$/, pages: ["journalReport"], action: "view" },
  { re: /^\/api\/v1\/reports\/profit-loss\//, pages: ["profitAndLoss"], action: "view" },
  { re: /^\/api\/v1\/reports\/balance-sheet$/, pages: ["balanceSheet"], action: "view" },
  { re: /^\/api\/v1\/reports\/trial-balance$/, pages: ["trialBalance"], action: "view" },
  { re: /^\/api\/v1\/reports\/general-ledger$/, pages: ["generalLedger"], action: "view" },
  { re: /^\/api\/v1\/reports\/aged-receivables$/, pages: ["agedReceivables"], action: "view" },
  { re: /^\/api\/v1\/reports\/aged-payables$/, pages: ["agedPayables"], action: "view" },
  { re: /^\/api\/v1\/reports\/day-book$/, pages: ["dayBook"], action: "view" },
  { re: /^\/api\/v1\/reports\/cash-flow$/, pages: ["cashFlow"], action: "view" },
  { re: /^\/api\/v1\/reports\/gst-summary$/, pages: ["gstSummary"], action: "view" },
  { re: /^\/api\/v1\/reports\/(gstr1|gstr3b)$/, pages: ["gstReturns"], action: "view" },
  // Bank statements: view reads, create imports, edit matches, delete removes.
  { re: /^\/api\/v1\/banking(\/|$)/, pages: ["banking"] },
  // Fixed assets: posting depreciation changes the books (edit); disposing of
  // an asset removes it from them (delete); the rest follows the HTTP method.
  { re: /^\/api\/v1\/fixed-assets\/depreciation\/run$/, pages: ["fixedAssets"], action: "edit" },
  { re: /^\/api\/v1\/fixed-assets\/[^/]+\/dispose$/, pages: ["fixedAssets"], action: "delete" },
  { re: /^\/api\/v1\/fixed-assets(\/|$)/, pages: ["fixedAssets"] },
  { re: /^\/api\/v1\/period-lock$/, pages: ["periodLock"] },
  { re: /^\/api\/v1\/reports\/budget-vs-actual$/, pages: ["budgets"], action: "view" },
  { re: /^\/api\/v1\/budgets(\/|$)/, pages: ["budgets"] },
  { re: /^\/api\/v1\/audit-trail(\/|$)/, pages: ["auditTrail"] },
  { re: /^\/api\/v1\/cheques(\/|$)/, pages: ["cheques"] },
  { re: /^\/api\/v1\/receivables\/late-interest$/, pages: ["lateInterest"], action: "view" },
  { re: /^\/api\/v1\/eway-bills(\/|$)/, pages: ["ewayBills"] },
  { re: /^\/api\/v1\/custom-fields\/values\//, pages: ["customFields"], methods: ["PUT"], action: "fill" },
  { re: /^\/api\/v1\/custom-fields\/values\//, pages: ["customFields"], action: "view" },
  { re: /^\/api\/v1\/custom-fields(\/|$)/, pages: ["customFields"] },
  { re: /^\/api\/v1\/approvals\/[^/]+\/decide$/, pages: ["approvals"], action: "approve" },
  { re: /^\/api\/v1\/approvals\/rules(\/|$)/, pages: ["approvals"], methods: ["PUT"], action: "edit" },
  { re: /^\/api\/v1\/approvals\/[^/]+$/, methods: ["DELETE"], pages: ["approvals"], action: "create" },
  { re: /^\/api\/v1\/approvals(\/|$)/, pages: ["approvals"] },
  { re: /^\/api\/v1\/retainers\/[^/]+\/(payments|apply)$/, pages: ["retainers"], action: "edit" },
  { re: /^\/api\/v1\/retainers\/[^/]+\/void$/, pages: ["retainers"], action: "delete" },
  { re: /^\/api\/v1\/retainers(\/|$)/, pages: ["retainers"] },
  { re: /^\/api\/v1\/api-keys(\/|$)/, pages: ["apiKeys"] },
  { re: /^\/api\/v1\/webhooks(\/|$)/, pages: ["webhooks"] },
  { re: /^\/api\/v1\/statements(\/|$)/, pages: ["statements"] },
  { re: /^\/api\/v1\/credit-limits(\/|$)/, pages: ["creditLimits"] },
  { re: /^\/api\/v1\/einvoice(\/|$)/, pages: ["eInvoice"], action: "view" },
  { re: /^\/api\/v1\/recurring-journals(\/|$)/, pages: ["recurringJournals"] },
  { re: /^\/api\/v1\/expense-claims\/[^/]+\/(approve|reject)$/, pages: ["expenseClaims"], action: "approve" },
  { re: /^\/api\/v1\/expense-claims\/[^/]+\/(pay|cancel)$/, pages: ["expenseClaims"], action: "edit" },
  { re: /^\/api\/v1\/expense-claims(\/|$)/, pages: ["expenseClaims"] },
  { re: /^\/api\/v1\/deferred-revenue\/[^/]+\/(run|cancel)$/, pages: ["deferredRevenue"], action: "edit" },
  { re: /^\/api\/v1\/deferred-revenue(\/|$)/, pages: ["deferredRevenue"] },
  // Whoever writes a sales document gets the customer's rate; managing lists is its own page.
  { re: /^\/api\/v1\/price-lists\/rate$/, pages: ["priceLists", "quotes", "salesOrders", "invoices"], anyAction: ["view", "create", "edit"] },
  { re: /^\/api\/v1\/price-lists(\/|$)/, pages: ["priceLists"] },
  { re: /^\/api\/v1\/bank-rules\/apply$/, pages: ["bankRules"], action: "approve" },
  { re: /^\/api\/v1\/bank-rules(\/|$)/, pages: ["bankRules"] },
  { re: /^\/api\/v1\/manufacturing(\/|$)/, pages: ["manufacturing"] },
  { re: /^\/api\/v1\/time\/entries(\/|$)/, pages: ["timesheets"] },
  { re: /^\/api\/v1\/time\/bill$/, pages: ["projects"], action: "approve" },
  { re: /^\/api\/v1\/time\/projects(\/|$)/, pages: ["projects"] },
  { re: /^\/api\/v1\/consolidated(\/|$)/, pages: ["consolidated"], action: "view" },
  { re: /^\/api\/v1\/payroll\/runs\/[^/]+\/finalize$/, pages: ["payroll"], action: "approve" },
  { re: /^\/api\/v1\/payroll(\/|$)/, pages: ["payroll"] },
  { re: /^\/api\/v1\/cost-centres\/assign$/, pages: ["costCentres"], action: "edit" },
  { re: /^\/api\/v1\/cost-centres(\/|$)/, pages: ["costCentres"] },
  { re: /^\/api\/v1\/reminders(\/|$)/, pages: ["paymentReminders"] },
  { re: /^\/api\/v1\/payment-links(\/|$)/, pages: ["paymentLinks"] },
  { re: /^\/api\/v1\/wealth\/company\/forecast(-items)?(\/|$)/, pages: ["cashForecast"] },
  { re: /^\/api\/v1\/wealth\/company\/investments\/[^/]+\/(valuations|close)$/, pages: ["investments"], action: "edit" },
  { re: /^\/api\/v1\/wealth\/personal\/investments\/[^/]+\/(valuations|close)$/, pages: ["personalWealth"], action: "edit" },
  { re: /^\/api\/v1\/wealth\/company\/goals\/[^/]+\/contributions(\/[^/]+)?$/, pages: ["investments"], action: "edit" },
  { re: /^\/api\/v1\/wealth\/personal\/goals\/[^/]+\/contributions(\/[^/]+)?$/, pages: ["personalWealth"], action: "edit" },
  { re: /^\/api\/v1\/wealth\/company(\/|$)/, pages: ["investments"] },
  { re: /^\/api\/v1\/wealth\/personal(\/|$)/, pages: ["personalWealth"] },
  { re: /^\/api\/v1\/receipts\/[^/]+\/expense$/, pages: ["receipts"], action: "edit" },
  { re: /^\/api\/v1\/receipts(\/|$)/, pages: ["receipts"] },
  { re: /^\/api\/v1\/currencies(\/|$)/, pages: ["exchangeRates"] },

  { re: /^\/api\/v1\/email\/(invite-portal|verify-invite)$/, pages: ["customerPortal"], action: "create" },
  // Emailing a document: only users who can create or edit sales/purchase
  // documents (helpers/emailGuard.js also fixes the sender and checks the
  // recipients). Other email routes (logs) stay shared below.
  {
    re: /^\/api\/v1\/email\/(send|po-email\/send|po-email\/resend\/[^/]+)$/,
    pages: ["quotes", "salesOrders", "deliveryChallans", "invoices", "paymentsReceived", "recurringInvoices", "creditNotes",
      "purchaseOrders", "bills", "paymentMade", "recurringBills", "vendorCredits", "expenses", "recurringExpenses"],
    anyAction: ["create", "edit"],
  },
  // Tax rates are the organisation's settings. Reading them is open to anyone
  // with a page (the TDS/TCS modal on invoices and bills); adding or removing
  // a rate needs the settings permission (templates: edit).
  { re: /^\/api\/v1\/tax\/(tds|tcs)\/details$/, shared: true },
  { re: /^\/api\/v1\/tax\/(tds|tcs)\/(create|delete\/[^/]+)$/, pages: ["templates"], action: "edit" },
  // A customer's tax exemption belongs to the customer record.
  { re: /^\/api\/v1\/taxes$/, pages: ["customers"], sharedRead: true },
  // Column layouts are shared by everyone in the organisation: reading is open,
  // changing one needs edit on a list page.
  {
    re: /^\/api\/v1\/columns$/,
    pages: ["customers", "vendors", "quotes", "salesOrders", "deliveryChallans", "invoices", "paymentsReceived",
      "recurringInvoices", "creditNotes", "purchaseOrders", "bills", "expenses", "recurringExpenses", "paymentMade",
      "recurringBills", "vendorCredits", "items", "chartOfAccounts", "journalEntries"],
    sharedRead: true,
  },
  { re: /^\/api\/v1\/(taxes|tax|columns|email|common|import\/get-column)(\/|$)/, shared: true },
];

// Which action an API call performs. Many legacy routes use POST for reads,
// updates and deletes, so the path wins over the HTTP method.
const actionFor = (method, path) => {
  const p = path.toLowerCase();
  // Removing an attachment edits the record rather than deleting it.
  if (/remove-document|additional-address/.test(p)) return "edit";
  if (method === "DELETE" || /(^|[/-])(delete|remove)([/-]|$)/.test(p)) return "delete";
  if (/(^|[/-])convert([/-]|$)/.test(p)) return "convert";
  if (/(^|[/-])(export|logs|get)([/-]|$)/.test(p) || method === "GET") return "view";
  if (method === "PUT" || method === "PATCH" ||
      /(update|edit|status|apply|refund|void|draft|primary|address|comment|document|resend)/.test(p))
    return "edit";
  return "create";
};

// Whether a user may do an action on a page (superadmin may do everything).
const canDo = (user, page, action) => Boolean(user && (user.role === "superadmin" || hasAction(user, page, action)));

// Organisation details used to have one "edit" permission. Whoever was given it
// may still change every field.
const expandLegacy = (permissions) => {
  const org = permissions?.orgProfile;
  if (!Array.isArray(org) || !org.includes("edit")) return permissions || {};
  return { ...permissions, orgProfile: ["view", ...ORG_FIELDS.map((f) => f.key)] };
};
const userPerms = (user) => expandLegacy(user && user.permissions);
const hasAction = (user, page, action) =>
  Array.isArray(userPerms(user)[page]) && userPerms(user)[page].includes(action);
const hasAnyPage = (user) =>
  Object.values(userPerms(user)).some((a) => Array.isArray(a) && a.length > 0);

const cleanPath = (rawPath) => rawPath.split("?")[0].replace(/\/+$/, "") || "/";

// The page rule a request falls under and the action it performs, e.g.
// { page: "invoices", action: "create" } - used for the create limits.
const classifyRequest = (method, rawPath) => {
  const path = cleanPath(rawPath);
  const rule = API_RULES.find((r) => r.re.test(path) && (!r.methods || r.methods.includes(method)));
  if (!rule || !rule.pages || rule.anyAction) return null;
  return { page: rule.pages[0], action: rule.action || actionFor(method, path) };
};

// Returns null when allowed, otherwise a short reason.
const checkApiAccess = (user, method, rawPath) => {
  if (user.role === "superadmin") return null;
  const path = cleanPath(rawPath);
  const gate = FEATURE_RULES.find((r) => r.re.test(path) && (!r.methods || r.methods.includes(method)));
  if (gate) {
    const ok = gate.anyAction ? gate.anyAction.some((a) => hasAction(user, gate.feature, a)) : hasAction(user, gate.feature, gate.action);
    if (!ok) {
      const label = PAGES.find((p) => p.key === gate.feature)?.label || gate.feature;
      return `${label} isn't switched on for your account`;
    }
  }
  const rule = API_RULES.find((r) => r.re.test(path) && (!r.methods || r.methods.includes(method)));
  if (!rule) return "This action isn't available to your account";
  if (rule.open) return null;
  if (rule.shared) return hasAnyPage(user) ? null : "No pages have been assigned to your account";
  if (rule.anyAction) {
    if (rule.pages.some((page) => rule.anyAction.some((a) => hasAction(user, page, a)))) return null;
    return "You don't have permission to email documents";
  }
  const action = rule.action || actionFor(method, path);
  if (rule.pages.some((page) => hasAction(user, page, action))) return null;
  if (rule.sharedRead && action === "view" && hasAnyPage(user)) return null;
  return `You don't have permission to ${action} this`;
};

// Validates and normalises a permissions object sent by the superadmin.
const sanitizePermissions = (input) => {
  const out = {};
  if (!input || typeof input !== "object") return out;
  input = expandLegacy(input);
  for (const page of PAGES) {
    const actions = Array.isArray(input[page.key]) ? input[page.key] : [];
    let allowed = page.actions.filter((a) => actions.includes(a));
    // Any action implies being able to open the page.
    if (allowed.length && !allowed.includes("view")) allowed = ["view", ...allowed];
    if (allowed.length) out[page.key] = allowed;
  }
  return out;
};

// Client IP. Behind a proxy (Render, etc.) set TRUST_PROXY so Express reads
// X-Forwarded-For; without it, req.ip is the socket address.
const normalizeIp = (ip) => {
  if (!ip) return "";
  const v = String(ip).trim();
  if (v === "::1") return "127.0.0.1";
  return v.startsWith("::ffff:") ? v.slice(7) : v;
};
const getClientIp = (req) => normalizeIp(req.ip || req.socket?.remoteAddress);

module.exports = {
  ACTIONS,
  ALL_ACTIONS,
  PAGES,
  CATALOG,
  PAGE_KEYS,
  ALWAYS_ALLOWED_ROUTES,
  SHARED_ROUTES,
  actionFor,
  PROFILE_FIELDS,
  ORG_FIELDS,
  canDo,
  classifyRequest,
  checkApiAccess,
  sanitizePermissions,
  expandLegacy,
  getClientIp,
  normalizeIp,
};
