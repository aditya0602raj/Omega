/**
 * JSON-line stdio bridge exposing `@omega/core`'s `McpVirtualRouter` and related
 * tool validation, circuit-breaker, and compaction primitives to external runners.
 */

import { createInterface } from "node:readline";
import {
  McpVirtualRouter,
  classifyMcpToolFailure,
  compactMcpToolResult,
  selectProbeBeforeFanoutBatch,
  validateMcpToolCall,
  type McpPlannedCall,
  type McpVirtualRouteOptions,
  type McpVirtualToolDescriptor,
} from "@omega/core";

export interface McpRouterBridgeInitRequest {
  readonly op: "init";
  readonly tools: readonly McpVirtualToolDescriptor[];
  readonly k1?: number;
  readonly b?: number;
}

export interface McpRouterBridgeRouteRequest {
  readonly op: "route";
  readonly query: string;
  readonly options?: McpVirtualRouteOptions;
  readonly includeSchemas?: boolean;
}

export interface McpRouterBridgeValidateRequest {
  readonly op: "validate";
  readonly tool: string;
  readonly parameters: unknown;
}

export interface McpRouterBridgeClassifyRequest {
  readonly op: "classify_failure";
  readonly text: string;
  readonly hardError: boolean;
}

export interface McpRouterBridgeProbeSplitRequest {
  readonly op: "probe_split";
  readonly calls: readonly McpPlannedCall[];
  readonly succeededTools: readonly string[];
  readonly probeThreshold?: number;
}

export interface McpRouterBridgeCompactRequest {
  readonly op: "compact";
  readonly content: string;
  readonly maxChars?: number;
  readonly digestMode?: boolean;
  readonly queryTokens?: readonly string[];
}

export type McpRouterBridgeRequest =
  | McpRouterBridgeInitRequest
  | McpRouterBridgeRouteRequest
  | McpRouterBridgeValidateRequest
  | McpRouterBridgeClassifyRequest
  | McpRouterBridgeProbeSplitRequest
  | McpRouterBridgeCompactRequest;

export interface McpRouterBridgeSession {
  handle(request: McpRouterBridgeRequest): Record<string, unknown>;
}

/** Create a stateful bridge session backed by `@omega/core`'s `McpVirtualRouter`. */
export function createMcpRouterBridgeSession(): McpRouterBridgeSession {
  let router: McpVirtualRouter | undefined;

  return {
    handle(request: McpRouterBridgeRequest): Record<string, unknown> {
      switch (request.op) {
        case "init": {
          router = new McpVirtualRouter(request.tools, {
            ...(request.k1 !== undefined ? { k1: request.k1 } : {}),
            ...(request.b !== undefined ? { b: request.b } : {}),
          });
          return {
            ok: true,
            toolCount: router.getCatalog().size,
            serverCount: router.getServers().length,
          };
        }
        case "route": {
          if (!router) return { ok: false, error: "router not initialized" };
          const result = router.route(request.query, request.options);
          return {
            ok: true,
            routedToolKeys: result.routedToolKeys,
            routedServers: result.routedServers,
            otherServersCatalog: result.otherServersCatalog,
            ...(request.includeSchemas === true
              ? { routedSchemas: router.formatRoutedSchemas(result.routedToolKeys) }
              : {}),
          };
        }
        case "validate": {
          if (!router) return { ok: false, error: "router not initialized" };
          const result = validateMcpToolCall(request.tool, request.parameters, router.getCatalog());
          return { ok: true, ...result };
        }
        case "classify_failure": {
          return {
            ok: true,
            ...classifyMcpToolFailure(request.text, request.hardError),
          };
        }
        case "probe_split": {
          const split = selectProbeBeforeFanoutBatch(
            request.calls,
            new Set(request.succeededTools),
            request.probeThreshold,
          );
          return {
            ok: true,
            immediate: split.immediate,
            probes: split.probes,
            deferredByTool: Object.fromEntries(split.deferredByTool.entries()),
          };
        }
        case "compact": {
          const text = compactMcpToolResult(request.content, {
            ...(request.maxChars !== undefined ? { maxChars: request.maxChars } : {}),
            ...(request.digestMode !== undefined ? { digestMode: request.digestMode } : {}),
            ...(request.queryTokens !== undefined ? { queryTokens: request.queryTokens } : {}),
          });
          return { ok: true, text };
        }
      }
    },
  };
}

/** Run the JSON-line stdio bridge loop when invoked as a standalone CLI process. */
export async function runMcpRouterBridgeStdio(): Promise<void> {
  const session = createMcpRouterBridgeSession();
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let response: Record<string, unknown>;
    try {
      const parsed = JSON.parse(trimmed) as McpRouterBridgeRequest;
      response = session.handle(parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      response = { ok: false, error: message };
    }
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("mcp-virtual-router-bridge.js") ||
    process.argv[1].endsWith("mcp-virtual-router-bridge.ts"));

if (isMain) {
  void runMcpRouterBridgeStdio();
}
