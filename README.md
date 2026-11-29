# Wint MCP Server

An MCP server that gives Claude (and other LLM clients) direct access to the [Wint](https://wint.se) / Superkoll business management API — invoicing, expenses, accounting, salary, and more.

```
Claude Desktop  <-->  wint-mcp (stdio)  <-->  Wint API
```

## Quick start

### 1. Get your Wint API credentials

In Wint, go to **Settings > Integrations > Custom integrations** and create a new integration. This gives you a **username** and **API key**. The integration's permissions control what the MCP server can access.

### 2. Install and build

```bash
git clone <repo-url> wint-mcp
cd wint-mcp
npm ci   # installs exactly what package-lock.json pins; avoid `npm install`, which can float ^ ranges
npm run build
```

### 3. Configure Claude Desktop

Open your Claude Desktop config file:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

Add the server:

```json
{
  "mcpServers": {
    "wint": {
      "command": "node",
      "args": ["/absolute/path/to/wint-mcp/dist/src/index.js"],
      "env": {
        "WINT_USERNAME": "your-username",
        "WINT_TOOL_MODES": "wint_invoice:list,get;wint_voucher:list,get"
      }
    }
  }
}
```

**API key from macOS Keychain (recommended).** Leave `WINT_API_KEY` out of the config and store the key once:

```bash
security add-generic-password -s wint-mcp -a your-username -w
# prompts for the key; nothing lands in shell history or the client config
```

On startup, if `WINT_API_KEY` is unset, the server runs `/usr/bin/security find-generic-password -s wint-mcp -a $WINT_USERNAME -w`. Override the service name with `WINT_KEYCHAIN_SERVICE`. `WINT_API_KEY` still works as an env var (it takes precedence) for non-macOS hosts.

Remember: Wint integration keys have **no permission model**. The key can do anything your Wint user can, so treat the allowlist settings below as the only line of defence.

Restart Claude Desktop. You should see "wint" listed under the MCP tools icon.

## Tool surface

The server covers **16 domains**, each exposed as up to two mode-dispatched tools: `wint_<domain>` holds the read-only modes and `wint_<domain>_write` holds everything that changes data (30 tools when unfiltered). The split exists because MCP clients approve per tool, not per mode: "always allow" on `wint_receipt` can then never cover `create` or `sign`. Tools carry MCP annotations (`title` such as "Wint receipt (write)", `readOnlyHint`, `destructiveHint`), so approval prompts say which kind of call it is. The read-only escape hatch (`wint_endpoint_lookup` + `wint_api_call`) is **off by default**; set `WINT_ENABLE_FALLBACK=1` to add it (32 tools total). Each tool takes a `mode` parameter and dispatches to a specific operation; the rest of the args (`id`, `filters`, `data`, `options`, …) are documented per-mode in the tool's description.

| Tool | Module key | Modes |
|------|-----------|-------|
| `wint_invoice` | `invoicing` | `list`, `get`, `create`, `update`, `delete`, `send`, `send_reminder`, `pdf` (metadata only) |
| `wint_incoming_invoice` | `incoming-invoices` | `list`, `get`, `create`, `update`, `sign`, `certify`, `cancel`, `send_to_person`, `supplier_list`, `supplier_get` |
| `wint_customer` | `customers` | `list`, `get`, `create`, `update`, `search` |
| `wint_receipt` | `receipts` | `list`, `get`, `create_dry_run`, `create`, `update`, `sign`, `file_upload`, `upload_image`, `categories`, `payment_methods` |
| `wint_quotation` | `quotations` | `list`, `get`, `create`, `update`, `send` |
| `wint_chart_of_accounts` | `accounting` | `account_list`, `account_balance`, `dimension_list`, `dimension_create`, `transaction_list` |
| `wint_voucher` | `accounting` | `list`, `get`, `create` |
| `wint_financial_report` | `accounting` | `monthly_result`, `result`, `balance` |
| `wint_salary` | `salary` | `report`, `approval_report`, `gross`, `entries`, `person_report`, `payslip`, `search_persons`, `spec_list`, `drafts`, `approve`, `deviation_list`, `deviation_create` |
| `wint_time_reporting` | `time-reporting` | `report_list`, `report_create`, `project_list`, `project_get` |
| `wint_company` | `company` | `get`, `list`, `select`, `global_search`, `employee_list`, `employee_get`, `search_persons` |
| `wint_todo` | `todos` | `summary`, `list`, `snooze` |
| `wint_article` | `articles` | `list`, `create`, `search` |
| `wint_customer_automation_rule` | `automations` | `list` |
| `wint_supplier_rule` | `automations` | `list`, `get`, `create`, `update` |
| `wint_wintcard_rule` | `automations` | `get`, `create`, `update`, `delete`, `activate`, `deactivate` |
| `wint_endpoint_lookup` | *`WINT_ENABLE_FALLBACK=1`* | Returns the slice of the Wint endpoint index for a resource group. Call this before `wint_api_call` when you need an endpoint that isn't covered above. |
| `wint_api_call` | *`WINT_ENABLE_FALLBACK=1`* | Read-only escape hatch — `GET` any Wint endpoint by path. Write methods are not exposed. |

### Example invocations

```jsonc
// List unpaid invoices
wint_invoice({ "mode": "list", "filters": { "Statuses": [1] } })

// Send an invoice by email
wint_invoice({
  "mode": "send",
  "id": 42,
  "options": { "InvoiceSendMethod": "Email", "MailOptions": { /* ... */ } }
})

// Get a P&L for a quarter
wint_financial_report({
  "mode": "monthly_result",
  "startYear": 2026, "startMonth": 1,
  "endYear": 2026, "endMonth": 3
})

// Approve salaries for January
wint_salary({
  "mode": "approve",
  "data": { "YearAndMonth": 202601, "PersonIds": [10, 11, 12] }
})
```

`wint_salary approve` **requires** a non-empty `PersonIds` list. The underlying endpoint approves everyone when it's omitted; the server refuses that.

### Filtering: `WINT_MODULES` and `WINT_TOOL_MODES`

You can narrow the tool surface with two env vars (they compose):

**`WINT_MODULES`** — load only specific modules (matched against the module keys in the table above):

```json
"env": {
  "WINT_MODULES": "invoicing,receipts,salary"
}
```

**`WINT_TOOL_MODES`** — an explicit **allowlist** of tools and modes. Format: `tool:mode1,mode2;tool:*` (`*` = every mode of that tool).

```json
"env": {
  "WINT_TOOL_MODES": "wint_invoice:list,get;wint_voucher:list,get;wint_customer:*"
}
```

Allowlist entries always use the domain name (`wint_receipt`), never `wint_receipt_write`; the server routes each mode to the read or write tool. A domain whose allowed modes are all reads gets no `_write` tool at all.

When set, it is **default-deny**:

- Tools not named are dropped entirely.
- An unknown tool or mode name (e.g. `wint_invoices`), a malformed entry, a duplicated tool or an empty mode list makes the server **refuse to start**, listing every problem. A typo can't silently widen the surface.

When unset, every mode of every loaded tool is exposed and the server logs a warning to stderr. `wint_endpoint_lookup` and `wint_api_call` are governed only by `WINT_ENABLE_FALLBACK`.

Use cases: read-only deployments, per-agent permission scopes, demos.

## File uploads — pass a path, not base64

`wint_receipt` modes `file_upload` and `upload_image` take a file via **either**:

- **`filePath`** (recommended) — absolute path to a local file inside `WINT_ALLOWED_UPLOAD_DIRS` (see below). The server reads from disk and base64-encodes it. The model spends tokens only on the path. `contentType` and `fileName` are auto-detected from the extension; pass them to override.
- **`base64Content` + `contentType` + `fileName`** — only when the file isn't on disk (e.g. the model synthesized it). Every byte costs tokens — avoid this for anything larger than a few KB.

```jsonc
// Fast — server reads the file
wint_receipt_write({
  "mode": "upload_image",
  "id": 123,
  "filePath": "/Users/me/Downloads/IMG_4521.jpg"
})

// Slow / expensive — only when you have no path
wint_receipt_write({
  "mode": "file_upload",
  "base64Content": "...big base64 string...",
  "contentType": "image/png",
  "fileName": "synthesized.png"
})
```

Allowed `filePath` extensions (also used for content-type auto-detect): `.png`, `.jpg`/`.jpeg`, `.gif`, `.webp`, `.heic`/`.heif`, `.bmp`, `.tif`/`.tiff`, `.pdf`. Anything else is rejected.

`filePath` must be **absolute**. Relative paths are rejected with a clear error rather than silently resolving against the MCP server's working directory (which is rarely where you'd expect — Claude Desktop launches the binary from its own install dir).

### Attachments on `create`

Receipts can't be changed or deleted in Wint after creation, so `wint_receipt_write` mode `create` **requires at least one attachment** in `data.Attachments`. Each element is either `{ "filePath": "...", "fileName"?: "...", "contentType"?: "..." }` (preferred, same sandbox as above) or the raw `{ "Data", "FileName", "ContentType" }` form. Every attachment is read and validated before anything is sent; if any fails (missing, outside the allowed dirs, empty, unsupported type), no receipt is created.

The response carries `id`, the Wint `receipt`, and per attachment `fileName`, `contentType`, `bytes` and `sha256` of the bytes actually sent. To check first, call `wint_receipt` (the read tool) with mode `create_dry_run` and the same `data`: it runs the same validation and returns the payload (without `Data`) plus metadata, without calling Wint. It lives in the read tool so you can "Always allow" it while still approving each real `create`. `create` rejects the old `options.dry_run` flag rather than ignoring it.

```jsonc
wint_receipt({
  "mode": "create_dry_run",
  "data": {
    "DateTime": "2026-11-29T12:00:00", "Amount": 129, "Currency": "SEK",
    "PaymentMethodId": 1, "ReceiptCategoryId": 2, "SupplierName": "ACME", "Comment": "Lunch",
    "Attachments": [{ "filePath": "/Users/me/Receipts/acme.pdf" }]
  }
})
// then the same data with wint_receipt_write mode=create
```

### Upload sandbox: `WINT_ALLOWED_UPLOAD_DIRS`

`filePath` is **disabled unless `WINT_ALLOWED_UPLOAD_DIRS` is set**. It takes a `:`-separated list of absolute directories:

```json
"env": {
  "WINT_ALLOWED_UPLOAD_DIRS": "/Users/me/Receipts:/Users/me/Downloads/receipts",
  "WINT_MAX_UPLOAD_BYTES": "10485760"
}
```

- The file and the allowed dirs are resolved with `realpath`, so symlinks and `..` can't escape a root.
- The file must be a regular file with one of the allowed extensions, and its resolved target must keep that extension.
- Size is capped by `WINT_MAX_UPLOAD_BYTES` (default 10 MB). The cap applies to `base64Content` too.
- The filesystem root `/` is rejected as an allowed dir.

## Security notes

- **Sandboxed file reads.** `filePath` uploads are off unless `WINT_ALLOWED_UPLOAD_DIRS` is set, and are then limited to image/PDF files under those roots (after symlink resolution) within a size cap. This blocks a prompt-injected agent from uploading e.g. `~/.ssh/id_rsa` or `.env` files into Wint (from where they could be attached to an outgoing invoice). Keep the allowed dirs narrow.
- **Escape hatch is opt-in and read-only.** Wint integration keys carry the full power of your Wint user, so a generic write proxy would bypass every curated-tool restriction (e.g. `PUT /api/IncomingInvoice/UpdatePaymentDetails/{id}` to swap a bankgiro before BankID batch signing). `wint_api_call` is only loaded with `WINT_ENABLE_FALLBACK=1` and only issues `GET`.
- **API path restriction.** `wint_api_call` is restricted to paths starting with `/api/` via `validateApiPath` in `src/security.ts`. It cannot be used to hit non-Wint endpoints, traverse out of the API namespace, or include `..` / `//` / backslashes / null bytes.
- **Error sanitization.** API errors are stripped of `config` (which holds auth credentials) before being returned. Error output is capped at 2KB to avoid leaking large payloads back to the model.
- **Success size cap.** Successful responses are cut at `WINT_MAX_RESULT_CHARS` (default 50,000) with a `[truncated: …]` note. `wint_invoice pdf` returns only `{FileName, ContentType, SizeBytes}`, never the base64 body.

## The fallback tools

The Wint API has hundreds of endpoints; the curated domain tools cover the most common workflows. When you need to *read* something else, set `WINT_ENABLE_FALLBACK=1` and:

1. Call **`wint_endpoint_lookup({ group: "Invoice" })`** to see the endpoints in a resource group (e.g. `Invoice`, `RecurringInvoice`, `BankIdSign`, `Settings`).
2. Call **`wint_api_call({ path, params? })`** with the path you need. Only `GET` is supported; writes must go through a curated domain tool.

The `wint_api_call` description lists the available groups but not every endpoint — that's deliberate (the full index used to inflate every conversation by ~30KB). Look up details on demand via `wint_endpoint_lookup`.

## Development

```bash
npm run dev        # Run with tsx (no build step)
npm run build      # Compile TypeScript
npm test           # Run tests (vitest)
npm run test:watch # Watch mode
```

### Project structure

```
src/
  index.ts              # Entrypoint (stdio transport)
  server.ts             # MCP server setup, tool registration
  auth/client.ts        # Wint API HTTP client (basic auth)
  security.ts           # Path validation, error sanitization
  tools/
    types.ts            # WintTool, defineDomainTool factory, mergeListParams
    registry.ts         # Module map, WINT_MODULES filtering
    fallback.ts         # wint_api_call (generic escape hatch)
    endpoint-lookup.ts  # wint_endpoint_lookup (on-demand endpoint index slice)
    invoicing.ts        # wint_invoice
    incoming-invoices.ts # wint_incoming_invoice
    customers.ts        # wint_customer
    receipts.ts         # wint_receipt (+ file-loading helper)
    quotations.ts       # wint_quotation
    accounting.ts       # wint_chart_of_accounts / wint_voucher / wint_financial_report
    salary.ts           # wint_salary
    time-reporting.ts   # wint_time_reporting
    company.ts          # wint_company
    todos.ts            # wint_todo
    articles.ts         # wint_article
    automations.ts      # wint_customer_automation_rule / wint_supplier_rule / wint_wintcard_rule
  generated/
    endpoint-index.ts   # Auto-generated full API endpoint list (served on demand)
```

### Adding a new mode to an existing tool

Most additions are one new entry in the tool's `modes` array:

```ts
// in src/tools/invoicing.ts
{
  name: "preview",                  // mode value
  readOnly: true,                   // only reads → goes in wint_invoice, not wint_invoice_write
  description: "Render an invoice preview as HTML. Required: id.",
  required: ["id"],
  handler: async (args) =>
    wintClient.get(`/api/Invoice/${sanitizePathParam(args.id)}/Preview/0`),
},
```

Set `readOnly: true` only when the handler changes nothing. Unmarked modes default to the `_write` tool, and a test runs every read-mode handler to check that it never issues PUT/DELETE (or POST outside `/api/FinancialReports/`).

The shared schema (`mode`, `id`, `filters`, `data`, `options`, pagination) is already there — only add to `extraSchema` if your mode needs a well-known top-level field that doesn't fit those buckets.

### Adding a new domain tool

1. Create `src/tools/your-module.ts` exporting a function `yourTools(): WintTool[]` that calls `defineDomainTool(...)`. Return its result directly: it is an array of zero to two tools (read/write), already filtered by `WINT_TOOL_MODES`.
2. Add it to `moduleMap` in `src/tools/registry.ts` (the value is the function reference — modules are lazy so `WINT_TOOL_MODES` is re-evaluated on each `getAllTools()` call).
3. Bump the count expectation in `src/tools/registry.test.ts`.
4. Run `npm test && npm run build`.

## License

[MIT](LICENSE)
