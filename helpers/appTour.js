// The app tour: a short walk-through shown the first time a user signs in and
// re-openable from the navbar. The list is filtered to the user's permissions on
// the server, so a user never sees a step for something their role can't open.
const rbac = require("./rbac");

// Each step is tied to a page or feature. Order is top of the sidebar downward.
// "always": true steps show for everyone signed in; others need the page's "view".
const STEPS = [
  { id: "welcome", always: true, title: "Welcome to BizBooks", body: "A quick tour of what you can do here. You can replay it anytime from the top bar.", route: "/home" },
  { id: "home", page: "home", title: "Your dashboard", body: "This is your home: the business's money, invoices, bills and reminders at a glance.", route: "/home" },
  { id: "items", page: "items", title: "Items", body: "Set up what you sell or buy, their prices, and taxes.", route: "/items" },
  { id: "customers", page: "customers", title: "Customers", body: "Keep customer contact details, GSTIN and running balance in one place.", route: "/sales/customer" },
  { id: "quotes", page: "quotes", title: "Quotes", body: "Draft a quote, send it, and turn it into an invoice or sales order when accepted.", route: "/sales/quotes" },
  { id: "invoices", page: "invoices", title: "Invoices", body: "Create invoices with GST, e-invoice JSON and payment links. The cash lands on the dashboard.", route: "/sales/invoices" },
  { id: "payments", page: "paymentsReceived", title: "Payments received", body: "Record money coming in and clear the invoices it pays.", route: "/sales/paymentsReceived" },
  { id: "vendors", page: "vendors", title: "Vendors", body: "Your purchase side: suppliers, their bills and payments.", route: "/purchase/vendor" },
  { id: "bills", page: "bills", title: "Bills", body: "Record what you owe your vendors. Approvals keep large bills from being paid by accident.", route: "/purchase/bills" },
  { id: "expenses", page: "expenses", title: "Expenses", body: "Day-to-day costs: fuel, internet, office rent and the like.", route: "/purchase/expense" },
  { id: "inventory", page: "inventory", title: "Stock", body: "Live stock levels, warehouses, batches and adjustments. Reorder planning tells you what to buy.", route: "/inventory" },
  { id: "banking", page: "banking", title: "Banking", body: "Import or add bank transactions and match them to invoices, bills and expenses.", route: "/banking" },
  { id: "accountant", page: "chartOfAccounts", title: "Accountant", body: "Chart of accounts, manual journals, fixed assets, period locking: the books, not just the sales.", route: "/accountant/chartOfAccounts" },
  { id: "reports", page: "profitAndLoss", title: "Reports", body: "Profit and loss, balance sheet, GST returns, ageing and more. All drill down to the entry.", route: "/reports/profitandloss" },
  { id: "payroll", page: "payroll", title: "Payroll", body: "Monthly payroll registers with PF, ESI and PT, and your employee list.", route: "/payroll" },
  { id: "team", feature: "teamUsers", title: "Team users", body: "Invite colleagues and give each a role (Settings > Users & Roles).", route: "/settings/users" },
  { id: "portal", feature: "customerPortal", title: "Customer portal", body: "Invite customers to see their quotes, invoices and statements on their own page.", route: "/sales/customer" },
  { id: "approvals", page: "approvals", title: "Approvals", body: "Hold big invoices, bills, purchase orders, credit notes and claims until an approver signs off.", route: "/approvals" },
  { id: "privacy", always: true, title: "Your data", body: "Download everything held under your account, or ask us to correct or erase it: Settings > Your data.", route: "/settings/privacy" },
  { id: "closing", always: true, title: "That's it", body: "Powered by Abielan Tech - www.abielan.in. Replay the tour from the top bar whenever you want.", route: null },
];

const canOpen = (user, step) => {
  if (user?.role === "superadmin" || step.always) return true;
  if (step.page) return rbac.canDo(user, step.page, "view");
  if (step.feature) return rbac.canDo(user, step.feature, "view");
  return true;
};

const stepsFor = (user) => STEPS.filter((s) => canOpen(user, s));

module.exports = { STEPS, stepsFor };
