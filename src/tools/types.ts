import { z } from "zod";
import { sanitizeErrorForOutput } from "../security.js";

export type ZodShape = Record<string, z.ZodTypeAny>;

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface WintTool {
  name: string;
  description: string;
  schema: ZodShape;
  handler: (args: Record<string, any>) => Promise<any>;
  /** MCP tool annotations; `title` is what clients show in approval prompts. */
  annotations?: ToolAnnotations;
  /** For domain tools: the WINT_TOOL_MODES name this tool belongs to (e.g. wint_receipt for wint_receipt_write). */
  baseName?: string;
  /** For domain tools: the modes this tool dispatches. */
  modes?: string[];
}

// Shared pagination params used by most list endpoints
export const paginationSchema = {
  Page: z.number().optional().describe("Page number (0-based: the first page is 0). Default 0."),
  NumPerPage: z.number().optional().describe("Results per page"),
  OrderByProperty: z.string().optional().describe("Property name to sort by"),
  OrderByDescending: z.boolean().optional().describe("Sort descending"),
} satisfies ZodShape;

export function formatError(error: any): { content: Array<{ type: "text"; text: string }>; isError: true } {
  const sanitized = sanitizeErrorForOutput(error);
  return {
    content: [{ type: "text", text: JSON.stringify(sanitized, null, 2) }],
    isError: true,
  };
}

const DEFAULT_MAX_RESULT_CHARS = 50_000;

/** Max characters of a success payload returned to the model. Override with WINT_MAX_RESULT_CHARS. */
export function maxResultChars(): number {
  const raw = process.env.WINT_MAX_RESULT_CHARS;
  if (!raw) return DEFAULT_MAX_RESULT_CHARS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`WINT_MAX_RESULT_CHARS must be a positive integer (got: ${raw})`);
  }
  return n;
}

/**
 * Serialize a success payload. Oversized payloads are cut at maxResultChars() with a trailing
 * note, so a huge list (or an embedded base64 blob) can't flood the model's context.
 */
export function formatResult(data: any): { content: Array<{ type: "text"; text: string }> } {
  const text = JSON.stringify(data, null, 2) ?? "undefined";
  const max = maxResultChars();
  if (text.length <= max) {
    return { content: [{ type: "text", text }] };
  }
  return {
    content: [
      {
        type: "text",
        text:
          text.slice(0, max) +
          `\n\n[truncated: response was ${text.length} chars, limit ${max}. The JSON above is incomplete — narrow the filters or page with NumPerPage/Page.]`,
      },
    ],
  };
}

/**
 * Merge the top-level pagination fields with the user-supplied `filters` object.
 *
 * Top-level pagination keys (Page, NumPerPage, OrderByProperty, OrderByDescending)
 * override same-named values in `filters` when provided. If a top-level key is
 * undefined, the value from `filters` (if any) passes through.
 *
 * Used by list-mode handlers to assemble GET query params.
 */
export function mergeListParams(args: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...(args.filters ?? {}) };
  if (args.Page !== undefined) out.Page = args.Page;
  if (args.NumPerPage !== undefined) out.NumPerPage = args.NumPerPage;
  if (args.OrderByProperty !== undefined) out.OrderByProperty = args.OrderByProperty;
  if (args.OrderByDescending !== undefined) out.OrderByDescending = args.OrderByDescending;
  return out;
}

// --- Domain tool factory ---

export type ModeDef = {
  /** Mode value (the string the agent supplies as `mode`) */
  name: string;
  /** One-line description shown in the parent tool description. List required/optional keys here. */
  description: string;
  /** Top-level keys the handler requires; if any is missing the call errors before any HTTP call. */
  required?: string[];
  /**
   * True if the mode only reads data. Read modes go in the `<name>` tool, everything else in
   * `<name>_write`, so a client's "always allow" on the read tool never covers a write.
   * Defaults to false (write): a new mode must be deliberately marked read-only.
   */
  readOnly?: boolean;
  /** Receives the full args object. Return raw data; the framework wraps it via formatResult. */
  handler: (args: any) => Promise<any>;
};

export interface DomainToolConfig {
  name: string;
  /** 1-line headline shown at the top of the tool description. */
  summary: string;
  modes: ModeDef[];
  /** Additional top-level schema keys (e.g. version, account, yearMonth). Use sparingly. */
  extraSchema?: ZodShape;
  /** Include the standard pagination keys (Page, NumPerPage, ...). Default: true. */
  includePagination?: boolean;
}

// --- WINT_TOOL_MODES (default-deny allowlist) ---

/** Parsed WINT_TOOL_MODES: tool name → allowed mode names, or "*" for every mode. */
export type ToolModesConfig = Map<string, string[] | "*">;

/**
 * Parse a WINT_TOOL_MODES value. Format: "wint_invoice:list,get;wint_voucher:*".
 * Throws on malformed entries, duplicate tool names, or empty mode lists, so a typo
 * fails loudly at startup instead of silently widening the allowed surface.
 */
export function parseToolModes(raw: string): ToolModesConfig {
  const out: ToolModesConfig = new Map();
  const entries = raw.split(";").map((s) => s.trim()).filter(Boolean);
  for (const entry of entries) {
    const colonIdx = entry.indexOf(":");
    if (colonIdx < 0) {
      throw new Error(`WINT_TOOL_MODES: malformed entry '${entry}' (expected 'tool:mode1,mode2' or 'tool:*')`);
    }
    const name = entry.slice(0, colonIdx).trim();
    const modes = entry
      .slice(colonIdx + 1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name) throw new Error(`WINT_TOOL_MODES: missing tool name in entry '${entry}'`);
    if (out.has(name)) throw new Error(`WINT_TOOL_MODES: tool '${name}' listed more than once`);
    if (modes.length === 0) throw new Error(`WINT_TOOL_MODES: no modes given for tool '${name}'`);
    if (modes.includes("*")) {
      if (modes.length > 1) throw new Error(`WINT_TOOL_MODES: '*' cannot be combined with other modes for '${name}'`);
      out.set(name, "*");
    } else {
      out.set(name, modes);
    }
  }
  return out;
}

/** Returns the parsed config, or null when WINT_TOOL_MODES is unset/blank (= no restriction). */
export function readToolModesEnv(): ToolModesConfig | null {
  const raw = process.env.WINT_TOOL_MODES;
  if (!raw || raw.trim() === "") return null;
  return parseToolModes(raw);
}

/**
 * Check every tool and mode named in the config against the full catalog of domain tools.
 * Throws listing every unknown tool/mode so the server refuses to start on a typo.
 */
export function validateToolModes(config: ToolModesConfig, catalog: Map<string, string[]>): void {
  const problems: string[] = [];
  for (const [tool, modes] of config) {
    const known = catalog.get(tool);
    if (!known) {
      problems.push(`unknown tool '${tool}'`);
      continue;
    }
    if (modes === "*") continue;
    for (const m of modes) {
      if (!known.includes(m)) problems.push(`unknown mode '${m}' for '${tool}' (valid: ${known.join(", ")})`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`WINT_TOOL_MODES: ${problems.join("; ")}`);
  }
}

/**
 * Allowed modes for one tool. null = no restriction (env unset).
 * When WINT_TOOL_MODES is set, tools it doesn't name get [] and are dropped (default-deny).
 */
function allowedModesFor(toolName: string): string[] | "*" | null {
  const config = readToolModesEnv();
  if (!config) return null;
  return config.get(toolName) ?? [];
}

/** Every domain tool defined so far, with its full (unfiltered) mode list. Used for validation. */
export const TOOL_CATALOG: Map<string, string[]> = new Map();

/** "wint_incoming_invoice" → "Wint incoming invoice" */
function humanize(name: string): string {
  const words = name.split("_");
  return [words[0].charAt(0).toUpperCase() + words[0].slice(1), ...words.slice(1)].join(" ");
}

/**
 * Build the mode-dispatched WintTools for one domain: `<name>` with the read-only modes and
 * `<name>_write` with the rest. Either is omitted when it has no allowed modes, so the result
 * is empty if WINT_TOOL_MODES filters out everything (including tools it doesn't name at all —
 * default-deny).
 *
 * The split exists because clients approve per tool, not per mode: with one combined tool,
 * "always allow" for a list call would also cover create/send/approve.
 *
 * Standard schema: { mode, id?, filters?, data?, options? } + pagination + per-tool extras.
 * Handler validates each mode's required keys, dispatches, and wraps the result via formatResult.
 */
export function defineDomainTool(cfg: DomainToolConfig): WintTool[] {
  TOOL_CATALOG.set(cfg.name, cfg.modes.map((m) => m.name));

  const allowed = allowedModesFor(cfg.name);
  const modes =
    allowed === null || allowed === "*" ? cfg.modes : cfg.modes.filter((m) => allowed.includes(m.name));

  const readModes = modes.filter((m) => m.readOnly === true);
  const writeModes = modes.filter((m) => m.readOnly !== true);
  const readName = cfg.name;
  const writeName = `${cfg.name}_write`;

  const tools: WintTool[] = [];
  if (readModes.length > 0) {
    tools.push(
      buildModeTool(cfg, readName, readModes, {
        title: `${humanize(cfg.name)} (read)`,
        note:
          "Read-only operations." +
          (writeModes.length > 0 ? ` Create/update/send operations are in ${writeName}.` : ""),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      }),
    );
  }
  if (writeModes.length > 0) {
    tools.push(
      buildModeTool(cfg, writeName, writeModes, {
        title: `${humanize(cfg.name)} (write)`,
        note:
          "WRITE operations: every call changes data in Wint." +
          (readModes.length > 0 ? ` Read operations are in ${readName}.` : ""),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      }),
    );
  }
  return tools;
}

function buildModeTool(
  cfg: DomainToolConfig,
  toolName: string,
  modes: ModeDef[],
  meta: { title: string; note: string; annotations: Omit<ToolAnnotations, "title"> },
): WintTool {
  // Cast: z.enum requires a non-empty tuple. Callers only pass non-empty mode lists.
  const modeNames = modes.map((m) => m.name) as [string, ...string[]];
  const modeIndex = new Map(modes.map((m) => [m.name, m]));

  const modeDocs = modes.map((m) => `- ${m.name}: ${m.description}`).join("\n");

  // Only advertise the escape hatch when it's actually loaded (WINT_ENABLE_FALLBACK=1).
  const fallbackHint =
    process.env.WINT_ENABLE_FALLBACK === "1"
      ? `\n\nIf a read operation isn't listed, call wint_endpoint_lookup for the endpoint schema and then wint_api_call (GET only) to invoke it.`
      : "";

  const description = `${cfg.summary}

${meta.note}

Modes:
${modeDocs}${fallbackHint}`;

  const schema: ZodShape = {
    mode: z.enum(modeNames).describe(`Operation to perform. One of: ${modeNames.join(", ")}.`),
    id: z
      .union([z.number(), z.string()])
      .optional()
      .describe("Resource ID. Required for modes that target a single resource (get, update, delete, action modes)."),
    filters: z
      .record(z.string(), z.any())
      .optional()
      .describe("Filter/query object for list-like modes. See mode-specific docs in the description for keys."),
    data: z
      .record(z.string(), z.any())
      .optional()
      .describe("Body object for create/update modes. See mode-specific docs in the description."),
    options: z
      .record(z.string(), z.any())
      .optional()
      .describe("Options object for action modes (send, sign, send_reminder, etc.). Mode-specific."),
    ...(cfg.includePagination !== false ? paginationSchema : {}),
    ...(cfg.extraSchema ?? {}),
  };

  return {
    name: toolName,
    description,
    schema,
    annotations: { title: meta.title, ...meta.annotations },
    baseName: cfg.name,
    modes: [...modeNames],
    handler: async (args) => {
      try {
        const def = modeIndex.get(args.mode);
        if (!def) {
          return formatError(
            new Error(`Unknown mode '${args.mode}' for ${toolName}. Allowed: ${modeNames.join(", ")}.`),
          );
        }
        for (const key of def.required ?? []) {
          const value = args[key];
          if (value === undefined || value === null) {
            return formatError(new Error(`mode='${args.mode}' requires parameter '${key}'`));
          }
        }
        const result = await def.handler(args);
        return formatResult(result);
      } catch (error) {
        return formatError(error);
      }
    },
  };
}
