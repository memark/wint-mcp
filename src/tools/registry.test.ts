import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getAllTools, MODULE_NAMES } from "./registry.js";
import { domainTool } from "./test-helpers.js";

vi.mock("../auth/client.js", () => ({
  wintClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    request: vi.fn(),
  },
}));

describe("getAllTools", () => {
  const originalModules = process.env.WINT_MODULES;
  const originalToolModes = process.env.WINT_TOOL_MODES;
  const originalFallback = process.env.WINT_ENABLE_FALLBACK;

  beforeEach(() => {
    delete process.env.WINT_ENABLE_FALLBACK;
  });

  afterEach(() => {
    if (originalModules === undefined) delete process.env.WINT_MODULES;
    else process.env.WINT_MODULES = originalModules;
    if (originalToolModes === undefined) delete process.env.WINT_TOOL_MODES;
    else process.env.WINT_TOOL_MODES = originalToolModes;
    if (originalFallback === undefined) delete process.env.WINT_ENABLE_FALLBACK;
    else process.env.WINT_ENABLE_FALLBACK = originalFallback;
  });

  describe("without WINT_MODULES (default)", () => {
    beforeEach(() => {
      delete process.env.WINT_MODULES;
      delete process.env.WINT_TOOL_MODES;
    });

    it("returns 30 tools for 16 domains (read/write split; escape hatch off by default)", () => {
      const tools = getAllTools();
      expect(tools.length).toBe(30);
      expect(new Set(tools.map((t) => t.baseName)).size).toBe(16);
    });

    it("has no duplicate tool names", () => {
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      const unique = new Set(names);
      expect(unique.size).toBe(names.length);
    });

    it("all tool names match wint_<name> snake_case", () => {
      const tools = getAllTools();
      for (const tool of tools) {
        expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      }
    });

    it("all tools have a description", () => {
      const tools = getAllTools();
      for (const tool of tools) {
        expect(tool.description.length).toBeGreaterThan(0);
      }
    });

    it("all tools have a handler function", () => {
      const tools = getAllTools();
      for (const tool of tools) {
        expect(typeof tool.handler).toBe("function");
      }
    });

    it("all tools have a schema object", () => {
      const tools = getAllTools();
      for (const tool of tools) {
        expect(typeof tool.schema).toBe("object");
      }
    });

    it("does not include wint_api_call", () => {
      const names = getAllTools().map((t) => t.name);
      expect(names).not.toContain("wint_api_call");
    });

    it("does not include wint_endpoint_lookup", () => {
      const names = getAllTools().map((t) => t.name);
      expect(names).not.toContain("wint_endpoint_lookup");
    });

    it("domain tool descriptions do not advertise the escape hatch", () => {
      for (const tool of getAllTools()) {
        expect(tool.description).not.toContain("wint_api_call");
      }
    });

    it("includes all expected domain tools", () => {
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      const expected = [
        "wint_invoice",
        "wint_incoming_invoice",
        "wint_customer",
        "wint_receipt",
        "wint_quotation",
        "wint_chart_of_accounts",
        "wint_voucher",
        "wint_financial_report",
        "wint_salary",
        "wint_time_reporting",
        "wint_company",
        "wint_todo",
        "wint_article",
        "wint_customer_automation_rule",
        "wint_supplier_rule",
        "wint_wintcard_rule",
      ];
      for (const name of expected) {
        expect(names).toContain(name);
      }
    });
  });

  describe("with WINT_MODULES set", () => {
    beforeEach(() => {
      delete process.env.WINT_TOOL_MODES;
    });

    it("loads only the specified module", () => {
      process.env.WINT_MODULES = "receipts";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toEqual(["wint_receipt", "wint_receipt_write"]);
      expect(names).not.toContain("wint_invoice");
      expect(names).not.toContain("wint_customer");
    });

    it("loads multiple modules", () => {
      process.env.WINT_MODULES = "receipts,invoicing";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("wint_receipt");
      expect(names).toContain("wint_invoice");
    });

    it("silently ignores unknown module names", () => {
      process.env.WINT_MODULES = "receipts,nonexistent";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toEqual(["wint_receipt", "wint_receipt_write"]);
    });

    it("trims whitespace around module names", () => {
      process.env.WINT_MODULES = " receipts , invoicing ";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("wint_receipt");
      expect(names).toContain("wint_invoice");
    });

    it("loads accounting module = 3 tools (split)", () => {
      process.env.WINT_MODULES = "accounting";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("wint_chart_of_accounts");
      expect(names).toContain("wint_voucher");
      expect(names).toContain("wint_financial_report");
    });

    it("loads automations module = 3 tools (split)", () => {
      process.env.WINT_MODULES = "automations";
      const tools = getAllTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("wint_customer_automation_rule");
      expect(names).toContain("wint_supplier_rule");
      expect(names).toContain("wint_wintcard_rule");
    });

    it("returns no tools when no modules match", () => {
      process.env.WINT_MODULES = "nonexistent";
      expect(getAllTools()).toHaveLength(0);
    });
  });

  describe("with WINT_ENABLE_FALLBACK=1", () => {
    beforeEach(() => {
      delete process.env.WINT_MODULES;
      delete process.env.WINT_TOOL_MODES;
      process.env.WINT_ENABLE_FALLBACK = "1";
    });

    it("adds wint_endpoint_lookup + wint_api_call (32 tools)", () => {
      const names = getAllTools().map((t) => t.name);
      expect(names).toHaveLength(32);
      expect(names).toContain("wint_api_call");
      expect(names).toContain("wint_endpoint_lookup");
    });

    it("adds them alongside a WINT_MODULES selection", () => {
      process.env.WINT_MODULES = "receipts";
      const names = getAllTools().map((t) => t.name);
      expect(names).toEqual(["wint_receipt", "wint_receipt_write", "wint_endpoint_lookup", "wint_api_call"]);
    });

    it("domain tool descriptions mention the GET-only escape hatch", () => {
      const invoice = getAllTools().find((t) => t.name === "wint_invoice")!;
      expect(invoice.description).toContain("wint_api_call (GET only)");
    });

    it.each(["true", "yes", "0", ""])("only the exact value '1' enables it (got %j)", (v) => {
      process.env.WINT_ENABLE_FALLBACK = v;
      const names = getAllTools().map((t) => t.name);
      expect(names).not.toContain("wint_api_call");
    });
  });

  describe("with WINT_TOOL_MODES set", () => {
    beforeEach(() => {
      delete process.env.WINT_MODULES;
    });

    it("filters modes within a tool (description lists only allowed modes)", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list,get";
      const tools = getAllTools();
      const invoice = tools.find((t) => t.name === "wint_invoice");
      expect(invoice).toBeDefined();
      expect(invoice!.description).toContain("- list:");
      expect(invoice!.description).toContain("- get:");
      expect(invoice!.description).not.toContain("- create:");
      expect(invoice!.description).not.toContain("- send:");
    });

    it("rejects calls to filtered-out modes at handler level", async () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list,get";
      const tools = getAllTools();
      const invoice = tools.find((t) => t.name === "wint_invoice")!;
      const result = await invoice.handler({ mode: "send", id: 1, options: {} });
      // Since 'send' isn't in the filtered enum, the handler either treats it as
      // unknown mode or returns an error.
      expect(result.isError).toBe(true);
    });

    it("default-deny: tools not named are dropped", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list";
      const names = getAllTools().map((t) => t.name);
      expect(names).toEqual(["wint_invoice"]);
    });

    it("default-deny: naming one tool does not leave wint_salary approve reachable", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list,get";
      const names = getAllTools().map((t) => t.name);
      expect(names).not.toContain("wint_salary");
    });

    it("'*' allows every mode of a tool", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:*";
      const invoice = domainTool(getAllTools(), "wint_invoice")!;
      for (const m of ["list", "get", "create", "update", "delete", "send", "send_reminder", "pdf"]) {
        expect(invoice.description).toContain(`- ${m}:`);
      }
    });

    it("throws on an unknown tool name (typo)", () => {
      process.env.WINT_TOOL_MODES = "wint_invoices:list";
      expect(() => getAllTools()).toThrow(/unknown tool 'wint_invoices'/);
    });

    it("throws on an unknown mode name", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list,nonexistent_mode";
      expect(() => getAllTools()).toThrow(/unknown mode 'nonexistent_mode' for 'wint_invoice'/);
    });

    it("reports every problem at once", () => {
      process.env.WINT_TOOL_MODES = "wint_nope:list;wint_invoice:bogus";
      expect(() => getAllTools()).toThrow(/unknown tool 'wint_nope'.*unknown mode 'bogus'/);
    });

    it("throws on a malformed entry with no colon", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice";
      expect(() => getAllTools()).toThrow(/malformed entry/);
    });

    it("throws on an empty mode list", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:";
      expect(() => getAllTools()).toThrow(/no modes given/);
    });

    it("throws on a duplicated tool", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list;wint_invoice:get";
      expect(() => getAllTools()).toThrow(/more than once/);
    });

    it("throws when '*' is mixed with explicit modes", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:*,list";
      expect(() => getAllTools()).toThrow(/cannot be combined/);
    });

    it("validates tool names even when their module isn't loaded", () => {
      process.env.WINT_MODULES = "receipts";
      process.env.WINT_TOOL_MODES = "wint_receipt:list;wint_salry:report";
      expect(() => getAllTools()).toThrow(/unknown tool 'wint_salry'/);
    });

    it("accepts a known tool whose module isn't loaded (just not exposed)", () => {
      process.env.WINT_MODULES = "receipts";
      process.env.WINT_TOOL_MODES = "wint_receipt:list;wint_salary:report";
      expect(getAllTools().map((t) => t.name)).toEqual(["wint_receipt"]);
    });

    it("blank WINT_TOOL_MODES means no restriction", () => {
      process.env.WINT_TOOL_MODES = "   ";
      expect(getAllTools()).toHaveLength(30);
    });

    it("filters multiple tools independently", () => {
      process.env.WINT_TOOL_MODES = "wint_invoice:list;wint_voucher:get";
      const tools = getAllTools();
      const invoice = tools.find((t) => t.name === "wint_invoice");
      const voucher = tools.find((t) => t.name === "wint_voucher");
      expect(invoice).toBeDefined();
      expect(voucher).toBeDefined();
      expect(invoice!.description).toContain("- list:");
      expect(invoice!.description).not.toContain("- get:");
      expect(voucher!.description).toContain("- get:");
      expect(voucher!.description).not.toContain("- list:");
    });

    it("trims whitespace around tool names and modes", () => {
      process.env.WINT_TOOL_MODES = " wint_invoice : list , get ; wint_voucher : list ";
      const tools = getAllTools();
      const invoice = tools.find((t) => t.name === "wint_invoice");
      expect(invoice).toBeDefined();
      expect(invoice!.description).toContain("- list:");
      expect(invoice!.description).toContain("- get:");
    });
  });

  describe("MODULE_NAMES", () => {
    it("exports all module keys", () => {
      expect(MODULE_NAMES).toContain("invoicing");
      expect(MODULE_NAMES).toContain("incoming-invoices");
      expect(MODULE_NAMES).toContain("customers");
      expect(MODULE_NAMES).toContain("receipts");
      expect(MODULE_NAMES).toContain("quotations");
      expect(MODULE_NAMES).toContain("accounting");
      expect(MODULE_NAMES).toContain("salary");
      expect(MODULE_NAMES).toContain("time-reporting");
      expect(MODULE_NAMES).toContain("company");
      expect(MODULE_NAMES).toContain("todos");
      expect(MODULE_NAMES).toContain("articles");
      expect(MODULE_NAMES).toContain("automations");
      expect(MODULE_NAMES).toHaveLength(12);
    });
  });
});

describe("read/write split", () => {
  const originalToolModes = process.env.WINT_TOOL_MODES;
  const originalModules = process.env.WINT_MODULES;

  beforeEach(() => {
    delete process.env.WINT_MODULES;
    delete process.env.WINT_TOOL_MODES;
    delete process.env.WINT_ENABLE_FALLBACK;
  });

  afterEach(() => {
    if (originalToolModes === undefined) delete process.env.WINT_TOOL_MODES;
    else process.env.WINT_TOOL_MODES = originalToolModes;
    if (originalModules === undefined) delete process.env.WINT_MODULES;
    else process.env.WINT_MODULES = originalModules;
  });

  it("puts every mode in exactly one tool", () => {
    const seen = new Map<string, string>();
    for (const tool of getAllTools()) {
      for (const mode of tool.modes ?? []) {
        const key = `${tool.baseName}:${mode}`;
        expect(seen.has(key), `${key} in both ${seen.get(key)} and ${tool.name}`).toBe(false);
        seen.set(key, tool.name);
      }
    }
    expect(seen.size).toBeGreaterThan(0);
  });

  it("names and annotates read and write tools", () => {
    for (const tool of getAllTools()) {
      const isWrite = tool.name.endsWith("_write");
      expect(tool.name).toBe(isWrite ? `${tool.baseName}_write` : tool.baseName);
      expect(tool.annotations?.readOnlyHint).toBe(!isWrite);
      expect(tool.annotations?.destructiveHint).toBe(isWrite);
      expect(tool.annotations?.title).toMatch(isWrite ? /\(write\)$/ : /\(read\)$/);
    }
  });

  it("titles are human-readable", () => {
    const names = new Map(getAllTools().map((t) => [t.name, t.annotations?.title]));
    expect(names.get("wint_receipt")).toBe("Wint receipt (read)");
    expect(names.get("wint_incoming_invoice_write")).toBe("Wint incoming invoice (write)");
  });

  it("read tools never issue PUT/DELETE, and POST only to report endpoints", async () => {
    // Exercise every read mode with plausible args; whatever the handler does, it must not
    // write. FinancialReports endpoints are POST-for-query and explicitly allowed.
    const { wintClient } = await import("../auth/client.js");
    const mocks = wintClient as unknown as Record<string, ReturnType<typeof vi.fn>>;
    for (const fn of Object.values(mocks)) fn.mockReset().mockResolvedValue({ Items: [] });

    const args = {
      id: 1, account: 1930, year: 2026, yearMonth: "2026-11", companyId: 1, SearchStr: "x",
      query: "x", searchName: "x", startYear: 2026, startMonth: 1, endYear: 2026, endMonth: 2,
      data: { Columns: [] }, filters: {},
    };
    const readTools = getAllTools().filter((t) => t.annotations?.readOnlyHint);
    expect(readTools.length).toBeGreaterThan(0);
    for (const tool of readTools) {
      for (const mode of tool.modes ?? []) {
        await tool.handler({ ...args, mode });
      }
    }
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
    for (const [path] of mocks.post.mock.calls) {
      expect(path).toMatch(/^\/api\/FinancialReports\//);
    }
  });

  it("read tool rejects a write mode at handler level", async () => {
    const { wintClient } = await import("../auth/client.js");
    const post = wintClient.post as unknown as ReturnType<typeof vi.fn>;
    post.mockReset();
    const read = getAllTools().find((t) => t.name === "wint_invoice")!;
    const result = await read.handler({ mode: "send", id: 1 });
    expect(result.isError).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it("allowlisting only reads exposes only the read tool", () => {
    process.env.WINT_TOOL_MODES = "wint_receipt:list,get";
    expect(getAllTools().map((t) => t.name)).toEqual(["wint_receipt"]);
  });

  it("allowlisting only writes exposes only the write tool", () => {
    process.env.WINT_TOOL_MODES = "wint_receipt:create";
    const tools = getAllTools();
    expect(tools.map((t) => t.name)).toEqual(["wint_receipt_write"]);
    expect(tools[0].description).not.toContain("Read operations are in");
  });

  it("descriptions point at the sibling tool when both exist", () => {
    process.env.WINT_TOOL_MODES = "wint_receipt:list,create";
    const [read, write] = getAllTools();
    expect(read.description).toContain("are in wint_receipt_write");
    expect(write.description).toContain("Read operations are in wint_receipt.");
  });
});
