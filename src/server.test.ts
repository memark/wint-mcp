import { describe, it, expect, vi, afterEach } from "vitest";
import { createServer } from "./server.js";

vi.mock("./auth/client.js", () => ({
  wintClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    request: vi.fn(),
  },
}));

describe("createServer", () => {
  const origModes = process.env.WINT_TOOL_MODES;

  afterEach(() => {
    if (origModes === undefined) delete process.env.WINT_TOOL_MODES;
    else process.env.WINT_TOOL_MODES = origModes;
    vi.restoreAllMocks();
  });

  it("returns an McpServer instance", () => {
    const server = createServer();
    expect(server).toBeDefined();
    expect(typeof server.tool).toBe("function");
    expect(typeof server.connect).toBe("function");
  });

  it("registers tools without throwing", () => {
    expect(() => createServer()).not.toThrow();
  });

  it("refuses to start on a typo'd WINT_TOOL_MODES tool name", () => {
    process.env.WINT_TOOL_MODES = "wint_invoices:list";
    expect(() => createServer()).toThrow(/unknown tool 'wint_invoices'/);
  });

  it("warns on stderr when WINT_TOOL_MODES is unset", () => {
    delete process.env.WINT_TOOL_MODES;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    createServer();
    expect(spy.mock.calls.some(([msg]) => String(msg).includes("WINT_TOOL_MODES is unset"))).toBe(true);
  });

  it("does not warn when WINT_TOOL_MODES is set", () => {
    process.env.WINT_TOOL_MODES = "wint_invoice:list";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    createServer();
    expect(spy.mock.calls.some(([msg]) => String(msg).includes("WINT_TOOL_MODES is unset"))).toBe(false);
  });
});
