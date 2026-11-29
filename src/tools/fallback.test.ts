import { describe, it, expect, vi, beforeEach } from "vitest";
import { fallbackTool } from "./fallback.js";

vi.mock("../auth/client.js", () => ({
  wintClient: {
    request: vi.fn().mockResolvedValue({ Items: [] }),
  },
}));

import { wintClient } from "../auth/client.js";

const mockRequest = vi.mocked(wintClient.request);

describe("fallbackTool (wint_api_call)", () => {
  beforeEach(() => {
    mockRequest.mockClear();
    mockRequest.mockResolvedValue({ Items: [] });
  });

  it("passes through a valid /api/ call", async () => {
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/api/Invoice/List",
      params: { Page: 1 },
    });
    expect(mockRequest).toHaveBeenCalledWith("GET", "/api/Invoice/List", {
      params: { Page: 1 },
    });
    expect(result.content[0].text).toContain("Items");
  });

  it("rejects path traversal (../)", async () => {
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/api/../etc/passwd",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("forbidden sequence");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("rejects paths not starting with /api/", async () => {
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/etc/passwd",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("must start with /api/");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("rejects double-slash paths", async () => {
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/api//Invoice",
    });
    expect(result.isError).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("rejects backslash paths", async () => {
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/api/Invoice\\List",
    });
    expect(result.isError).toBe(true);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("defaults to GET when method is omitted", async () => {
    await fallbackTool.handler({ path: "/api/Invoice/List" });
    expect(mockRequest).toHaveBeenCalledWith("GET", "/api/Invoice/List", { params: undefined });
  });

  it.each(["POST", "PUT", "DELETE", "PATCH"])("rejects %s (read-only)", async (method) => {
    const result = await fallbackTool.handler({
      method,
      path: "/api/IncomingInvoice/UpdatePaymentDetails/1",
      body: { Bankgiro: "123-4567" },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("read-only");
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("never forwards a body even if one is supplied", async () => {
    await fallbackTool.handler({ method: "GET", path: "/api/Invoice/List", body: { x: 1 } });
    expect(mockRequest).toHaveBeenCalledWith("GET", "/api/Invoice/List", { params: undefined });
  });

  it("schema only exposes GET", () => {
    expect(fallbackTool.schema.method.safeParse("GET").success).toBe(true);
    expect(fallbackTool.schema.method.safeParse("POST").success).toBe(false);
    expect(fallbackTool.schema).not.toHaveProperty("body");
  });

  it("returns formatError on API failure", async () => {
    mockRequest.mockRejectedValue({
      response: { status: 500, data: { Message: "Server error" } },
    });
    const result = await fallbackTool.handler({
      method: "GET",
      path: "/api/Invoice/List",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Server error");
  });

  describe("description", () => {
    it("does not inline the full ENDPOINT_INDEX", () => {
      // Regression guard: prior versions inlined the ~30KB endpoint index here,
      // paid per-session in tokens. The index now lives behind wint_endpoint_lookup.
      expect(fallbackTool.description).not.toContain("FULL ENDPOINT INDEX");
      expect(fallbackTool.description.length).toBeLessThan(5000);
    });

    it("lists available endpoint groups and points to wint_endpoint_lookup", () => {
      expect(fallbackTool.description).toContain("Available endpoint groups:");
      expect(fallbackTool.description).toContain("Invoice");
      expect(fallbackTool.description).toContain("wint_endpoint_lookup");
    });

    it("documents the /api/ path requirement", () => {
      expect(fallbackTool.description).toContain("/api/");
    });
  });
});
