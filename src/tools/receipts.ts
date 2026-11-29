import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { wintClient } from "../auth/client.js";
import { WintTool, defineDomainTool, mergeListParams } from "./types.js";
import { sanitizePathParam } from "../security.js";

// --- File input helper ---
// Lets callers pass EITHER a local filesystem path (preferred — the server reads
// and base64-encodes, so the model never has to spend tokens on file content),
// OR a pre-encoded base64 string (for synthesized files that don't exist on disk).

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".bmp": "image/bmp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".pdf": "application/pdf",
};

function guessContentType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  return CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
}

export interface FileInput {
  filePath?: string;
  base64Content?: string;
  contentType?: string;
  fileName?: string;
}

// --- filePath sandbox ---
// The server process can read anything the user can, and the model choosing the path may be
// prompt-injected. So filePath is disabled unless WINT_ALLOWED_UPLOAD_DIRS names one or more
// root directories; the resolved file (after following symlinks) must live under one of them,
// carry a known receipt extension, and be under the size cap.

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function maxUploadBytes(): number {
  const raw = process.env.WINT_MAX_UPLOAD_BYTES;
  if (!raw) return DEFAULT_MAX_UPLOAD_BYTES;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`WINT_MAX_UPLOAD_BYTES must be a positive integer (got: ${raw})`);
  }
  return n;
}

/** Real paths of the configured upload roots. Empty array = filePath disabled. */
async function allowedUploadDirs(): Promise<string[]> {
  const raw = process.env.WINT_ALLOWED_UPLOAD_DIRS;
  if (!raw) return [];
  const dirs = raw.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) {
      throw new Error(`WINT_ALLOWED_UPLOAD_DIRS entries must be absolute (got: ${dir})`);
    }
    let real: string;
    try {
      real = await fs.realpath(dir);
    } catch {
      throw new Error(`WINT_ALLOWED_UPLOAD_DIRS entry does not exist: ${dir}`);
    }
    if (real === path.parse(real).root) {
      throw new Error(`WINT_ALLOWED_UPLOAD_DIRS must not include the filesystem root`);
    }
    out.push(real);
  }
  return out;
}

function isWithin(file: string, dir: string): boolean {
  return file.startsWith(dir + path.sep);
}

async function readAllowedFile(filePath: string): Promise<Buffer> {
  if (!path.isAbsolute(filePath)) {
    throw new Error(
      `filePath must be an absolute path (got: ${filePath}). Relative paths resolve against the MCP server's working directory, which is rarely what you want — pass the full path instead.`,
    );
  }
  const dirs = await allowedUploadDirs();
  if (dirs.length === 0) {
    throw new Error(
      "filePath uploads are disabled. Set WINT_ALLOWED_UPLOAD_DIRS to the directories receipts may be read from, or pass base64Content instead.",
    );
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!(ext in CONTENT_TYPE_BY_EXT)) {
    throw new Error(
      `filePath extension '${ext || "(none)"}' is not allowed. Allowed: ${Object.keys(CONTENT_TYPE_BY_EXT).join(", ")}`,
    );
  }
  // Resolve symlinks before the prefix check so a link inside an allowed dir can't point out of it.
  const real = await fs.realpath(filePath);
  if (!dirs.some((d) => isWithin(real, d))) {
    throw new Error(`filePath is outside WINT_ALLOWED_UPLOAD_DIRS: ${filePath}`);
  }
  if (path.extname(real).toLowerCase() !== ext) {
    throw new Error(`filePath resolves to a file with a different extension: ${filePath}`);
  }
  const fh = await fs.open(real, "r");
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) throw new Error(`filePath is not a regular file: ${filePath}`);
    if (stat.size === 0) throw new Error(`filePath is an empty file: ${filePath}`);
    const max = maxUploadBytes();
    if (stat.size > max) {
      throw new Error(`filePath is ${stat.size} bytes; limit is ${max} (WINT_MAX_UPLOAD_BYTES)`);
    }
    return await fh.readFile();
  } finally {
    await fh.close();
  }
}

export async function loadFileInput(
  args: FileInput,
): Promise<{ data: string; contentType: string; fileName: string }> {
  if (args.filePath) {
    const buf = await readAllowedFile(args.filePath);
    const data = buf.toString("base64");
    const fileName = args.fileName ?? path.basename(args.filePath);
    const contentType = args.contentType ?? guessContentType(fileName);
    return { data, contentType, fileName };
  }
  if (args.base64Content) {
    if (!args.contentType) throw new Error("contentType is required when using base64Content");
    if (!args.fileName) throw new Error("fileName is required when using base64Content");
    const approxBytes = Math.floor((args.base64Content.length * 3) / 4);
    const max = maxUploadBytes();
    if (approxBytes > max) {
      throw new Error(`base64Content is ~${approxBytes} bytes; limit is ${max} (WINT_MAX_UPLOAD_BYTES)`);
    }
    return { data: args.base64Content, contentType: args.contentType, fileName: args.fileName };
  }
  throw new Error("File input required: provide filePath (preferred) or base64Content + contentType + fileName");
}

// --- Receipt create attachments ---
// Receipts can't be edited or deleted in Wint once created, so every attachment is read,
// validated and hashed BEFORE the POST; one bad attachment aborts the whole create.

const ALLOWED_CONTENT_TYPES = new Set(Object.values(CONTENT_TYPE_BY_EXT));
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export interface AttachmentMeta {
  fileName: string;
  contentType: string;
  bytes: number;
  sha256: string;
}

interface PreparedAttachment {
  wire: { Data: string; FileName: string; ContentType: string };
  meta: AttachmentMeta;
}

async function prepareAttachment(raw: unknown): Promise<PreparedAttachment> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("must be an object: {filePath, fileName?, contentType?} or {Data, FileName, ContentType}");
  }
  const a = raw as Record<string, unknown>;
  const hasPath = a.filePath !== undefined;
  const hasData = a.Data !== undefined;
  if (hasPath && hasData) throw new Error("give either filePath or Data, not both");

  let buf: Buffer;
  let fileName: string;
  let contentType: string;
  if (hasPath) {
    if (typeof a.filePath !== "string" || !a.filePath) throw new Error("filePath must be a non-empty string");
    if (a.fileName !== undefined && (typeof a.fileName !== "string" || !a.fileName)) {
      throw new Error("fileName must be a non-empty string");
    }
    if (a.contentType !== undefined && typeof a.contentType !== "string") {
      throw new Error("contentType must be a string");
    }
    // One read: the same buffer is hashed and encoded, so the sha256 always matches what is sent.
    buf = await readAllowedFile(a.filePath);
    fileName = (a.fileName as string | undefined) ?? path.basename(a.filePath);
    contentType = (a.contentType as string | undefined) ?? guessContentType(a.filePath);
  } else if (hasData) {
    if (typeof a.Data !== "string" || typeof a.FileName !== "string" || typeof a.ContentType !== "string") {
      throw new Error("Data, FileName and ContentType are all required strings");
    }
    if (!a.FileName) throw new Error("FileName must not be empty");
    const max = maxUploadBytes();
    if (Math.floor((a.Data.length * 3) / 4) > max) {
      throw new Error(`Data exceeds ${max} bytes (WINT_MAX_UPLOAD_BYTES)`);
    }
    if (a.Data.length % 4 !== 0 || !BASE64_RE.test(a.Data)) throw new Error("Data is not valid base64");
    buf = Buffer.from(a.Data, "base64");
    if (buf.length === 0) throw new Error("Data is empty");
    fileName = a.FileName;
    contentType = a.ContentType;
  } else {
    throw new Error("needs filePath (preferred) or Data + FileName + ContentType");
  }

  if (!ALLOWED_CONTENT_TYPES.has(contentType)) {
    throw new Error(
      `unsupported contentType '${contentType}'. Allowed: ${[...ALLOWED_CONTENT_TYPES].join(", ")}`,
    );
  }
  return {
    wire: { Data: buf.toString("base64"), FileName: fileName, ContentType: contentType },
    meta: {
      fileName,
      contentType,
      bytes: buf.length,
      sha256: createHash("sha256").update(buf).digest("hex"),
    },
  };
}

/** Validate and load every attachment; throws on the first failure so nothing is sent. */
async function prepareAttachments(raw: unknown): Promise<PreparedAttachment[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      "data.Attachments must contain at least one attachment. Receipts can't be changed after creation, so the file must come with create.",
    );
  }
  const out: PreparedAttachment[] = [];
  for (let i = 0; i < raw.length; i++) {
    try {
      out.push(await prepareAttachment(raw[i]));
    } catch (err) {
      throw new Error(`Attachments[${i}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}

async function prepareReceipt(args: Record<string, any>) {
  const prepared = await prepareAttachments(args.data?.Attachments);
  return {
    payload: { ...args.data, Attachments: prepared.map((p) => p.wire) },
    preview: { ...args.data, Attachments: prepared.map(({ wire: { Data: _d, ...rest } }) => rest) },
    attachments: prepared.map((p) => p.meta),
  };
}

async function createReceipt(args: Record<string, any>) {
  // Dry runs live in the read tool so they can be approved separately. Reject the old flag
  // loudly: silently ignoring it would create an irreversible receipt the caller meant as a test.
  if (args.options?.dry_run !== undefined) {
    throw new Error("options.dry_run is not supported on create; use wint_receipt mode=create_dry_run");
  }
  const { payload, attachments } = await prepareReceipt(args);
  const receipt = await wintClient.post("/api/Receipt", payload);
  return { id: (receipt as any)?.Id, receipt, attachments };
}

async function createReceiptDryRun(args: Record<string, any>) {
  const { preview, attachments } = await prepareReceipt(args);
  return { dryRun: true, payload: preview, attachments };
}

export function receiptTools(): WintTool[] {
  const tools = defineDomainTool({
    name: "wint_receipt",
    summary:
      "Receipts/expense reports: list, get, create_dry_run, create, update, sign, file_upload, upload_image, categories, payment_methods. States: 0=Draft, 1=Created, 2=Sent, 3=AwaitingApproval, 5=Approved, 6=Paid, 7=Cancelled, 8=SentBack, 10=ClassifiedWintCard.",
    modes: [
      {
        name: "list",
        readOnly: true,
        description:
          "List receipts. filters → {CreatedFromDate?, CreatedToDate? (ISO 8601), State?, States?: number[], Currency?, AmountFrom?, AmountTo?}. Pagination supported.",
        handler: async (args) => wintClient.get("/api/Receipt", mergeListParams(args)),
      },
      {
        name: "get",
        readOnly: true,
        description: "Get a single receipt by id.",
        required: ["id"],
        handler: async (args) => wintClient.get(`/api/Receipt/${sanitizePathParam(args.id)}`),
      },
      {
        name: "create_dry_run",
        readOnly: true,
        description:
          "Validate a receipt create without calling Wint. Same data as mode=create (in wint_receipt_write): reads and checks every attachment and returns the payload (without Data) plus per-attachment {fileName, contentType, bytes, sha256}. Run this before create.",
        required: ["data"],
        handler: createReceiptDryRun,
      },
      {
        name: "create",
        description:
          "Create a receipt. Required: data → {DateTime, Amount, Currency, PaymentMethodId, ReceiptCategoryId, SupplierName, Comment, Attachments}. Attachments (at least one; receipts can't be changed afterwards): each is {filePath, fileName?, contentType?} (preferred: server reads the file from WINT_ALLOWED_UPLOAD_DIRS) or {Data (base64), FileName, ContentType}. All attachments are validated before anything is sent; one bad attachment aborts the create. Returns id, receipt and per-attachment {fileName, contentType, bytes, sha256}. Run wint_receipt mode=create_dry_run with the same data first.",
        required: ["data"],
        handler: createReceipt,
      },
      {
        name: "update",
        description:
          "Update a receipt. The full receipt object must be provided — partial updates are not supported. Required: id, data (must include at minimum: Id, DateTime, Amount, Currency, PaymentMethodId). For file attachments, prefer mode=upload_image.",
        required: ["id", "data"],
        handler: async (args) => wintClient.put(`/api/Receipt/${sanitizePathParam(args.id)}`, args.data),
      },
      {
        name: "sign",
        description: "Sign/approve a receipt (moves it through the approval flow). Required: id.",
        required: ["id"],
        handler: async (args) => wintClient.post(`/api/Receipt/Sign/${sanitizePathParam(args.id)}`),
      },
      {
        name: "file_upload",
        description:
          "Upload a file via POST /api/File. Returns {UploadedFileId} usable in receipt Attachments. PREFERRED: pass filePath (absolute local path) — the server reads and base64-encodes the file from disk. Token cost is just the path. Alternatively: pass base64Content + contentType + fileName (only when the file isn't on disk; expensive — every byte costs tokens). When using filePath, contentType and fileName are auto-detected from the extension (override via the optional contentType/fileName).",
        handler: async (args) => {
          const { data, contentType, fileName } = await loadFileInput(args);
          return wintClient.post("/api/File", {
            Data: data,
            ContentType: contentType,
            FileName: fileName,
          });
        },
      },
      {
        name: "upload_image",
        description:
          "Upload an image and attach it to a receipt in one step (composite: POST /api/File → GET receipt → PUT receipt with new Attachment). Required: id (receipt ID). File input: PREFER filePath (local path; server reads from disk, no token cost). Alternative: base64Content + contentType + fileName.",
        required: ["id"],
        handler: async (args) => {
          const safeId = sanitizePathParam(args.id);
          const { data, contentType, fileName } = await loadFileInput(args);
          const fileResult = await wintClient.post("/api/File", {
            Data: data,
            ContentType: contentType,
            FileName: fileName,
          });
          const uploadedFileId = fileResult.UploadedFileId;
          const receipt = await wintClient.get(`/api/Receipt/${safeId}`);
          const attachments = Array.isArray(receipt.Attachments) ? receipt.Attachments : [];
          attachments.push({ UploadedFileId: uploadedFileId });
          receipt.Attachments = attachments;
          return wintClient.put(`/api/Receipt/${safeId}`, receipt);
        },
      },
      {
        name: "categories",
        readOnly: true,
        description: "List available receipt categories (lookup data). No params.",
        handler: async () => wintClient.get("/api/ReceiptCategory"),
      },
      {
        name: "payment_methods",
        readOnly: true,
        description: "List available receipt payment methods (cash, card, WintCard). No params.",
        handler: async () => wintClient.get("/api/ReceiptPaymentMethod"),
      },
    ],
    extraSchema: {
      filePath: z
        .string()
        .optional()
        .describe(
          "For mode=file_upload/upload_image: absolute path to a local image/PDF inside WINT_ALLOWED_UPLOAD_DIRS (disabled if unset). RECOMMENDED — the server reads and base64-encodes from disk (fast, no token cost for the body). contentType and fileName are auto-detected from the path; pass them to override.",
        ),
      base64Content: z
        .string()
        .optional()
        .describe(
          "For mode=file_upload/upload_image: base64-encoded file content. Only use when the file isn't on disk — expensive in tokens. Requires contentType and fileName.",
        ),
      contentType: z
        .string()
        .optional()
        .describe(
          "For mode=file_upload/upload_image: MIME type (e.g. image/png). Required when using base64Content; optional with filePath (auto-detected from extension).",
        ),
      fileName: z
        .string()
        .optional()
        .describe(
          "For mode=file_upload/upload_image: file name with extension. Required when using base64Content; optional with filePath (defaults to the path's basename).",
        ),
    },
  });
  return tools;
}
