import { describe, expect, it } from "vitest";
import { createMcpRouterBridgeSession } from "./mcp-virtual-router-bridge.js";

describe("createMcpRouterBridgeSession", () => {
  it("handles init, route, validate, classify_failure, probe_split, and compact ops", () => {
    const session = createMcpRouterBridgeSession();
    expect(session.handle({ op: "route", query: "test" })).toEqual({
      ok: false,
      error: "router not initialized",
    });

    const init = session.handle({
      op: "init",
      tools: [
        {
          key: "Weather:forecast",
          server: "Weather",
          originalName: "forecast",
          description: "City weather forecast",
          inputSchema: {
            type: "object",
            properties: { city: { type: "string" }, days: { type: "integer" } },
            required: ["city"],
          },
        },
        {
          key: "Math:add",
          server: "Math",
          originalName: "add",
          description: "Add two numbers",
          inputSchema: {
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
          },
        },
      ],
    });
    expect(init).toEqual({ ok: true, toolCount: 2, serverCount: 2 });

    const routed = session.handle({
      op: "route",
      query: "weather forecast for Boston",
      options: { topServers: 1 },
      includeSchemas: true,
    });
    expect(routed.ok).toBe(true);
    expect(routed.routedServers).toEqual(["Weather"]);
    expect(String(routed.routedSchemas)).toContain("Weather:forecast");

    const validated = session.handle({
      op: "validate",
      tool: "forecast",
      parameters: { city: "Boston", days: "4", __extra: "strip" },
    });
    expect(validated).toEqual({
      ok: true,
      valid: true,
      resolvedToolKey: "Weather:forecast",
      coercedParameters: { city: "Boston", days: 4 },
      errors: [],
    });

    const classified = session.handle({
      op: "classify_failure",
      text: "HTTP 410 Gone: permanently removed",
      hardError: true,
    });
    expect(classified).toEqual({ ok: true, permanent: true, rateLimited: false });

    const split = session.handle({
      op: "probe_split",
      calls: [
        { tool: "Math:add", parameters: { a: 1, b: 2 } },
        { tool: "Math:add", parameters: { a: 3, b: 4 } },
        { tool: "Math:add", parameters: { a: 5, b: 6 } },
      ],
      succeededTools: [],
    });
    expect(split.ok).toBe(true);
    expect(split.probes).toHaveLength(1);
    expect((split.deferredByTool as Record<string, unknown[]>)["Math:add"]).toHaveLength(2);

    const compacted = session.handle({
      op: "compact",
      content: JSON.stringify({ ok: true, n: 1 }, null, 2),
      maxChars: 200,
    });
    expect(compacted).toEqual({ ok: true, text: '{"ok":true,"n":1}' });
  });
});
