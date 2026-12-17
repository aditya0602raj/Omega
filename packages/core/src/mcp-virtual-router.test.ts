import { describe, expect, it } from "vitest";
import {
  McpVirtualRouter,
  classifyMcpToolFailure,
  coerceMcpToolParameters,
  compactMcpToolResult,
  selectProbeBeforeFanoutBatch,
  tokenizeMcpQuery,
  validateMcpToolCall,
  type McpVirtualToolDescriptor,
} from "./mcp-virtual-router.js";

const SAMPLE_CATALOG: readonly McpVirtualToolDescriptor[] = [
  {
    key: "Weather Data:get_forecast",
    server: "Weather Data",
    originalName: "get_forecast",
    description: "Fetch multi-day weather forecast and temperature for a city.",
    inputSchema: {
      type: "object",
      properties: {
        city: { type: "string", description: "City name" },
        days: { type: "integer", description: "Number of forecast days" },
        metric: { type: "boolean" },
      },
      required: ["city"],
    },
  },
  {
    key: "Weather Data:get_alerts",
    server: "Weather Data",
    originalName: "get_alerts",
    description: "Retrieve active severe weather alerts for a region.",
    inputSchema: {
      type: "object",
      properties: { region: { type: "string" } },
      required: ["region"],
    },
  },
  {
    key: "Math MCP:matrix_multiply",
    server: "Math MCP",
    originalName: "matrix_multiply",
    description: "Compute matrix multiplication and determinant.",
    inputSchema: {
      type: "object",
      properties: {
        a: { type: "array" },
        b: { type: "array" },
      },
      required: ["a", "b"],
    },
  },
  {
    key: "Wikipedia:search_articles",
    server: "Wikipedia",
    originalName: "search_articles",
    description: "Search Wikipedia encyclopedia articles by topic.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        limit: { type: "integer" },
      },
      required: ["query"],
    },
  },
  {
    key: "Time MCP:get_current_time",
    server: "Time MCP",
    originalName: "get_current_time",
    description: "Get the current time in an IANA timezone.",
    inputSchema: {
      type: "object",
      properties: { timezone: { type: "string" } },
      required: ["timezone"],
    },
  },
  {
    key: "OKX Exchange:get_ticker",
    server: "OKX Exchange",
    originalName: "get_ticker",
    description: "Fetch live cryptocurrency ticker price from OKX exchange.",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" } },
      required: ["symbol"],
    },
  },
];

describe("McpVirtualRouter", () => {
  it("tokenizes camelCase, strips stop words, and stems plurals", () => {
    const tokens = tokenizeMcpQuery("getWeatherForecasts for cities in 2026");
    expect(tokens).toContain("weather");
    expect(tokens).toContain("forecast");
    expect(tokens).toContain("city");
    expect(tokens).not.toContain("for");
    expect(tokens).not.toContain("2026");
  });

  it("routes whole-server-coherently and lists remaining servers in catalog", () => {
    const router = new McpVirtualRouter(SAMPLE_CATALOG);
    const result = router.route("What is the 5 day weather forecast and alerts for Tokyo?", {
      topServers: 2,
    });
    expect(result.routedServers).toContain("Weather Data");
    expect(result.routedToolKeys).toContain("Weather Data:get_forecast");
    expect(result.routedToolKeys).toContain("Weather Data:get_alerts");
    expect(result.routedServers.length).toBeLessThanOrEqual(3);
    expect(result.otherServersCatalog).not.toContain("- Weather Data (");
    expect(result.otherServersCatalog).toContain("OKX Exchange");
  });

  it("adds Time MCP automatically when temporal cues appear in the query", () => {
    const router = new McpVirtualRouter(SAMPLE_CATALOG);
    const result = router.route("Check OKX Exchange ticker for today in Tokyo timezone", {
      topServers: 1,
    });
    expect(result.routedServers).toContain("OKX Exchange");
    expect(result.routedServers).toContain("Time MCP");
  });

  it("restricts to pinned servers and tools when warmPinnedOnly is enabled", () => {
    const router = new McpVirtualRouter(SAMPLE_CATALOG);
    const result = router.route("weather forecast and matrix multiply", {
      pinnedServers: ["Weather Data"],
      pinnedTools: ["Math MCP:matrix_multiply"],
      warmPinnedOnly: true,
    });
    expect(result.routedToolKeys).toEqual([
      "Math MCP:matrix_multiply",
      "Weather Data:get_forecast",
      "Weather Data:get_alerts",
    ]);
    expect(result.otherServersCatalog).toContain("Wikipedia");
  });

  it("handles empty catalogs and empty queries cleanly", () => {
    const router = new McpVirtualRouter([]);
    const result = router.route("");
    expect(result.routedToolKeys).toEqual([]);
    expect(result.otherServersCatalog).toBe("(all connected servers already loaded)");
  });
});

describe("coerceMcpToolParameters and validateMcpToolCall", () => {
  it("strips undeclared and meta keys and coerces primitive types", () => {
    const schema = SAMPLE_CATALOG[0]!.inputSchema!;
    const coerced = coerceMcpToolParameters(
      {
        city: 10001,
        days: "5",
        metric: "true",
        __intent: "check weather",
        hallucinatedKey: "drop-me",
      },
      schema,
    );
    expect(coerced).toEqual({ city: "10001", days: 5, metric: true });
  });

  it("resolves case-insensitive keys and unambiguous bare original names", () => {
    const router = new McpVirtualRouter(SAMPLE_CATALOG);
    const byCase = validateMcpToolCall(
      "weather data:get_forecast",
      { city: "Paris", days: "3" },
      router.getCatalog(),
    );
    expect(byCase.valid).toBe(true);
    expect(byCase.resolvedToolKey).toBe("Weather Data:get_forecast");
    expect(byCase.coercedParameters).toEqual({ city: "Paris", days: 3 });

    const byBare = validateMcpToolCall("get_ticker", { symbol: "BTC-USDT" }, router.getCatalog());
    expect(byBare.valid).toBe(true);
    expect(byBare.resolvedToolKey).toBe("OKX Exchange:get_ticker");
  });

  it("rejects missing required fields, wrong types, non-objects, and unsafe prototype keys", () => {
    const router = new McpVirtualRouter(SAMPLE_CATALOG);
    const missingReq = validateMcpToolCall(
      "Weather Data:get_forecast",
      { days: "3" },
      router.getCatalog(),
    );
    expect(missingReq.valid).toBe(false);
    expect(missingReq.errors[0]).toContain("city");

    const badType = validateMcpToolCall(
      "Weather Data:get_forecast",
      { city: "Paris", days: "not-a-number" },
      router.getCatalog(),
    );
    expect(badType.valid).toBe(false);
    expect(badType.errors[0]).toContain("days");

    const nonObj = validateMcpToolCall("Weather Data:get_forecast", ["Paris"], router.getCatalog());
    expect(nonObj.valid).toBe(false);

    const hostile = coerceMcpToolParameters(
      JSON.parse('{"city":"Rome","__proto__":{"polluted":true},"constructor":"bad"}') as Record<
        string,
        unknown
      >,
      SAMPLE_CATALOG[0]!.inputSchema,
    );
    expect(Object.keys(hostile)).toEqual(["city"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("classifyMcpToolFailure and selectProbeBeforeFanoutBatch", () => {
  it("classifies permanent endpoint removal and 429 rate limits accurately", () => {
    expect(classifyMcpToolFailure("HTTP 410 Gone: endpoint has been removed", true)).toEqual({
      permanent: true,
      rateLimited: false,
    });
    expect(
      classifyMcpToolFailure("Status 429: Too Many Requests rate limit exceeded", true),
    ).toEqual({
      permanent: false,
      rateLimited: true,
    });
    const largeNormalPayload = `${"x".repeat(600)} mentions 410 gone in an article`;
    expect(classifyMcpToolFailure(largeNormalPayload, false)).toEqual({
      permanent: false,
      rateLimited: false,
    });
  });

  it("splits unverified >=3-call tool batches into 1 probe plus deferred calls", () => {
    const calls = [
      { tool: "DEX:pools", parameters: { net: "eth" } },
      { tool: "DEX:pools", parameters: { net: "sol" } },
      { tool: "DEX:pools", parameters: { net: "arb" } },
      { tool: "Weather:forecast", parameters: { city: "NYC" } },
    ];
    const split = selectProbeBeforeFanoutBatch(calls, new Set());
    expect(split.immediate).toHaveLength(1);
    expect(split.probes).toHaveLength(1);
    expect(split.probes[0]?.parameters).toEqual({ net: "eth" });
    expect(split.deferredByTool.get("DEX:pools")).toHaveLength(2);

    const alreadyVerified = selectProbeBeforeFanoutBatch(calls, new Set(["DEX:pools"]));
    expect(alreadyVerified.immediate).toHaveLength(4);
    expect(alreadyVerified.probes).toHaveLength(0);
  });
});

describe("compactMcpToolResult", () => {
  it("minifies JSON losslessly under threshold and structurally prunes oversized JSON", () => {
    const normal = JSON.stringify({ id: 1, title: "Hello", items: [1, 2, 3] }, null, 2);
    expect(compactMcpToolResult(normal, { maxChars: 1000 })).toBe(
      '{"id":1,"title":"Hello","items":[1,2,3]}',
    );

    const hugeObj: Record<string, unknown> = {
      matching_metric: "keep-me",
      raw_html: "<div>".repeat(400),
    };
    for (let i = 0; i < 60; i++) {
      hugeObj[`extra_field_${i}`] = `val_${i}`;
    }
    const compacted = compactMcpToolResult(JSON.stringify(hugeObj), {
      maxChars: 8000,
      losslessThresholdChars: 100,
      queryTokens: ["metric"],
    });
    expect(compacted).toContain("matching_metric");
    expect(compacted).toContain("_omitted_keys");
    expect(compacted).not.toContain("<div><div><div>");
  });
});
