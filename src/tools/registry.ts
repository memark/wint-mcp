import { WintTool } from "./types.js";
import { fallbackTool } from "./fallback.js";
import { endpointLookupTool } from "./endpoint-lookup.js";
import { invoicingTools } from "./invoicing.js";
import { incomingInvoiceTools } from "./incoming-invoices.js";
import { customerTools } from "./customers.js";
import { receiptTools } from "./receipts.js";
import { quotationTools } from "./quotations.js";
import { accountingTools } from "./accounting.js";
import { salaryTools } from "./salary.js";
import { timeReportingTools } from "./time-reporting.js";
import { companyTools } from "./company.js";
import { todoTools } from "./todos.js";
import { articleTools } from "./articles.js";
import { automationTools } from "./automations.js";

// Each value is a factory so env vars (WINT_TOOL_MODES) are re-evaluated on every call.
const moduleMap: Record<string, () => WintTool[]> = {
  invoicing: invoicingTools,
  "incoming-invoices": incomingInvoiceTools,
  customers: customerTools,
  receipts: receiptTools,
  quotations: quotationTools,
  accounting: accountingTools,
  salary: salaryTools,
  "time-reporting": timeReportingTools,
  company: companyTools,
  todos: todoTools,
  articles: articleTools,
  automations: automationTools,
};

export const MODULE_NAMES = Object.keys(moduleMap);

/**
 * The generic escape hatch (wint_api_call + wint_endpoint_lookup) is off by default.
 * Set WINT_ENABLE_FALLBACK=1 to load it; even then wint_api_call is GET-only.
 */
export function fallbackEnabled(): boolean {
  return process.env.WINT_ENABLE_FALLBACK === "1";
}

function escapeHatchTools(): WintTool[] {
  return fallbackEnabled() ? [endpointLookupTool, fallbackTool] : [];
}

export function getAllTools(): WintTool[] {
  const envModules = process.env.WINT_MODULES;

  if (!envModules || envModules.trim() === "") {
    const tools = Object.values(moduleMap).flatMap((fn) => fn());
    return [...tools, ...escapeHatchTools()];
  }

  const requested = envModules.split(",").map((s) => s.trim());
  const tools = requested.flatMap((key) => moduleMap[key]?.() ?? []);

  return [...tools, ...escapeHatchTools()];
}
