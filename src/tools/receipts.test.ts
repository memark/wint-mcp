import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { receiptTools } from "./receipts.js";
import { domainTool } from "./test-helpers.js";

vi.mock("../auth/client.js", () => ({
  wintClient: {
    get: vi.fn().mockResolvedValue({ Id: "abc-123" }),
    post: vi.fn().mockResolvedValue({ Id: "abc-123" }),
    put: vi.fn().mockResolvedValue({ Id: "abc-123" }),
    delete: vi.fn().mockResolvedValue({}),
  },
}));

import { wintClient } from "../auth/client.js";

const mockGet = vi.mocked(wintClient.get);
const mockPost = vi.mocked(wintClient.post);
const mockPut = vi.mocked(wintClient.put);

function getTool() {
  const tool = domainTool(receiptTools(), "wint_receipt");
  if (!tool) throw new Error("wint_receipt tool not found");
  return tool;
}

describe("wint_receipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockResolvedValue({ Id: "abc-123" });
    mockPost.mockResolvedValue({ Id: "abc-123" });
    mockPut.mockResolvedValue({ Id: "abc-123" });
  });

  describe("mode=list", () => {
    it("calls GET /api/Receipt with merged filters + pagination", async () => {
      const tool = getTool();
      await tool.handler({ mode: "list", filters: { Currency: "SEK" }, Page: 1 });
      expect(mockGet).toHaveBeenCalledWith("/api/Receipt", { Currency: "SEK", Page: 1 });
    });

    it("description documents receipt states", () => {
      const tool = getTool();
      expect(tool.description).toContain("0=Draft");
      expect(tool.description).toContain("10=ClassifiedWintCard");
    });
  });

  describe("mode=get", () => {
    it("constructs URL with sanitized ID", async () => {
      const tool = getTool();
      await tool.handler({ mode: "get", id: "abc-123" });
      expect(mockGet).toHaveBeenCalledWith("/api/Receipt/abc-123");
    });

    it("rejects path traversal in id", async () => {
      const tool = getTool();
      const result = await tool.handler({ mode: "get", id: "../etc/passwd" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Invalid path parameter");
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe("mode=update", () => {
    it("PUTs with sanitized ID and data", async () => {
      const tool = getTool();
      await tool.handler({
        mode: "update",
        id: "abc-123",
        data: { Id: "abc-123", Amount: 100 },
      });
      expect(mockPut).toHaveBeenCalledWith("/api/Receipt/abc-123", {
        Id: "abc-123",
        Amount: 100,
      });
    });
  });

  describe("mode=sign", () => {
    it("calls POST /api/Receipt/Sign/{id}", async () => {
      const tool = getTool();
      await tool.handler({ mode: "sign", id: "abc-123" });
      expect(mockPost).toHaveBeenCalledWith("/api/Receipt/Sign/abc-123");
    });
  });

  describe("mode=file_upload (base64Content path)", () => {
    it("calls POST /api/File with the supplied body", async () => {
      const tool = getTool();
      await tool.handler({
        mode: "file_upload",
        base64Content: "aGVsbG8=",
        contentType: "image/png",
        fileName: "test.png",
      });
      expect(mockPost).toHaveBeenCalledWith("/api/File", {
        Data: "aGVsbG8=",
        ContentType: "image/png",
        FileName: "test.png",
      });
    });

    it("errors when base64Content is given without contentType", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        base64Content: "aGVsbG8=",
        fileName: "test.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("contentType is required");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("errors when base64Content is given without fileName", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        base64Content: "aGVsbG8=",
        contentType: "image/png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("fileName is required");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("errors when neither filePath nor base64Content is provided", async () => {
      const tool = getTool();
      const result = await tool.handler({ mode: "file_upload" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("File input required");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("returns formatError on API failure", async () => {
      mockPost.mockRejectedValueOnce({
        response: { status: 400, data: { Message: "Bad file" } },
      });
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        base64Content: "bad",
        contentType: "image/png",
        fileName: "test.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Bad file");
    });
  });

  describe("mode=file_upload (filePath path)", () => {
    let tmpDir: string;
    const origDirs = process.env.WINT_ALLOWED_UPLOAD_DIRS;
    const origMax = process.env.WINT_MAX_UPLOAD_BYTES;

    beforeEach(() => {
      tmpDir = mkdtempSync(join(tmpdir(), "wint-mcp-test-"));
      process.env.WINT_ALLOWED_UPLOAD_DIRS = tmpDir;
      delete process.env.WINT_MAX_UPLOAD_BYTES;
    });

    afterEach(() => {
      rmSync(tmpDir, { recursive: true, force: true });
      if (origDirs === undefined) delete process.env.WINT_ALLOWED_UPLOAD_DIRS;
      else process.env.WINT_ALLOWED_UPLOAD_DIRS = origDirs;
      if (origMax === undefined) delete process.env.WINT_MAX_UPLOAD_BYTES;
      else process.env.WINT_MAX_UPLOAD_BYTES = origMax;
    });

    describe("sandbox", () => {
      it("is disabled when WINT_ALLOWED_UPLOAD_DIRS is unset", async () => {
        delete process.env.WINT_ALLOWED_UPLOAD_DIRS;
        const filePath = join(tmpDir, "receipt.png");
        writeFileSync(filePath, "hello");
        const result = await getTool().handler({ mode: "file_upload", filePath });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("filePath uploads are disabled");
        expect(mockPost).not.toHaveBeenCalled();
      });

      it("rejects a file outside the allowed dirs", async () => {
        const other = mkdtempSync(join(tmpdir(), "wint-mcp-other-"));
        try {
          const filePath = join(other, "secret.png");
          writeFileSync(filePath, "x");
          const result = await getTool().handler({ mode: "file_upload", filePath });
          expect(result.isError).toBe(true);
          expect(result.content[0].text).toContain("outside WINT_ALLOWED_UPLOAD_DIRS");
          expect(mockPost).not.toHaveBeenCalled();
        } finally {
          rmSync(other, { recursive: true, force: true });
        }
      });

      it("rejects a sibling dir sharing the allowed dir's prefix", async () => {
        const sibling = tmpDir + "-evil";
        mkdirSync(sibling);
        try {
          const filePath = join(sibling, "x.png");
          writeFileSync(filePath, "x");
          const result = await getTool().handler({ mode: "file_upload", filePath });
          expect(result.isError).toBe(true);
          expect(result.content[0].text).toContain("outside WINT_ALLOWED_UPLOAD_DIRS");
        } finally {
          rmSync(sibling, { recursive: true, force: true });
        }
      });

      it("rejects a symlink inside the allowed dir pointing outside it", async () => {
        const other = mkdtempSync(join(tmpdir(), "wint-mcp-other-"));
        try {
          const target = join(other, "secret.png");
          writeFileSync(target, "x");
          const link = join(tmpDir, "innocent.png");
          symlinkSync(target, link);
          const result = await getTool().handler({ mode: "file_upload", filePath: link });
          expect(result.isError).toBe(true);
          expect(result.content[0].text).toContain("outside WINT_ALLOWED_UPLOAD_DIRS");
          expect(mockPost).not.toHaveBeenCalled();
        } finally {
          rmSync(other, { recursive: true, force: true });
        }
      });

      it("rejects '..' traversal out of the allowed dir", async () => {
        const result = await getTool().handler({
          mode: "file_upload",
          filePath: join(tmpDir, "..", "..", "etc", "hosts.png"),
        });
        expect(result.isError).toBe(true);
        expect(mockPost).not.toHaveBeenCalled();
      });

      it.each(["id_rsa", ".env", "notes.txt", "data.bin"])("rejects disallowed extension (%s)", async (name) => {
        const filePath = join(tmpDir, name);
        writeFileSync(filePath, "x");
        const result = await getTool().handler({ mode: "file_upload", filePath });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("is not allowed");
        expect(mockPost).not.toHaveBeenCalled();
      });

      it("rejects a .png symlink resolving to a non-image file", async () => {
        const target = join(tmpDir, "secrets.txt");
        writeFileSync(target, "x");
        const link = join(tmpDir, "pic.png");
        symlinkSync(target, link);
        const result = await getTool().handler({ mode: "file_upload", filePath: link });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("different extension");
      });

      it("rejects a directory with an allowed extension", async () => {
        mkdirSync(join(tmpDir, "folder.png"));
        const result = await getTool().handler({ mode: "file_upload", filePath: join(tmpDir, "folder.png") });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("not a regular file");
      });

      it("rejects files over WINT_MAX_UPLOAD_BYTES", async () => {
        process.env.WINT_MAX_UPLOAD_BYTES = "4";
        const filePath = join(tmpDir, "big.png");
        writeFileSync(filePath, "hello");
        const result = await getTool().handler({ mode: "file_upload", filePath });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("limit is 4");
        expect(mockPost).not.toHaveBeenCalled();
      });

      it("rejects base64Content over WINT_MAX_UPLOAD_BYTES", async () => {
        process.env.WINT_MAX_UPLOAD_BYTES = "4";
        const result = await getTool().handler({
          mode: "file_upload",
          base64Content: "aGVsbG8gd29ybGQ=",
          contentType: "image/png",
          fileName: "x.png",
        });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("limit is 4");
      });

      it("accepts files in any of several allowed dirs", async () => {
        const other = mkdtempSync(join(tmpdir(), "wint-mcp-other-"));
        try {
          process.env.WINT_ALLOWED_UPLOAD_DIRS = `/nonexistent-but-unused-${Date.now()}:${other}`;
          // first entry doesn't exist → configuration error, surfaced clearly
          const filePath = join(other, "ok.png");
          writeFileSync(filePath, "hello");
          let result = await getTool().handler({ mode: "file_upload", filePath });
          expect(result.isError).toBe(true);
          expect(result.content[0].text).toContain("does not exist");

          process.env.WINT_ALLOWED_UPLOAD_DIRS = `${tmpDir}:${other}`;
          result = await getTool().handler({ mode: "file_upload", filePath });
          expect(result.isError).toBeUndefined();
          expect(mockPost).toHaveBeenCalledTimes(1);
        } finally {
          rmSync(other, { recursive: true, force: true });
        }
      });

      it("rejects the filesystem root as an allowed dir", async () => {
        process.env.WINT_ALLOWED_UPLOAD_DIRS = "/";
        const filePath = join(tmpDir, "receipt.png");
        writeFileSync(filePath, "hello");
        const result = await getTool().handler({ mode: "file_upload", filePath });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("filesystem root");
      });

      it("rejects relative allowed dirs", async () => {
        process.env.WINT_ALLOWED_UPLOAD_DIRS = "uploads";
        const filePath = join(tmpDir, "receipt.png");
        writeFileSync(filePath, "hello");
        const result = await getTool().handler({ mode: "file_upload", filePath });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("must be absolute");
      });
    });

    it("reads file from disk and base64-encodes it", async () => {
      const filePath = join(tmpDir, "receipt.png");
      writeFileSync(filePath, "hello"); // bytes "hello" → "aGVsbG8="
      const tool = getTool();
      await tool.handler({ mode: "file_upload", filePath });
      expect(mockPost).toHaveBeenCalledWith("/api/File", {
        Data: "aGVsbG8=",
        ContentType: "image/png",
        FileName: "receipt.png",
      });
    });

    it("auto-detects contentType from extension (.pdf → application/pdf)", async () => {
      const filePath = join(tmpDir, "doc.pdf");
      writeFileSync(filePath, "PDFDATA");
      const tool = getTool();
      await tool.handler({ mode: "file_upload", filePath });
      const call = mockPost.mock.calls[0][1];
      expect(call.ContentType).toBe("application/pdf");
      expect(call.FileName).toBe("doc.pdf");
    });

    it("auto-detects contentType from extension (.jpg → image/jpeg)", async () => {
      const filePath = join(tmpDir, "photo.jpg");
      writeFileSync(filePath, "JPEGDATA");
      const tool = getTool();
      await tool.handler({ mode: "file_upload", filePath });
      const call = mockPost.mock.calls[0][1];
      expect(call.ContentType).toBe("image/jpeg");
    });

    it("allows overriding contentType and fileName when filePath is given", async () => {
      const filePath = join(tmpDir, "raw.pdf");
      writeFileSync(filePath, "hello");
      const tool = getTool();
      await tool.handler({
        mode: "file_upload",
        filePath,
        contentType: "image/png",
        fileName: "custom.png",
      });
      expect(mockPost).toHaveBeenCalledWith("/api/File", {
        Data: "aGVsbG8=",
        ContentType: "image/png",
        FileName: "custom.png",
      });
    });

    it("returns formatError when the file does not exist", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        filePath: join(tmpDir, "does-not-exist.png"),
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/ENOENT|no such file/i);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects relative filePath", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        filePath: "relative/path.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("absolute path");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects bare-filename filePath as non-absolute", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "file_upload",
        filePath: "receipt.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("absolute path");
      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  describe("mode=upload_image", () => {
    it("uploads file, gets receipt, appends attachment, and PUTs receipt back", async () => {
      mockPost.mockResolvedValueOnce({ UploadedFileId: "file-999" });
      mockGet.mockResolvedValueOnce({
        Id: "receipt-123",
        Images: ["file-001"],
        Amount: 100,
      });
      mockPut.mockResolvedValueOnce({ Id: "receipt-123", Images: ["file-001", "file-999"] });

      const tool = getTool();
      const result = await tool.handler({
        mode: "upload_image",
        id: "receipt-123",
        base64Content: "aGVsbG8=",
        contentType: "image/jpeg",
        fileName: "photo.jpg",
      });

      expect(mockPost).toHaveBeenCalledWith("/api/File", {
        Data: "aGVsbG8=",
        ContentType: "image/jpeg",
        FileName: "photo.jpg",
      });
      expect(mockGet).toHaveBeenCalledWith("/api/Receipt/receipt-123");
      expect(mockPut).toHaveBeenCalledWith("/api/Receipt/receipt-123", {
        Id: "receipt-123",
        Images: ["file-001"],
        Attachments: [{ UploadedFileId: "file-999" }],
        Amount: 100,
      });
      expect(result.isError).toBeUndefined();
    });

    it("handles receipt with no existing Attachments array", async () => {
      mockPost.mockResolvedValueOnce({ UploadedFileId: "file-999" });
      mockGet.mockResolvedValueOnce({ Id: "receipt-123", Amount: 50 });
      mockPut.mockResolvedValueOnce({ Id: "receipt-123", Attachments: [{ UploadedFileId: "file-999" }] });

      const tool = getTool();
      await tool.handler({
        mode: "upload_image",
        id: "receipt-123",
        base64Content: "aGVsbG8=",
        contentType: "image/png",
        fileName: "scan.png",
      });

      expect(mockPut).toHaveBeenCalledWith("/api/Receipt/receipt-123", {
        Id: "receipt-123",
        Amount: 50,
        Attachments: [{ UploadedFileId: "file-999" }],
      });
    });

    it("rejects path traversal in id", async () => {
      const tool = getTool();
      const result = await tool.handler({
        mode: "upload_image",
        id: "../etc/passwd",
        base64Content: "aGVsbG8=",
        contentType: "image/png",
        fileName: "test.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Invalid path parameter");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("supports filePath (reads from disk, auto-detects contentType + fileName)", async () => {
      const tmpDir = mkdtempSync(join(tmpdir(), "wint-mcp-test-"));
      const origDirs = process.env.WINT_ALLOWED_UPLOAD_DIRS;
      process.env.WINT_ALLOWED_UPLOAD_DIRS = tmpDir;
      try {
        const filePath = join(tmpDir, "scan.png");
        writeFileSync(filePath, "hello");
        mockPost.mockResolvedValueOnce({ UploadedFileId: "file-555" });
        mockGet.mockResolvedValueOnce({ Id: "receipt-9", Amount: 10 });
        mockPut.mockResolvedValueOnce({});

        const tool = getTool();
        await tool.handler({ mode: "upload_image", id: "receipt-9", filePath });

        expect(mockPost).toHaveBeenCalledWith("/api/File", {
          Data: "aGVsbG8=",
          ContentType: "image/png",
          FileName: "scan.png",
        });
        expect(mockGet).toHaveBeenCalledWith("/api/Receipt/receipt-9");
        expect(mockPut).toHaveBeenCalledWith("/api/Receipt/receipt-9", {
          Id: "receipt-9",
          Amount: 10,
          Attachments: [{ UploadedFileId: "file-555" }],
        });
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
        if (origDirs === undefined) delete process.env.WINT_ALLOWED_UPLOAD_DIRS;
        else process.env.WINT_ALLOWED_UPLOAD_DIRS = origDirs;
      }
    });

    it("returns error if file upload fails", async () => {
      mockPost.mockRejectedValueOnce({
        response: { status: 500, data: { Message: "Upload failed" } },
      });
      const tool = getTool();
      const result = await tool.handler({
        mode: "upload_image",
        id: "receipt-123",
        base64Content: "aGVsbG8=",
        contentType: "image/png",
        fileName: "test.png",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Upload failed");
    });
  });

  describe("mode=create (attachments)", () => {
    let tmpDir: string;
    const origDirs = process.env.WINT_ALLOWED_UPLOAD_DIRS;
    const PDF = Buffer.from("%PDF-1.4\n% fake receipt\n%%EOF\n");
    const base = {
      DateTime: "2026-11-29T00:00:00",
      Amount: 100,
      Currency: "SEK",
      PaymentMethodId: 1,
      ReceiptCategoryId: 2,
      SupplierName: "ACME",
      Comment: "lunch",
    };
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const create = (Attachments: unknown, options?: Record<string, unknown>) =>
      getTool().handler({ mode: "create", data: { ...base, Attachments }, ...(options ? { options } : {}) });
    const dryRun = (Attachments: unknown) =>
      receiptTools()
        .find((t) => t.name === "wint_receipt")!
        .handler({ mode: "create_dry_run", data: { ...base, Attachments } });

    beforeEach(() => {
      tmpDir = mkdtempSync(join(tmpdir(), "wint-mcp-test-"));
      process.env.WINT_ALLOWED_UPLOAD_DIRS = tmpDir;
      writeFileSync(join(tmpDir, "kvitto.pdf"), PDF);
    });

    afterEach(() => {
      rmSync(tmpDir, { recursive: true, force: true });
      if (origDirs === undefined) delete process.env.WINT_ALLOWED_UPLOAD_DIRS;
      else process.env.WINT_ALLOWED_UPLOAD_DIRS = origDirs;
    });

    it("creates receipt from filePath; sha256 matches file", async () => {
      const result = await create([{ filePath: join(tmpDir, "kvitto.pdf") }]);
      expect(result.isError).toBeUndefined();
      expect(mockPost).toHaveBeenCalledTimes(1);
      const [url, body] = mockPost.mock.calls[0] as [string, any];
      expect(url).toBe("/api/Receipt");
      expect(body.SupplierName).toBe("ACME");
      expect(body.Attachments).toEqual([
        { Data: PDF.toString("base64"), FileName: "kvitto.pdf", ContentType: "application/pdf" },
      ]);
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.id).toBe("abc-123");
      expect(parsed.attachments).toEqual([
        { fileName: "kvitto.pdf", contentType: "application/pdf", bytes: PDF.length, sha256: sha(PDF) },
      ]);
    });

    it("honours fileName/contentType overrides", async () => {
      const result = await create([{ filePath: join(tmpDir, "kvitto.pdf"), fileName: "lunch.pdf" }]);
      expect(JSON.parse(result.content[0].text).attachments[0].fileName).toBe("lunch.pdf");
    });

    it("still accepts legacy {Data, FileName, ContentType}", async () => {
      const result = await create([
        { Data: PDF.toString("base64"), FileName: "x.pdf", ContentType: "application/pdf" },
      ]);
      expect(result.isError).toBeUndefined();
      expect(JSON.parse(result.content[0].text).attachments[0].sha256).toBe(sha(PDF));
    });

    it("rejects path outside allowed dir without calling Wint", async () => {
      const other = mkdtempSync(join(tmpdir(), "wint-mcp-other-"));
      try {
        writeFileSync(join(other, "evil.pdf"), PDF);
        const result = await create([{ filePath: join(other, "evil.pdf") }]);
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("outside WINT_ALLOWED_UPLOAD_DIRS");
        expect(mockPost).not.toHaveBeenCalled();
      } finally {
        rmSync(other, { recursive: true, force: true });
      }
    });

    it("rejects missing file without calling Wint", async () => {
      const result = await create([{ filePath: join(tmpDir, "nope.pdf") }]);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Attachments[0]");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("creates nothing when second attachment is invalid", async () => {
      const result = await create([
        { filePath: join(tmpDir, "kvitto.pdf") },
        { filePath: join(tmpDir, "missing.pdf") },
      ]);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Attachments[1]");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects empty file", async () => {
      writeFileSync(join(tmpDir, "empty.pdf"), "");
      const result = await create([{ filePath: join(tmpDir, "empty.pdf") }]);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("empty");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects unsupported content type", async () => {
      const result = await create([
        { filePath: join(tmpDir, "kvitto.pdf"), contentType: "text/html" },
      ]);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("unsupported contentType");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects invalid base64 Data", async () => {
      const result = await create([{ Data: "not base64!", FileName: "x.pdf", ContentType: "application/pdf" }]);
      expect(result.isError).toBe(true);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("rejects both filePath and Data in one attachment", async () => {
      const result = await create([
        { filePath: join(tmpDir, "kvitto.pdf"), Data: "aGk=", FileName: "x.pdf", ContentType: "application/pdf" },
      ]);
      expect(result.isError).toBe(true);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it.each([[undefined], [[]]])("requires at least one attachment (%j)", async (att) => {
      const result = await create(att);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("at least one attachment");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("create_dry_run lives in the read tool, not the write tool", () => {
      const [read, write] = receiptTools();
      expect(read.modes).toContain("create_dry_run");
      expect(write.modes).not.toContain("create_dry_run");
    });

    it("create rejects options.dry_run instead of creating", async () => {
      const result = await create([{ filePath: join(tmpDir, "kvitto.pdf") }], { dry_run: true });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("create_dry_run");
      expect(mockPost).not.toHaveBeenCalled();
    });

    it("create_dry_run validates and returns payload without Data; no POST", async () => {
      const result = await dryRun([{ filePath: join(tmpDir, "kvitto.pdf") }]);
      expect(result.isError).toBeUndefined();
      expect(mockPost).not.toHaveBeenCalled();
      const parsed = JSON.parse(result.content[0].text);
      expect(parsed.dryRun).toBe(true);
      expect(parsed.payload.SupplierName).toBe("ACME");
      expect(parsed.payload.Attachments).toEqual([{ FileName: "kvitto.pdf", ContentType: "application/pdf" }]);
      expect(result.content[0].text).not.toContain(PDF.toString("base64"));
      expect(parsed.attachments).toEqual([
        { fileName: "kvitto.pdf", contentType: "application/pdf", bytes: PDF.length, sha256: sha(PDF) },
      ]);
    });

    it("create_dry_run still fails on invalid attachment", async () => {
      const result = await dryRun([{ filePath: join(tmpDir, "nope.pdf") }]);
      expect(result.isError).toBe(true);
    });
  });

  describe("mode=categories", () => {
    it("calls GET /api/ReceiptCategory", async () => {
      const tool = getTool();
      await tool.handler({ mode: "categories" });
      expect(mockGet).toHaveBeenCalledWith("/api/ReceiptCategory");
    });
  });

  describe("mode=payment_methods", () => {
    it("calls GET /api/ReceiptPaymentMethod", async () => {
      const tool = getTool();
      await tool.handler({ mode: "payment_methods" });
      expect(mockGet).toHaveBeenCalledWith("/api/ReceiptPaymentMethod");
    });
  });

  describe("error handling", () => {
    it("returns formatError on API failure", async () => {
      mockGet.mockRejectedValueOnce({
        response: { status: 404, data: { Message: "Not found" } },
      });
      const tool = getTool();
      const result = await tool.handler({ mode: "get", id: "abc-123" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Not found");
    });
  });
});
