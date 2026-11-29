import { describe, it, expect, vi, beforeEach } from "vitest";
import { salaryTools } from "./salary.js";
import { domainTool } from "./test-helpers.js";

vi.mock("../auth/client.js", () => ({
  wintClient: {
    get: vi.fn().mockResolvedValue({}),
    post: vi.fn().mockResolvedValue({ ok: true }),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

import { wintClient } from "../auth/client.js";

const mockPost = vi.mocked(wintClient.post);

function getTool() {
  const tool = domainTool(salaryTools(), "wint_salary");
  if (!tool) throw new Error("wint_salary not found");
  return tool;
}

describe("wint_salary mode=approve", () => {
  beforeEach(() => vi.clearAllMocks());

  it("approves the listed persons", async () => {
    const result = await getTool().handler({
      mode: "approve",
      data: { YearAndMonth: 202601, PersonIds: [10, 11] },
    });
    expect(result.isError).toBeUndefined();
    expect(mockPost).toHaveBeenCalledWith("/api/WintSalary/Approve", {
      YearAndMonth: 202601,
      PersonIds: [10, 11],
    });
  });

  it.each([
    ["omitted", undefined],
    ["empty", []],
    ["null", null],
    ["not an array", 10],
    ["string ids", ["10"]],
    ["zero id", [0]],
    ["negative id", [-1]],
    ["fractional id", [1.5]],
  ])("refuses PersonIds %s (would approve everyone or is invalid)", async (_label, PersonIds) => {
    const result = await getTool().handler({
      mode: "approve",
      data: { YearAndMonth: 202601, PersonIds },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("PersonIds");
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("refuses a missing YearAndMonth", async () => {
    const result = await getTool().handler({ mode: "approve", data: { PersonIds: [1] } });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("YearAndMonth");
    expect(mockPost).not.toHaveBeenCalled();
  });

  it("description no longer advertises approve-all", () => {
    expect(getTool().description).not.toMatch(/if omitted, approves all/);
    expect(getTool().description).toContain("no approve-all");
  });
});
