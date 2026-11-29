import { z } from "zod";
import { wintClient } from "../auth/client.js";
import { ENDPOINT_INDEX } from "../generated/endpoint-index.js";
import { WintTool, formatResult, formatError } from "./types.js";
import { validateApiPath } from "../security.js";

// Extract the bracketed group names from the endpoint index, e.g. [Account], [Invoice], etc.
const GROUP_NAMES = Array.from(ENDPOINT_INDEX.matchAll(/\[([A-Za-z0-9_]+)\]/g)).map((m) => m[1]);

/**
 * Read-only escape hatch. Only loaded when WINT_ENABLE_FALLBACK=1 (see registry.ts).
 * Write methods are deliberately not exposed: the Wint API key carries the full power of
 * the user, so any write reachable here would bypass every curated-tool restriction.
 */
export const fallbackTool: WintTool = {
  name: "wint_api_call",
  annotations: { title: "Wint API call (GET only)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  description: `Read-only escape hatch — GET any Wint/Superkoll API endpoint directly. Use this only when no curated domain tool (wint_invoice, wint_receipt, wint_salary, etc.) covers your need. Write methods (POST/PUT/DELETE/PATCH) are not available.

Required: path (must start with /api/, e.g. /api/Invoice/List). Optional: params (query).

Available endpoint groups: ${GROUP_NAMES.join(", ")}.

To see specific endpoints in a group, call wint_endpoint_lookup with that group name first.`,
  schema: {
    method: z.literal("GET").optional().describe("HTTP method. Only GET is allowed."),
    path: z.string().describe("API path, e.g. /api/Invoice/List"),
    params: z.record(z.string(), z.any()).optional().describe("Query parameters (key-value pairs)"),
  },
  handler: async (args) => {
    try {
      // Defence in depth: the schema already restricts method, but handlers can be
      // invoked directly (tests, future refactors), so re-check here.
      if (args.method !== undefined && args.method !== "GET") {
        throw new Error(`wint_api_call is read-only; method '${String(args.method)}' is not allowed`);
      }
      const safePath = validateApiPath(args.path);
      const result = await wintClient.request("GET", safePath, { params: args.params });
      return formatResult(result);
    } catch (error) {
      return formatError(error);
    }
  },
};
