import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getAllTools } from "./tools/registry.js";

export function createServer(): McpServer {
  const server = new McpServer({
    name: "wint",
    version: "1.0.0",
  });

  const tools = getAllTools();

  if (!process.env.WINT_TOOL_MODES?.trim()) {
    console.error(
      "[wint] WARNING: WINT_TOOL_MODES is unset — every mode of every loaded tool (including writes, sends and approvals) is exposed. Set WINT_TOOL_MODES to an explicit allowlist.",
    );
  }

  for (const tool of tools) {
    const hasParams = Object.keys(tool.schema).length > 0;
    // title + annotations let clients label approval prompts (e.g. "Wint receipt (write)")
    // and know which tools are read-only.
    const config = {
      title: tool.annotations?.title,
      description: tool.description,
      annotations: tool.annotations,
    };
    if (hasParams) {
      server.registerTool(tool.name, { ...config, inputSchema: tool.schema }, async (args) => tool.handler(args));
    } else {
      server.registerTool(tool.name, config, async () => tool.handler({}));
    }
  }

  console.error(`Wint MCP server initialized with ${tools.length} tools`);
  return server;
}
