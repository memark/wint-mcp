import { WintTool } from "./types.js";

/**
 * Test-only facade over the read/write split: finds every tool whose baseName matches and
 * routes each call to whichever one owns args.mode. Lets mode-level tests ignore which half
 * of the split a mode lives in. Returns undefined if no tool has that baseName.
 */
export function domainTool(tools: WintTool[], baseName: string): WintTool | undefined {
  const parts = tools.filter((t) => t.baseName === baseName);
  if (parts.length === 0) return undefined;
  return {
    name: baseName,
    description: parts.map((t) => t.description).join("\n\n"),
    schema: Object.assign({}, ...parts.map((t) => t.schema)),
    modes: parts.flatMap((t) => t.modes ?? []),
    handler: async (args) => {
      const owner = parts.find((t) => t.modes?.includes(args.mode)) ?? parts[0];
      return owner.handler(args);
    },
  };
}
