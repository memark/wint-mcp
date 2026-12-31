import { describe, it, expect, afterEach } from "vitest";
import { formatResult, formatError, paginationSchema } from "./types.js";

describe("paginationSchema", () => {
  it("documents Page as 0-based, matching the Wint API", () => {
    expect(paginationSchema.Page.description).toContain("0-based");
  });
});

describe("formatResult", () => {
  it("wraps data in MCP text content", () => {
    const result = formatResult({ Id: 1, Name: "Test" });
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");
    expect(JSON.parse(result.content[0].text)).toEqual({ Id: 1, Name: "Test" });
  });

  it("handles arrays", () => {
    const result = formatResult([1, 2, 3]);
    expect(JSON.parse(result.content[0].text)).toEqual([1, 2, 3]);
  });

  it("handles null", () => {
    const result = formatResult(null);
    expect(result.content[0].text).toBe("null");
  });

  describe("size cap", () => {
    const orig = process.env.WINT_MAX_RESULT_CHARS;
    afterEach(() => {
      if (orig === undefined) delete process.env.WINT_MAX_RESULT_CHARS;
      else process.env.WINT_MAX_RESULT_CHARS = orig;
    });

    it("truncates payloads over the default 50k chars with a note", () => {
      delete process.env.WINT_MAX_RESULT_CHARS;
      const big = { Data: "A".repeat(200_000) };
      const text = formatResult(big).content[0].text;
      expect(text.length).toBeLessThan(50_500);
      expect(text).toContain("[truncated: response was");
      expect(text).toContain("limit 50000");
    });

    it("leaves payloads at or under the limit untouched", () => {
      process.env.WINT_MAX_RESULT_CHARS = "100";
      const text = formatResult({ a: 1 }).content[0].text;
      expect(JSON.parse(text)).toEqual({ a: 1 });
    });

    it("honours WINT_MAX_RESULT_CHARS", () => {
      process.env.WINT_MAX_RESULT_CHARS = "20";
      const text = formatResult({ Items: Array.from({ length: 50 }, (_, i) => i) }).content[0].text;
      expect(text.startsWith(JSON.stringify({ Items: [] }, null, 2).slice(0, 10))).toBe(true);
      expect(text).toContain("limit 20");
    });

    it("rejects an invalid WINT_MAX_RESULT_CHARS", () => {
      process.env.WINT_MAX_RESULT_CHARS = "lots";
      expect(() => formatResult({})).toThrow(/positive integer/);
    });
  });
});

describe("formatError", () => {
  it("returns isError: true", () => {
    const result = formatError(new Error("test"));
    expect(result.isError).toBe(true);
  });

  it("returns correct MCP content shape", () => {
    const result = formatError({ response: { status: 400, data: { Message: "Bad" } } });
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.status).toBe(400);
    expect(parsed.message).toBe("Bad");
  });

  it("never leaks auth credentials", () => {
    const error = {
      response: { status: 500, data: { message: "Error" } },
      config: {
        auth: { username: "admin", password: "hunter2" },
        baseURL: "https://internal.host",
        headers: { Authorization: "Basic abc123" },
      },
    };
    const result = formatError(error);
    const text = result.content[0].text;
    expect(text).not.toContain("admin");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("internal.host");
    expect(text).not.toContain("abc123");
  });

  it("handles non-response errors", () => {
    const result = formatError("something failed");
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed.error).toBe(true);
    expect(parsed.message).toBe("something failed");
  });
});
