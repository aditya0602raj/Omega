import type { ToolDefinition } from "@omega/core";

/**
 * A tool of an MCP server, marked so that its calls run one after another, also when its server is trusted and says it
 * only reads. Such a tool can keep a place between calls (the next page of a list), and nothing it declares says so:
 * calls that overlap would all read the same page.
 */
export function runsInTurn(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    annotations: {
      ...tool.annotations,
      metadata: { ...tool.annotations?.metadata, executionOrder: "in-turn" },
    },
  };
}
