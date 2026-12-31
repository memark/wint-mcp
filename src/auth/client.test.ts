import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import axios, { AxiosInstance, InternalAxiosRequestConfig } from "axios";
import { WintApiClient, BASE_URL, resolveApiKey } from "./client.js";

function createMockAxios(): AxiosInstance {
  return {
    request: vi.fn().mockResolvedValue({ data: { ok: true } }),
  } as unknown as AxiosInstance;
}

describe("WintApiClient", () => {
  let mockAxios: AxiosInstance;
  let client: WintApiClient;

  beforeEach(() => {
    mockAxios = createMockAxios();
    client = new WintApiClient(mockAxios);
  });

  it("throws when env vars are missing and no injected client", () => {
    const origUser = process.env.WINT_USERNAME;
    const origKey = process.env.WINT_API_KEY;
    delete process.env.WINT_USERNAME;
    delete process.env.WINT_API_KEY;

    try {
      expect(() => new WintApiClient()).toThrow("WINT_USERNAME environment variable is required");
    } finally {
      if (origUser === undefined) delete process.env.WINT_USERNAME;
      else process.env.WINT_USERNAME = origUser;
      if (origKey === undefined) delete process.env.WINT_API_KEY;
      else process.env.WINT_API_KEY = origKey;
    }
  });

  it("calls axios.request with correct method and path for GET", async () => {
    const result = await client.get("/api/Invoice/List", { Page: 1 });
    expect(result).toEqual({ ok: true });
    expect(mockAxios.request).toHaveBeenCalledWith({
      method: "GET",
      url: "/api/Invoice/List",
      params: { Page: 1 },
      data: undefined,
    });
  });

  it("calls axios.request with correct method and data for POST", async () => {
    const body = { CustomerId: 1 };
    await client.post("/api/Invoice", body, { draft: "true" });
    expect(mockAxios.request).toHaveBeenCalledWith({
      method: "POST",
      url: "/api/Invoice",
      params: { draft: "true" },
      data: body,
    });
  });

  it("calls axios.request with correct method and data for PUT", async () => {
    const body = { Name: "Updated" };
    await client.put("/api/Customer/1", body);
    expect(mockAxios.request).toHaveBeenCalledWith({
      method: "PUT",
      url: "/api/Customer/1",
      params: undefined,
      data: body,
    });
  });

  it("calls axios.request with correct method for DELETE", async () => {
    await client.delete("/api/Invoice/abc-123");
    expect(mockAxios.request).toHaveBeenCalledWith({
      method: "DELETE",
      url: "/api/Invoice/abc-123",
      params: undefined,
      data: undefined,
    });
  });

  it("logs to stderr on each request", async () => {
    const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await client.get("/api/Invoice/List");
    expect(stderrSpy).toHaveBeenCalledWith("[wint] GET /api/Invoice/List");
    stderrSpy.mockRestore();
  });

  it("exports BASE_URL", () => {
    expect(BASE_URL).toBe("https://superkollapi.wint.se");
  });
});

// Uses a real axios instance (only the network adapter is stubbed), since query
// serialization happens inside axios and is invisible to an injected mock client.
describe("WintApiClient query serialization", () => {
  const originalAdapter = axios.defaults.adapter;
  let sentUrl: URL;

  beforeEach(() => {
    vi.stubEnv("WINT_USERNAME", "test-user");
    vi.stubEnv("WINT_API_KEY", "test-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
    axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      sentUrl = new URL(axios.getUri(config));
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends array params as repeated keys, without brackets", async () => {
    await new WintApiClient().get("/api/Invoice/List", { CustomerIds: [588562, 397799], Page: 0 });
    expect([...sentUrl.searchParams]).toEqual([
      ["CustomerIds", "588562"],
      ["CustomerIds", "397799"],
      ["Page", "0"],
    ]);
  });

  it("sends a single-element array as a plain key", async () => {
    await new WintApiClient().get("/api/Invoice/List", { CustomerIds: [588562] });
    expect([...sentUrl.searchParams]).toEqual([["CustomerIds", "588562"]]);
  });
});

describe("resolveApiKey", () => {
  const noExec = vi.fn(() => {
    throw new Error("should not be called");
  });

  beforeEach(() => {
    noExec.mockClear();
  });

  it("prefers WINT_API_KEY and skips the Keychain", () => {
    expect(resolveApiKey({ WINT_API_KEY: "envkey", WINT_USERNAME: "u" }, "darwin", noExec)).toBe("envkey");
    expect(noExec).not.toHaveBeenCalled();
  });

  it("reads from the Keychain via execFile with default service", () => {
    const exec = vi.fn(() => "s3cret\n");
    expect(resolveApiKey({ WINT_USERNAME: "alice" }, "darwin", exec)).toBe("s3cret");
    expect(exec).toHaveBeenCalledWith("/usr/bin/security", [
      "find-generic-password", "-s", "wint-mcp", "-a", "alice", "-w",
    ]);
  });

  it("honours WINT_KEYCHAIN_SERVICE", () => {
    const exec = vi.fn(() => "k\n");
    resolveApiKey({ WINT_USERNAME: "alice", WINT_KEYCHAIN_SERVICE: "wint-prod" }, "darwin", exec);
    expect(exec.mock.calls[0][1]).toContain("wint-prod");
  });

  it("passes the username as a single argv entry (no shell interpolation)", () => {
    const exec = vi.fn(() => "k\n");
    resolveApiKey({ WINT_USERNAME: "a; rm -rf ~" }, "darwin", exec);
    expect(exec.mock.calls[0][1]).toContain("a; rm -rf ~");
  });

  it("gives an actionable error when the Keychain item is missing, without leaking stderr", () => {
    const exec = vi.fn(() => {
      throw new Error("security: SecKeychainSearchCopyNext: internal detail");
    });
    let msg = "";
    try {
      resolveApiKey({ WINT_USERNAME: "alice" }, "darwin", exec);
    } catch (e) {
      msg = String(e);
    }
    expect(msg).toContain("security add-generic-password -s wint-mcp -a alice -w");
    expect(msg).not.toContain("internal detail");
  });

  it("rejects an empty Keychain item", () => {
    expect(() => resolveApiKey({ WINT_USERNAME: "alice" }, "darwin", () => "\n")).toThrow(/is empty/);
  });

  it("requires WINT_USERNAME for the Keychain lookup", () => {
    expect(() => resolveApiKey({}, "darwin", noExec)).toThrow(/WINT_USERNAME/);
  });

  it("errors off macOS when WINT_API_KEY is unset", () => {
    expect(() => resolveApiKey({ WINT_USERNAME: "alice" }, "linux", noExec)).toThrow(/only supported on macOS/);
    expect(noExec).not.toHaveBeenCalled();
  });
});
