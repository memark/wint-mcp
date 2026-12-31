import axios, { AxiosInstance } from "axios";
import { execFileSync } from "node:child_process";

export const BASE_URL = "https://superkollapi.wint.se";

const REQUEST_TIMEOUT = 30_000;

export const DEFAULT_KEYCHAIN_SERVICE = "wint-mcp";

type ExecFn = (file: string, args: string[]) => string;

const defaultExec: ExecFn = (file, args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });

/**
 * Resolve the Wint API key. Order:
 *   1. WINT_API_KEY env var (kept for non-macOS / CI use).
 *   2. macOS Keychain generic password: service WINT_KEYCHAIN_SERVICE (default "wint-mcp"),
 *      account WINT_USERNAME. Create it once with:
 *        security add-generic-password -s wint-mcp -a <username> -w
 * Uses execFile (no shell), so the username/service can't inject commands.
 */
export function resolveApiKey(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exec: ExecFn = defaultExec,
): string {
  if (env.WINT_API_KEY) return env.WINT_API_KEY;

  const username = env.WINT_USERNAME;
  if (!username) {
    throw new Error("WINT_USERNAME environment variable is required");
  }
  if (platform !== "darwin") {
    throw new Error("WINT_API_KEY is not set (Keychain lookup is only supported on macOS)");
  }

  const service = env.WINT_KEYCHAIN_SERVICE || DEFAULT_KEYCHAIN_SERVICE;
  let out: string;
  try {
    out = exec("/usr/bin/security", ["find-generic-password", "-s", service, "-a", username, "-w"]);
  } catch {
    // Don't echo the child's stderr: keep the message predictable and free of keychain internals.
    throw new Error(
      `WINT_API_KEY is not set and no Keychain item was found for service '${service}', account '${username}'. ` +
        `Create one with: security add-generic-password -s ${service} -a ${username} -w`,
    );
  }
  const key = out.replace(/\r?\n$/, "");
  if (!key) {
    throw new Error(`Keychain item for service '${service}', account '${username}' is empty`);
  }
  return key;
}

export class WintApiClient {
  private client: AxiosInstance;

  constructor(injectedClient?: AxiosInstance) {
    if (injectedClient) {
      this.client = injectedClient;
      return;
    }

    const username = process.env.WINT_USERNAME;
    if (!username) {
      throw new Error("WINT_USERNAME environment variable is required");
    }
    const apiKey = resolveApiKey();

    this.client = axios.create({
      baseURL: BASE_URL,
      auth: { username, password: apiKey },
      timeout: REQUEST_TIMEOUT,
      // Send arrays as repeated keys (Ids=1&Ids=2). The axios default (Ids[]=1) is silently
      // ignored by the Wint API, which then returns the unfiltered list.
      paramsSerializer: { indexes: null },
    });
  }

  async request<T = any>(
    method: string,
    path: string,
    options?: {
      params?: Record<string, any>;
      data?: any;
    }
  ): Promise<T> {
    console.error(`[wint] ${method} ${path}`);
    const response = await this.client.request<T>({
      method,
      url: path,
      params: options?.params,
      data: options?.data,
    });
    return response.data;
  }

  async get<T = any>(path: string, params?: Record<string, any>): Promise<T> {
    return this.request<T>("GET", path, { params });
  }

  async post<T = any>(path: string, data?: any, params?: Record<string, any>): Promise<T> {
    return this.request<T>("POST", path, { data, params });
  }

  async put<T = any>(path: string, data?: any, params?: Record<string, any>): Promise<T> {
    return this.request<T>("PUT", path, { data, params });
  }

  async delete<T = any>(path: string, params?: Record<string, any>): Promise<T> {
    return this.request<T>("DELETE", path, { params });
  }
}

let _wintClient: WintApiClient | null = null;

export function getWintClient(): WintApiClient {
  if (!_wintClient) {
    _wintClient = new WintApiClient();
  }
  return _wintClient;
}

/** @deprecated Use getWintClient() instead — kept for backward compat during migration */
export const wintClient: WintApiClient = new Proxy({} as WintApiClient, {
  get(_target, prop) {
    return (getWintClient() as any)[prop];
  },
});
