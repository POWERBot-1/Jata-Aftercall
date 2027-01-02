/**
 * What each MJENGO OS section actually shows today.
 *
 * One list for the public pages and the not-yet-subscribed workspace screen, so a buyer can see
 * the contents of the plan before paying. Every line must match what the page under
 * app/dashboard/mjengo/[businessId]/ renders; do not advertise a screen that is not there.
 * Static text only: nothing here reads tenant data or grants access.
 */
import { MJENGO_MODULES } from "./navigation";

export type MjengoModuleKey = (typeof MJENGO_MODULES)[number]["key"];

export const MJENGO_FEATURES: Record<MjengoModuleKey, readonly string[]> = {
  overview: [
    "Last 30 days of till sales and unpaid balances",
    "Stock items and those at or below reorder level",
    "Suppliers, open purchase orders, customer credit and recent journals",
  ],
  sales: ["Revenue and unpaid balance for the last 30 days", "Recent till sales with receipt, total, paid and balance", "Storefront orders and their status"],
  inventory: ["Stock on hand for each item", "Reorder levels", "Low and out-of-stock flags"],
  procurement: ["Supplier count and amount payable", "Open purchase orders", "Requisitions awaiting a decision"],
  customers: ["Customer credit balances and limits", "Amount receivable and overdue invoices", "Open invoices"],
  accounting: ["Recent journals and their status", "Accounting periods", "Ledger integrity check"],
  workforce: ["Staff list with role and location", "Draft payroll runs with gross, deductions and net (business owner only)"],
  reports: ["30-day revenue and unpaid till sales", "Customer receivable and stock levels", "Journal count and ledger integrity"],
  settings: ["Plan terms and subscription status", "Renewal through the verified checkout"],
};
