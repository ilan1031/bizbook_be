const mongoose = require("mongoose");
const { Schema } = mongoose;

// ---- custom fields ---------------------------------------------------------
const CustomFieldDefSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    module: { type: String, required: true },
    key: { type: String, required: true },
    label: { type: String, required: true },
    type: { type: String, enum: ["text", "number", "date", "dropdown", "checkbox"], required: true },
    options: { type: [String], default: [] },
    required: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
CustomFieldDefSchema.index({ organization_id: 1, module: 1, key: 1 }, { unique: true });

const CustomFieldValueSchema = new Schema(
  {
    organization_id: { type: String, required: true },
    module: { type: String, required: true },
    record_id: { type: String, required: true },
    values: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false }
);
CustomFieldValueSchema.index({ organization_id: 1, module: 1, record_id: 1 }, { unique: true });

// ---- approvals -------------------------------------------------------------
const ApprovalRuleSchema = new Schema(
  {
    organization_id: { type: String, required: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    module: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    min_amount: { type: Number, default: 0 },
    approver_ids: { type: [String], default: [] },
    allow_self_approval: { type: Boolean, default: false },
  },
  { timestamps: true }
);
ApprovalRuleSchema.index({ organization_id: 1, module: 1 }, { unique: true });

const ApprovalRequestSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    module: { type: String, required: true },
    record_id: { type: String, required: true },
    record_label: { type: String, default: "" },
    amount: { type: Number, default: 0 },
    status: { type: String, enum: ["pending", "approved", "rejected", "cancelled"], default: "pending" },
    note: { type: String, default: "" },
    requested_by: { type: String, required: true },
    requested_by_name: { type: String, default: "" },
    decided_by: { type: String, default: "" },
    decided_by_name: { type: String, default: "" },
    decided_at: { type: Date, default: null },
    comment: { type: String, default: "" },
  },
  { timestamps: true }
);

// ---- retainer invoices -----------------------------------------------------
const RetainerSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    retainer_number: { type: String, required: true },
    customer_id: { type: String, required: true },
    customer_name: { type: String, default: "" },
    date: { type: Date, required: true },
    description: { type: String, default: "" },
    amount: { type: Number, required: true },
    // Money actually received so far, and how much of it is used on invoices.
    received: { type: Number, default: 0 },
    applied: { type: Number, default: 0 },
    status: { type: String, enum: ["draft", "sent", "partially paid", "paid", "applied", "void"], default: "draft" },
    payments: [{ amount: Number, date: Date, account_id: String, account_name: String, reference: String, journal_id: String }],
    applications: [{ invoice_id: String, invoice_number: String, amount: Number, date: Date, journal_id: String }],
  },
  { timestamps: true }
);
RetainerSchema.index({ organization_id: 1, retainer_number: 1 }, { unique: true });

// ---- cost centres ------------------------------------------------------------
const CostCentreSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    code: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
CostCentreSchema.index({ organization_id: 1, name: 1 }, { unique: true });
const CostAssignmentSchema = new Schema(
  {
    organization_id: { type: String, required: true },
    module: { type: String, required: true },
    record_id: { type: String, required: true },
    centre_id: { type: String, required: true },
  },
  { timestamps: true }
);
CostAssignmentSchema.index({ organization_id: 1, module: 1, record_id: 1 }, { unique: true });

// ---- API keys ----------------------------------------------------------------
const ApiKeySchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    jti: { type: String, required: true, unique: true },
    hint: { type: String, default: "" },
    expires_at: { type: Date, required: true },
    revoked_at: { type: Date, default: null },
    last_used_at: { type: Date, default: null },
    created_by: { type: String, default: "" },
  },
  { timestamps: true }
);

// ---- webhooks ----------------------------------------------------------------
const WebhookEndpointSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    url: { type: String, required: true },
    events: { type: [String], default: [] },
    secret: { type: String, required: true },
    active: { type: Boolean, default: true },
    failures: { type: Number, default: 0 },
    last_status: { type: String, default: "" },
    last_sent_at: { type: Date, default: null },
  },
  { timestamps: true }
);
const WebhookDeliverySchema = new Schema(
  {
    organization_id: { type: String, required: true },
    endpoint_id: { type: String, required: true, index: true },
    event: { type: String, default: "" },
    ok: { type: Boolean, default: false },
    status_code: { type: Number, default: 0 },
    error: { type: String, default: "" },
    at: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 },
  }
);

// ---- credit limits -----------------------------------------------------------
const CreditLimitSchema = new Schema(
  {
    organization_id: { type: String, required: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    customer_id: { type: String, required: true },
    customer_name: { type: String, default: "" },
    limit: { type: Number, required: true },
  },
  { timestamps: true }
);
CreditLimitSchema.index({ organization_id: 1, customer_id: 1 }, { unique: true });

// ---- automatic payment reminders -----------------------------------------------
const AutoReminderSchema = new Schema(
  {
    organization_id: { type: String, required: true, unique: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    enabled: { type: Boolean, default: false },
    // Days from the due date: -3 is three days before, 7 is a week late.
    days: { type: [Number], default: [1, 7, 14] },
    last_run_at: { type: Date, default: null },
    last_run_sent: { type: Number, default: 0 },
  },
  { timestamps: true }
);

// ---- payroll -----------------------------------------------------------------
const PayrollStaffSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    designation: { type: String, default: "" },
    pan: { type: String, default: "" },
    uan: { type: String, default: "" },
    basic: { type: Number, required: true },
    hra: { type: Number, default: 0 },
    other_allowances: { type: Number, default: 0 },
    pf_enabled: { type: Boolean, default: true },
    esi_enabled: { type: Boolean, default: false },
    professional_tax: { type: Number, default: 0 },
    tds: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
const PayrollRunSchema = new Schema(
  {
    organization_id: { type: String, required: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    month: { type: String, required: true },
    status: { type: String, enum: ["draft", "finalized"], default: "draft" },
    lines: { type: [Schema.Types.Mixed], default: [] },
    totals: { type: Schema.Types.Mixed, default: {} },
    finalized_at: { type: Date, default: null },
    finalized_by: { type: String, default: "" },
  },
  { timestamps: true, minimize: false }
);
PayrollRunSchema.index({ organization_id: 1, month: 1 }, { unique: true });

// ---- projects and time ---------------------------------------------------------
const ProjectSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    customer_id: { type: String, default: "" },
    customer_name: { type: String, default: "" },
    billing: { type: String, enum: ["hourly", "fixed"], default: "hourly" },
    hourly_rate: { type: Number, default: 0 },
    fixed_fee: { type: Number, default: 0 },
    budget_hours: { type: Number, default: 0 },
    status: { type: String, enum: ["active", "completed", "archived"], default: "active" },
  },
  { timestamps: true }
);
ProjectSchema.index({ organization_id: 1, name: 1 }, { unique: true });
const TimeEntrySchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    project_id: { type: String, required: true, index: true },
    date: { type: String, required: true },
    hours: { type: Number, required: true },
    note: { type: String, default: "" },
    billable: { type: Boolean, default: true },
    logged_by: { type: String, default: "" },
    logged_by_name: { type: String, default: "" },
    billed_invoice: { type: String, default: "" },
    billed_at: { type: Date, default: null },
  },
  { timestamps: true }
);

// ---- manufacturing -------------------------------------------------------------
const BomSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    item_id: { type: String, required: true },
    item_name: { type: String, default: "" },
    // What one finished unit takes.
    components: [{ item_id: String, item_name: String, quantity: Number }],
    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
BomSchema.index({ organization_id: 1, name: 1 }, { unique: true });
const AssemblySchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    assembly_number: { type: String, required: true },
    bom_id: { type: String, required: true },
    bom_name: { type: String, default: "" },
    item_id: { type: String, required: true },
    item_name: { type: String, default: "" },
    quantity: { type: Number, required: true },
    date: { type: String, required: true },
    unit_cost: { type: Number, default: 0 },
    total_cost: { type: Number, default: 0 },
    components: [{ item_id: String, item_name: String, quantity: Number, unit_cost: Number }],
  },
  { timestamps: true }
);
AssemblySchema.index({ organization_id: 1, assembly_number: 1 }, { unique: true });

// ---- bank rules ----------------------------------------------------------------
const BankRuleSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    account_id: { type: String, default: "" }, // a bank or cash account, or "" for any
    contains: { type: String, required: true },
    direction: { type: String, enum: ["in", "out", "any"], default: "any" },
    category_account_id: { type: String, required: true },
    category_account_name: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// ---- price lists ---------------------------------------------------------------
const PriceListSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    // Every item moves by this percent (-10 is 10% off, 5 is 5% on top), unless it has its own rate below.
    percent: { type: Number, default: 0 },
    items: [{ item_id: String, item_name: String, rate: Number }],
    customer_ids: { type: [String], default: [] },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
PriceListSchema.index({ organization_id: 1, name: 1 }, { unique: true });

// ---- recurring journals ---------------------------------------------------------
const RecurringJournalSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    frequency: { type: String, enum: ["weekly", "monthly", "quarterly", "yearly"], required: true },
    next_date: { type: String, required: true },
    anchor_day: { type: Number, default: 0 },
    end_date: { type: String, default: "" },
    lines: [{ account_id: String, account_name: String, side: String, amount: Number }],
    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
    runs: { type: Number, default: 0 },
    last_run_at: { type: Date, default: null },
    last_error: { type: String, default: "" },
  },
  { timestamps: true }
);
RecurringJournalSchema.index({ organization_id: 1, name: 1 }, { unique: true });

// ---- deferred revenue -----------------------------------------------------------
const DeferredScheduleSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    name: { type: String, required: true },
    total: { type: Number, required: true },
    deferral_account_id: { type: String, required: true },
    deferral_account_name: { type: String, default: "" },
    revenue_account_id: { type: String, required: true },
    revenue_account_name: { type: String, default: "" },
    entries: [{ date: String, amount: Number, journal_id: { type: String, default: "" }, posted_at: { type: Date, default: null } }],
    status: { type: String, enum: ["active", "completed", "cancelled"], default: "active" },
    last_error: { type: String, default: "" },
  },
  { timestamps: true }
);
DeferredScheduleSchema.index({ organization_id: 1, name: 1 }, { unique: true });

// ---- expense claims -------------------------------------------------------------
const ExpenseClaimSchema = new Schema(
  {
    organization_id: { type: String, required: true, index: true },
    admin_id: { type: Schema.Types.ObjectId, ref: "user", required: true },
    claim_number: { type: String, required: true },
    employee_name: { type: String, required: true },
    title: { type: String, required: true },
    lines: [{ date: String, description: String, account_id: String, account_name: String, amount: Number }],
    total: { type: Number, required: true },
    status: { type: String, enum: ["submitted", "approved", "rejected", "paid", "cancelled"], default: "submitted" },
    requested_by: { type: String, default: "" },
    requested_by_name: { type: String, default: "" },
    decided_by: { type: String, default: "" },
    decided_by_name: { type: String, default: "" },
    decided_at: { type: Date, default: null },
    reject_reason: { type: String, default: "" },
    approve_journal_id: { type: String, default: "" },
    pay_journal_id: { type: String, default: "" },
    paid_from_id: { type: String, default: "" },
    paid_on: { type: String, default: "" },
  },
  { timestamps: true }
);
ExpenseClaimSchema.index({ organization_id: 1, claim_number: 1 }, { unique: true });

const m = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);
module.exports = {
  CustomFieldDef: m("CustomFieldDef", CustomFieldDefSchema),
  CustomFieldValue: m("CustomFieldValue", CustomFieldValueSchema),
  ApprovalRule: m("ApprovalRule", ApprovalRuleSchema),
  ApprovalRequest: m("ApprovalRequest", ApprovalRequestSchema),
  Retainer: m("Retainer", RetainerSchema),
  WebhookEndpoint: m("WebhookEndpoint", WebhookEndpointSchema),
  WebhookDelivery: m("WebhookDelivery", WebhookDeliverySchema),
  CreditLimit: m("CreditLimit", CreditLimitSchema),
  AutoReminder: m("AutoReminder", AutoReminderSchema),
  PayrollStaff: m("PayrollStaff", PayrollStaffSchema),
  PayrollRun: m("PayrollRun", PayrollRunSchema),
  Project: m("Project", ProjectSchema),
  TimeEntry: m("TimeEntry", TimeEntrySchema),
  Bom: m("Bom", BomSchema),
  Assembly: m("Assembly", AssemblySchema),
  BankRule: m("BankRule", BankRuleSchema),
  PriceList: m("PriceList", PriceListSchema),
  RecurringJournal: m("RecurringJournal", RecurringJournalSchema),
  DeferredSchedule: m("DeferredSchedule", DeferredScheduleSchema),
  ExpenseClaim: m("ExpenseClaim", ExpenseClaimSchema),
  ApiKey: m("ApiKey", ApiKeySchema),
  CostCentre: m("CostCentre", CostCentreSchema),
  CostAssignment: m("CostAssignment", CostAssignmentSchema),
};
