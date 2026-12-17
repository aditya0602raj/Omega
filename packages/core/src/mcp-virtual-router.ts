/**
 * Provider-agnostic Virtual MCP dynamic tool router, parameter coercer,
 * probe-before-fanout circuit breaker, and structural JSON payload compactor.
 */

export interface McpVirtualToolDescriptor {
  readonly key: string;
  readonly server: string;
  readonly originalName: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
}

export interface McpVirtualRouterOptions {
  readonly k1?: number;
  readonly b?: number;
  readonly defaultTopServers?: number;
  readonly defaultMaxTools?: number;
}

export interface McpVirtualRouteOptions {
  readonly topServers?: number;
  readonly maxTools?: number;
  readonly pinnedServers?: readonly string[];
  readonly pinnedTools?: readonly string[];
  readonly warmPinnedOnly?: boolean;
  readonly extraQueryTerms?: readonly string[];
}

export interface McpScoredEntry<T extends string = string> {
  readonly id: T;
  readonly score: number;
}

export interface McpVirtualRouteResult {
  readonly routedToolKeys: readonly string[];
  readonly routedServers: readonly string[];
  readonly serverScores: readonly McpScoredEntry[];
  readonly otherServersCatalog: string;
}

export interface McpToolCoercionResult {
  readonly valid: boolean;
  readonly resolvedToolKey: string;
  readonly coercedParameters: Record<string, unknown>;
  readonly errors: readonly string[];
}

export interface McpCompactOptions {
  readonly maxChars?: number;
  readonly digestMode?: boolean;
  readonly queryTokens?: readonly string[];
  readonly losslessThresholdChars?: number;
}

export interface McpToolFailureClassification {
  readonly permanent: boolean;
  readonly rateLimited: boolean;
}

export interface McpPlannedCall {
  readonly tool: string;
  readonly parameters: Record<string, unknown>;
}

export interface McpProbeFanoutSplit<T extends McpPlannedCall = McpPlannedCall> {
  readonly immediate: readonly T[];
  readonly probes: readonly T[];
  readonly deferredByTool: ReadonlyMap<string, readonly T[]>;
}

const MCP_STOP_WORDS = new Set<string>([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
  "my",
  "me",
  "we",
  "please",
  "can",
  "you",
  "need",
  "want",
  "using",
  "via",
  "this",
  "these",
  "those",
  "their",
  "them",
  "they",
  "have",
  "has",
  "had",
  "just",
  "really",
  "could",
  "would",
  "should",
  "also",
  "some",
  "about",
  "all",
  "any",
  "both",
  "each",
  "more",
  "most",
  "only",
  "over",
  "under",
  "after",
  "before",
  "between",
  "through",
  "during",
  "without",
  "within",
  "across",
  "above",
  "below",
  "when",
  "what",
  "where",
  "which",
  "while",
  "will",
  "such",
  "like",
  "make",
  "take",
  "help",
  "work",
  "your",
  "our",
  "its",
  "not",
  "but",
  "than",
  "then",
  "out",
  "off",
  "up",
  "down",
  "how",
  "who",
  "why",
  "new",
  "one",
  "two",
  "get",
  "list",
  "search",
  "find",
  "fetch",
  "retrieve",
  "show",
  "check",
  "return",
  "returns",
  "returned",
  "tool",
  "tools",
  "server",
  "servers",
  "mcp",
  "api",
  "apis",
  "data",
  "info",
  "information",
  "result",
  "results",
  "detail",
  "details",
  "item",
  "items",
  "value",
  "values",
  "type",
  "types",
  "name",
  "names",
  "string",
  "integer",
  "number",
  "boolean",
  "array",
  "object",
  "param",
  "parameter",
  "parameters",
  "input",
  "output",
  "default",
  "optional",
  "required",
  "example",
  "examples",
  "format",
  "query",
  "queries",
  "filter",
  "filters",
  "limit",
  "max",
  "min",
  "count",
  "page",
  "size",
  "sort",
  "order",
  "true",
  "false",
  "null",
  "none",
  "used",
  "use",
  "based",
  "specific",
  "given",
  "provide",
  "provides",
  "provided",
  "available",
  "support",
  "supported",
  "include",
  "includes",
  "including",
  "valid",
  "current",
  "id",
  "ids",
  "key",
  "keys",
  "text",
  "content",
  "field",
  "fields",
  "response",
  "request",
  "call",
  "calls",
  "specify",
  "specified",
  "matching",
  "match",
  "related",
  "relevant",
  "additional",
  "summary",
  "overview",
  "full",
  "complete",
  "comprehensive",
  "detailed",
  "various",
  "multiple",
]);

const PERMANENT_ERROR_MARKERS: readonly string[] = [
  "permanently removed",
  "endpoint has been removed",
  "410 gone",
  "status code 410",
  "http 410",
  "endpoint is deprecated",
  "no longer supported",
  "method not found",
  "unknown tool",
  "not implemented",
  "invalid api key",
  "missing api key",
  "unauthorized",
  "401 unauthorized",
  "403 forbidden",
];

const RATE_LIMIT_MARKERS: readonly string[] = [
  "rate limit",
  "over_rate_limit",
  "too many requests",
  "quota exceeded",
  "throttl",
];

const RATE_LIMIT_CONTEXT_WORDS: readonly string[] = [
  "rate",
  "limit",
  "too many",
  "http",
  "status",
  "error",
  "quota",
  "client",
];

const HIGH_SIGNAL_JSON_KEYS = new Set<string>([
  "id",
  "name",
  "fullname",
  "title",
  "url",
  "href",
  "link",
  "date",
  "time",
  "timestamp",
  "count",
  "total",
  "price",
  "cost",
  "score",
  "rank",
  "rating",
  "value",
  "unit",
  "units",
  "required",
  "parameters",
  "parameter",
  "security",
  "securityschemes",
  "auth",
  "authentication",
  "paths",
  "operationid",
  "method",
  "route",
  "endpoint",
  "summary",
  "status",
  "error",
  "message",
  "results",
  "data",
  "items",
  "records",
  "metrics",
  "downloads",
  "likes",
  "tags",
  "category",
  "phase",
  "interventions",
  "conditions",
  "outcomes",
  "pmid",
  "doi",
  "authors",
  "author",
  "year",
  "abstract",
  "gene",
  "symbol",
  "variant",
  "disease",
  "drug",
  "parkcode",
  "states",
  "designation",
  "latitude",
  "longitude",
  "lat",
  "lng",
  "location",
  "address",
  "distance",
  "duration",
  "elevation",
  "temperature",
  "temp",
  "humidity",
  "wind",
  "weather",
  "forecast",
  "volume",
  "close",
  "open",
  "high",
  "low",
  "change",
  "percent",
  "pct",
  "limit",
  "page",
  "per_page",
  "pagination",
  "schema",
  "comments",
  "num_comments",
  "upvotes",
  "subreddit",
  "brand",
  "model",
  "models",
  "type",
  "code",
]);

const NOISY_JSON_KEYS = new Set<string>([
  "examples",
  "example",
  "x-github",
  "x-webhooks",
  "html",
  "raw_html",
  "svg",
  "base64",
  "icon_svg",
]);

const TEMPORAL_QUERY_CUES: readonly string[] = [
  "today",
  "past 7",
  "last 7",
  "last week",
  "past week",
  "recent",
  "upcoming",
  "current time",
  "days ago",
  "next 7",
  "timezone",
  "current date",
];

const UNSAFE_OBJECT_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (
    token.endsWith("es") &&
    token.length > 4 &&
    "sxzho".includes(token.charAt(token.length - 3))
  ) {
    return token.slice(0, -2);
  }
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) {
    return token.slice(0, -1);
  }
  return token;
}

/** Tokenize text for Okapi BM25-IDF MCP server and tool ranking. */
export function tokenizeMcpQuery(text: string): string[] {
  if (!text) return [];
  const expanded = text.replace(/([a-z])([A-Z])/g, "$1 $2");
  const matches = expanded.toLowerCase().match(/[a-z0-9]+/g);
  if (!matches) return [];
  const tokens: string[] = [];
  for (const raw of matches) {
    if (raw.length < 2 || MCP_STOP_WORDS.has(raw) || /^\d+$/.test(raw)) {
      continue;
    }
    const stemmed = stemToken(raw);
    if (stemmed.length >= 2 && !MCP_STOP_WORDS.has(stemmed)) {
      tokens.push(stemmed);
    }
  }
  return tokens;
}

/** Strip undeclared keys and coerce primitive parameter values to match a JSON Schema. */
export function coerceMcpToolParameters(
  parameters: Readonly<Record<string, unknown>>,
  schema: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (!schema || !isPlainRecord(schema.properties)) {
    const shallow: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(parameters)) {
      if (!UNSAFE_OBJECT_KEYS.has(key) && !key.startsWith("__")) {
        shallow[key] = val;
      }
    }
    return shallow;
  }

  const properties = schema.properties;
  const allowExtra =
    schema.additionalProperties === true || isPlainRecord(schema.additionalProperties);
  const coerced: Record<string, unknown> = {};

  for (const [key, rawVal] of Object.entries(parameters)) {
    if (UNSAFE_OBJECT_KEYS.has(key) || key.startsWith("__")) {
      continue;
    }
    const isDeclared = Object.hasOwn(properties, key);
    if (!isDeclared && !allowExtra) {
      continue;
    }
    if (!isDeclared) {
      coerced[key] = rawVal;
      continue;
    }
    const propSpec = properties[key];
    coerced[key] = coercePrimitiveValue(rawVal, isPlainRecord(propSpec) ? propSpec : undefined);
  }

  return coerced;
}

function coercePrimitiveValue(
  value: unknown,
  propSpec: Readonly<Record<string, unknown>> | undefined,
): unknown {
  if (!propSpec) return value;
  const expected = propSpec.type;
  if (expected === "integer" && typeof value === "string") {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
  } else if (expected === "number" && typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  } else if (expected === "boolean" && typeof value === "string") {
    const lowered = value.trim().toLowerCase();
    if (lowered === "true") return true;
    if (lowered === "false") return false;
  } else if (expected === "string" && typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return value;
}

function matchesSchemaType(value: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) {
    return expected.some((entry) => matchesSchemaType(value, entry));
  }
  switch (expected) {
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainRecord(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

/** Resolve tool key, coerce parameters against declared schema, and validate required fields/types. */
export function validateMcpToolCall(
  toolKey: string,
  parameters: unknown,
  catalog: ReadonlyMap<string, McpVirtualToolDescriptor>,
): McpToolCoercionResult {
  if (typeof toolKey !== "string" || toolKey.trim().length === 0) {
    return {
      valid: false,
      resolvedToolKey: "",
      coercedParameters: {},
      errors: ["tool name is empty or missing"],
    };
  }

  let resolvedKey = toolKey.trim();
  let descriptor = catalog.get(resolvedKey);

  if (!descriptor) {
    const loweredTarget = resolvedKey.toLowerCase();
    for (const [candidateKey, candidateDesc] of catalog.entries()) {
      if (candidateKey.toLowerCase() === loweredTarget) {
        resolvedKey = candidateKey;
        descriptor = candidateDesc;
        break;
      }
    }
  }

  if (!descriptor) {
    const bareMatches: McpVirtualToolDescriptor[] = [];
    for (const candidateDesc of catalog.values()) {
      if (candidateDesc.originalName === resolvedKey) {
        bareMatches.push(candidateDesc);
      }
    }
    if (bareMatches.length === 1 && bareMatches[0] !== undefined) {
      descriptor = bareMatches[0];
      resolvedKey = descriptor.key;
    }
  }

  if (!descriptor) {
    return {
      valid: false,
      resolvedToolKey: resolvedKey,
      coercedParameters: isPlainRecord(parameters) ? { ...parameters } : {},
      errors: [`unknown tool '${toolKey}' (not in connected MCP servers)`],
    };
  }

  if (!isPlainRecord(parameters)) {
    return {
      valid: false,
      resolvedToolKey: resolvedKey,
      coercedParameters: {},
      errors: [
        `parameters must be a JSON object, got ${Array.isArray(parameters) ? "array" : typeof parameters}`,
      ],
    };
  }

  const schema = descriptor.inputSchema;
  if (!schema) {
    return {
      valid: true,
      resolvedToolKey: resolvedKey,
      coercedParameters: coerceMcpToolParameters(parameters, undefined),
      errors: [],
    };
  }

  const coerced = coerceMcpToolParameters(parameters, schema);
  const errors: string[] = [];

  if (Array.isArray(schema.required)) {
    for (const reqField of schema.required) {
      if (typeof reqField === "string" && !Object.hasOwn(coerced, reqField)) {
        errors.push(`input: '${reqField}' is a required property`);
      }
    }
  }

  if (isPlainRecord(schema.properties)) {
    for (const [propName, propVal] of Object.entries(coerced)) {
      if (!Object.hasOwn(schema.properties, propName)) continue;
      const propSpec = schema.properties[propName];
      if (!isPlainRecord(propSpec)) continue;
      if (propSpec.type !== undefined && !matchesSchemaType(propVal, propSpec.type)) {
        errors.push(`input.${propName}: expected type ${JSON.stringify(propSpec.type)}`);
      }
      if (Array.isArray(propSpec.enum) && !propSpec.enum.includes(propVal)) {
        errors.push(`input.${propName}: value not in allowed enum`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    resolvedToolKey: resolvedKey,
    coercedParameters: coerced,
    errors,
  };
}

/** Classify whether a tool error indicates a permanent endpoint outage or rate limiting. */
export function classifyMcpToolFailure(
  text: string,
  hardError: boolean,
): McpToolFailureClassification {
  const trimmed = (text ?? "").trim();
  if (!hardError && trimmed.length >= 500) {
    return { permanent: false, rateLimited: false };
  }
  const head = trimmed.slice(0, 600).toLowerCase();
  const permanent = PERMANENT_ERROR_MARKERS.some((marker) => head.includes(marker));
  const has429 =
    /\b(?:http|status|error|code)?\s*429\b/.test(head) &&
    RATE_LIMIT_CONTEXT_WORDS.some((word) => head.includes(word));
  const rateLimited = has429 || RATE_LIMIT_MARKERS.some((marker) => head.includes(marker));
  return { permanent, rateLimited };
}

/**
 * Split a parallel wave so unverified tools with >= probeThreshold calls run a single
 * probe call first before fanning out the remaining calls.
 */
export function selectProbeBeforeFanoutBatch<T extends McpPlannedCall>(
  calls: readonly T[],
  succeededTools: ReadonlySet<string>,
  probeThreshold = 3,
): McpProbeFanoutSplit<T> {
  const threshold = Math.max(2, probeThreshold);
  const counts = new Map<string, number>();
  for (const call of calls) {
    counts.set(call.tool, (counts.get(call.tool) ?? 0) + 1);
  }

  const probeTools = new Set<string>();
  for (const [toolKey, count] of counts.entries()) {
    if (count >= threshold && !succeededTools.has(toolKey)) {
      probeTools.add(toolKey);
    }
  }

  if (probeTools.size === 0) {
    return {
      immediate: [...calls],
      probes: [],
      deferredByTool: new Map(),
    };
  }

  const immediate: T[] = [];
  const probes: T[] = [];
  const deferredByTool = new Map<string, T[]>();
  const probedSeen = new Set<string>();

  for (const call of calls) {
    if (!probeTools.has(call.tool)) {
      immediate.push(call);
      continue;
    }
    if (!probedSeen.has(call.tool)) {
      probedSeen.add(call.tool);
      probes.push(call);
    } else {
      const bucket = deferredByTool.get(call.tool) ?? [];
      bucket.push(call);
      deferredByTool.set(call.tool, bucket);
    }
  }

  return { immediate, probes, deferredByTool };
}

function extractQueryRelevantJson(
  value: unknown,
  queryTokens: ReadonlySet<string>,
  maxStr: number,
  maxList: number,
  depth: number,
  maxDepth: number,
): unknown {
  if (depth > maxDepth) {
    if (isPlainRecord(value)) {
      const keys = Object.keys(value);
      return { [`_keys(${keys.length})`]: keys.slice(0, 10) };
    }
    if (Array.isArray(value)) {
      return `[list:${value.length}]`;
    }
    return String(value).slice(0, 100);
  }
  if (typeof value === "string") {
    return value.length <= maxStr
      ? value
      : `${value.slice(0, Math.max(16, maxStr - 18))}...[${value.length}c]`;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length <= maxList) {
      return value.map((entry) =>
        extractQueryRelevantJson(entry, queryTokens, maxStr, maxList, depth + 1, maxDepth),
      );
    }
    const headCount = Math.max(1, maxList - 3);
    const head = value
      .slice(0, headCount)
      .map((entry) =>
        extractQueryRelevantJson(entry, queryTokens, maxStr, maxList, depth + 1, maxDepth),
      );
    const tail = value
      .slice(-2)
      .map((entry) =>
        extractQueryRelevantJson(entry, queryTokens, maxStr, maxList, depth + 1, maxDepth),
      );
    return [...head, `...(${value.length - headCount - 2} omitted of ${value.length})...`, ...tail];
  }
  if (isPlainRecord(value)) {
    const entries = Object.entries(value);
    const out: Record<string, unknown> = {};
    if (entries.length > 40) {
      const scored = entries.map(([key, entryVal]) => {
        const lowered = key.toLowerCase();
        let priority = 1;
        if (NOISY_JSON_KEYS.has(lowered)) {
          priority = -1;
        } else {
          let matchedQuery = false;
          for (const qt of queryTokens) {
            if (qt.length >= 3 && lowered.includes(qt)) {
              matchedQuery = true;
              break;
            }
          }
          if (matchedQuery) {
            priority = 3;
          } else if (HIGH_SIGNAL_JSON_KEYS.has(lowered)) {
            priority = 2;
          }
        }
        return { priority, key, entryVal };
      });
      scored.sort((a, b) => b.priority - a.priority);
      const kept = scored.slice(0, 40).filter((entry) => entry.priority >= 0);
      const omitted = entries.length - kept.length;
      for (const entry of kept) {
        if (UNSAFE_OBJECT_KEYS.has(entry.key)) continue;
        out[entry.key] = extractQueryRelevantJson(
          entry.entryVal,
          queryTokens,
          maxStr,
          maxList,
          depth + 1,
          maxDepth,
        );
      }
      if (omitted > 0) {
        out._omitted_keys = omitted;
      }
      return out;
    }
    for (const [key, entryVal] of entries) {
      if (UNSAFE_OBJECT_KEYS.has(key)) continue;
      const lowered = key.toLowerCase();
      if (NOISY_JSON_KEYS.has(lowered)) {
        const serialized = typeof entryVal === "string" ? entryVal : JSON.stringify(entryVal);
        if (serialized.length > 400) {
          out[key] = `<omitted ${serialized.length}c>`;
          continue;
        }
      }
      out[key] = extractQueryRelevantJson(
        entryVal,
        queryTokens,
        maxStr,
        maxList,
        depth + 1,
        maxDepth,
      );
    }
    return out;
  }
  return String(value).slice(0, maxStr);
}

/**
 * Compact an MCP tool output losslessly up to the lossless threshold, applying
 * query-relevance structural JSON pruning for multi-megabyte payloads.
 */
export function compactMcpToolResult(content: string, options: McpCompactOptions = {}): string {
  const maxChars = options.maxChars ?? 12_000;
  const digestMode = options.digestMode ?? false;
  const losslessThreshold = options.losslessThresholdChars ?? (digestMode ? 25_000 : 48_000);
  const raw = content ?? "";
  if (raw.length === 0) return "";

  const stripped = raw.trim();
  const queryTokenSet = new Set<string>(options.queryTokens ?? []);
  let text: string;

  if ((stripped.startsWith("{") || stripped.startsWith("[")) && raw.length <= 8_500_000) {
    try {
      const parsed: unknown = JSON.parse(stripped);
      if (raw.length > losslessThreshold) {
        const pruned = extractQueryRelevantJson(
          parsed,
          queryTokenSet,
          digestMode ? 180 : 360,
          digestMode ? 18 : 40,
          0,
          digestMode ? 5 : 7,
        );
        text = JSON.stringify(pruned);
      } else {
        text = JSON.stringify(parsed);
      }
    } catch {
      text =
        raw.length > 220_000
          ? `${stripped.slice(0, 180_000)}\n...[middle omitted]...\n${stripped.slice(-25_000)}`
          : stripped;
    }
  } else {
    text =
      raw.length > 220_000
        ? `${stripped.slice(0, 180_000)}\n...[middle omitted from multi-MB payload]...\n${stripped.slice(-25_000)}`
        : stripped;
  }

  if (text.length <= maxChars) return text;
  const tailLen = Math.min(1_600, Math.max(300, Math.floor(maxChars / 6)));
  const headLen = Math.max(400, maxChars - tailLen - 90);
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n...[truncated ${omitted} chars of ${text.length}]...\n${text.slice(-tailLen)}`;
}

/**
 * Whole-server-coherent Okapi BM25-IDF Virtual MCP tool router.
 * Ranks both individual tools and whole servers so agents receive complete,
 * untruncated schemas for the relevant servers plus a 1-line catalog of
 * remaining connected servers for zero-round on-demand expansion.
 */
export class McpVirtualRouter {
  private readonly k1: number;
  private readonly b: number;
  private readonly defaultTopServers: number;
  private readonly defaultMaxTools: number;

  private readonly catalog: Map<string, McpVirtualToolDescriptor>;
  private readonly toolKeys: readonly string[];
  private readonly serverToTools: Map<string, string[]>;
  private readonly servers: readonly string[];

  private readonly toolPostings: Map<string, Array<{ idx: number; tf: number }>>;
  private readonly toolDocLengths: number[];
  private readonly toolIdf: Map<string, number>;
  private readonly avgToolDocLength: number;

  private readonly serverPostings: Map<string, Array<{ idx: number; tf: number }>>;
  private readonly serverDocLengths: number[];
  private readonly serverIdf: Map<string, number>;
  private readonly avgServerDocLength: number;

  constructor(tools: readonly McpVirtualToolDescriptor[], options: McpVirtualRouterOptions = {}) {
    this.k1 = options.k1 ?? 1.5;
    this.b = options.b ?? 0.75;
    this.defaultTopServers = options.defaultTopServers ?? 3;
    this.defaultMaxTools = options.defaultMaxTools ?? 64;

    this.catalog = new Map();
    this.serverToTools = new Map();
    for (const descriptor of tools) {
      this.catalog.set(descriptor.key, descriptor);
    }

    this.toolKeys = [...this.catalog.keys()].sort();
    this.toolPostings = new Map();
    this.toolDocLengths = [];
    this.toolIdf = new Map();

    let totalToolLength = 0;
    for (let idx = 0; idx < this.toolKeys.length; idx++) {
      const key = this.toolKeys[idx]!;
      const info = this.catalog.get(key)!;
      const bucket = this.serverToTools.get(info.server) ?? [];
      bucket.push(key);
      this.serverToTools.set(info.server, bucket);

      const desc = (info.description ?? "").slice(0, 320);
      const propParts: string[] = [];
      const props =
        info.inputSchema && isPlainRecord(info.inputSchema.properties)
          ? info.inputSchema.properties
          : undefined;
      if (props) {
        for (const [propName, propSpec] of Object.entries(props)) {
          propParts.push(propName);
          if (isPlainRecord(propSpec) && typeof propSpec.description === "string") {
            propParts.push(propSpec.description.slice(0, 100));
          }
        }
      }

      const tfMap = new Map<string, number>();
      for (const tok of tokenizeMcpQuery(info.server)) {
        tfMap.set(tok, (tfMap.get(tok) ?? 0) + 4.0);
      }
      for (const tok of tokenizeMcpQuery(info.originalName)) {
        tfMap.set(tok, (tfMap.get(tok) ?? 0) + 3.0);
      }
      for (const tok of tokenizeMcpQuery(`${desc} ${propParts.join(" ")}`)) {
        tfMap.set(tok, (tfMap.get(tok) ?? 0) + 1.0);
      }

      let docLen = 0;
      for (const weight of tfMap.values()) docLen += weight;
      if (docLen <= 0) docLen = 1.0;
      this.toolDocLengths.push(docLen);
      totalToolLength += docLen;

      for (const [term, tf] of tfMap.entries()) {
        const postings = this.toolPostings.get(term) ?? [];
        postings.push({ idx, tf });
        this.toolPostings.set(term, postings);
      }
    }

    const numTools = this.toolKeys.length;
    this.avgToolDocLength = numTools > 0 ? totalToolLength / numTools : 1.0;
    for (const [term, postings] of this.toolPostings.entries()) {
      const df = postings.length;
      this.toolIdf.set(term, Math.log(1.0 + (numTools - df + 0.5) / (df + 0.5)));
    }

    this.servers = [...this.serverToTools.keys()].sort();
    this.serverPostings = new Map();
    this.serverDocLengths = [];
    this.serverIdf = new Map();

    let totalServerLength = 0;
    for (let sIdx = 0; sIdx < this.servers.length; sIdx++) {
      const srv = this.servers[sIdx]!;
      const stf = new Map<string, number>();
      for (const tok of tokenizeMcpQuery(srv)) {
        stf.set(tok, (stf.get(tok) ?? 0) + 5.0);
      }
      const seenDescTerms = new Set<string>();
      for (const toolKey of this.serverToTools.get(srv) ?? []) {
        const info = this.catalog.get(toolKey)!;
        for (const tok of new Set(tokenizeMcpQuery(info.originalName))) {
          stf.set(tok, (stf.get(tok) ?? 0) + 3.0);
        }
        const desc = (info.description ?? "").slice(0, 220);
        for (const tok of new Set(tokenizeMcpQuery(desc))) {
          stf.set(tok, (stf.get(tok) ?? 0) + 1.2);
          seenDescTerms.add(tok);
        }
        const props =
          info.inputSchema && isPlainRecord(info.inputSchema.properties)
            ? info.inputSchema.properties
            : undefined;
        if (props) {
          for (const [propName, propSpec] of Object.entries(props)) {
            for (const tok of new Set(tokenizeMcpQuery(propName))) {
              stf.set(tok, (stf.get(tok) ?? 0) + 1.0);
            }
            if (isPlainRecord(propSpec) && typeof propSpec.description === "string") {
              for (const tok of new Set(tokenizeMcpQuery(propSpec.description.slice(0, 80)))) {
                if (!seenDescTerms.has(tok)) {
                  stf.set(tok, (stf.get(tok) ?? 0) + 0.5);
                }
              }
            }
          }
        }
      }

      let serverDocLen = 0;
      for (const weight of stf.values()) serverDocLen += weight;
      if (serverDocLen <= 0) serverDocLen = 1.0;
      this.serverDocLengths.push(serverDocLen);
      totalServerLength += serverDocLen;

      for (const [term, tf] of stf.entries()) {
        const postings = this.serverPostings.get(term) ?? [];
        postings.push({ idx: sIdx, tf });
        this.serverPostings.set(term, postings);
      }
    }

    const numServers = this.servers.length;
    this.avgServerDocLength = numServers > 0 ? totalServerLength / numServers : 1.0;
    for (const [term, postings] of this.serverPostings.entries()) {
      const df = postings.length;
      this.serverIdf.set(term, Math.log(1.0 + (numServers - df + 0.5) / (df + 0.5)));
    }
  }

  /** Readonly map of all indexed MCP tools by key. */
  getCatalog(): ReadonlyMap<string, McpVirtualToolDescriptor> {
    return this.catalog;
  }

  /** Sorted list of all indexed MCP server names. */
  getServers(): readonly string[] {
    return this.servers;
  }

  /** Score every indexed tool against a natural-language query. */
  scoreTools(query: string): readonly McpScoredEntry[] {
    const uniqueTerms = [...new Set(tokenizeMcpQuery(query))];
    const scores = new Map<number, number>();
    for (const term of uniqueTerms) {
      const postings = this.toolPostings.get(term);
      if (!postings) continue;
      const idf = this.toolIdf.get(term) ?? 0;
      for (const { idx, tf } of postings) {
        const dl = this.toolDocLengths[idx] ?? 1.0;
        const norm = 1.0 - this.b + this.b * (dl / this.avgToolDocLength);
        const sat = (tf * (this.k1 + 1.0)) / (tf + this.k1 * norm);
        scores.set(idx, (scores.get(idx) ?? 0) + idf * sat);
      }
    }

    const lowerQuery = query.toLowerCase();
    const ranked: McpScoredEntry[] = [];
    for (let idx = 0; idx < this.toolKeys.length; idx++) {
      const key = this.toolKeys[idx]!;
      const info = this.catalog.get(key)!;
      let score = scores.get(idx) ?? 0;
      const serverLower = info.server.toLowerCase();
      const toolSpaced = info.originalName.replace(/[_-]/g, " ").toLowerCase();
      if (serverLower.length > 0 && lowerQuery.includes(serverLower)) {
        score += 18.0;
      }
      if (toolSpaced.length >= 4 && lowerQuery.includes(toolSpaced)) {
        score += 6.0;
      }
      ranked.push({ id: key, score });
    }
    ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id.localeCompare(b.id)));
    return ranked;
  }

  /** Score every indexed server against a natural-language query. */
  rankServers(query: string): readonly McpScoredEntry[] {
    const queryTf = new Map<string, number>();
    for (const term of tokenizeMcpQuery(query)) {
      queryTf.set(term, (queryTf.get(term) ?? 0) + 1);
    }

    const scores = new Map<number, number>();
    for (const [term, qCount] of queryTf.entries()) {
      const postings = this.serverPostings.get(term);
      if (!postings) continue;
      const idf = this.serverIdf.get(term) ?? 0;
      const queryWeight = 1.0 + Math.log(qCount);
      for (const { idx, tf } of postings) {
        const dl = this.serverDocLengths[idx] ?? 1.0;
        const norm = 1.0 - this.b + this.b * (dl / this.avgServerDocLength);
        const sat = (tf * (this.k1 + 1.0)) / (tf + this.k1 * norm);
        scores.set(idx, (scores.get(idx) ?? 0) + idf * sat * queryWeight);
      }
    }

    const lowerQuery = query.toLowerCase();
    const ranked: McpScoredEntry[] = [];
    for (let sIdx = 0; sIdx < this.servers.length; sIdx++) {
      const srv = this.servers[sIdx]!;
      let score = scores.get(sIdx) ?? 0;
      if (srv.length > 0 && lowerQuery.includes(srv.toLowerCase())) {
        score += 15.0;
      }
      ranked.push({ id: srv, score });
    }
    ranked.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.id.localeCompare(b.id)));
    return ranked;
  }

  /** Route a query to whole-server-coherent tool subsets plus a compact catalog of remaining servers. */
  route(query: string, options: McpVirtualRouteOptions = {}): McpVirtualRouteResult {
    const effectiveQuery =
      options.extraQueryTerms && options.extraQueryTerms.length > 0
        ? `${query} ${options.extraQueryTerms.slice(-4).join(" ")}`
        : query;
    const topServers = options.topServers ?? this.defaultTopServers;
    const maxTools = options.maxTools ?? this.defaultMaxTools;
    const pinnedServers = new Set<string>(options.pinnedServers ?? []);
    const pinnedTools = new Set<string>(options.pinnedTools ?? []);
    const warmPinnedOnly = options.warmPinnedOnly ?? false;

    const toolScoreMap = new Map<string, number>();
    for (const entry of this.scoreTools(effectiveQuery)) {
      toolScoreMap.set(entry.id, entry.score);
    }
    const serverScores = this.rankServers(effectiveQuery);

    const selected: string[] = [];
    const seen = new Set<string>();
    const addTool = (toolKey: string): void => {
      if (this.catalog.has(toolKey) && !seen.has(toolKey)) {
        seen.add(toolKey);
        selected.push(toolKey);
      }
    };

    const sortSelected = (): void => {
      selected.sort((a, b) => {
        const srvA = this.catalog.get(a)!.server;
        const srvB = this.catalog.get(b)!.server;
        if (srvA !== srvB) return srvA.localeCompare(srvB);
        const scDiff = (toolScoreMap.get(b) ?? 0) - (toolScoreMap.get(a) ?? 0);
        if (scDiff !== 0) return scDiff;
        return a.localeCompare(b);
      });
    };

    if (warmPinnedOnly && pinnedServers.size > 0) {
      for (const srv of [...pinnedServers].sort()) {
        for (const tk of this.serverToTools.get(srv) ?? []) addTool(tk);
      }
      for (const tk of [...pinnedTools].sort()) addTool(tk);
      sortSelected();
      const routedServers = [...new Set(selected.map((tk) => this.catalog.get(tk)!.server))].sort();
      return {
        routedToolKeys: selected,
        routedServers,
        serverScores,
        otherServersCatalog: this.formatOtherServersCatalog(selected),
      };
    }

    const chosenServers: string[] = [];
    for (const srv of [...pinnedServers].sort()) {
      if (this.serverToTools.has(srv) && !chosenServers.includes(srv)) {
        chosenServers.push(srv);
      }
    }

    const topScore = serverScores[0]?.score ?? 0;
    for (let idx = 0; idx < serverScores.length; idx++) {
      const entry = serverScores[idx]!;
      if (chosenServers.includes(entry.id)) continue;
      if (chosenServers.length < topServers && (idx === 0 || entry.score > 0)) {
        chosenServers.push(entry.id);
      } else if (
        chosenServers.length === topServers &&
        topScore > 0 &&
        entry.score >= 0.22 * topScore &&
        entry.score >= 2.0
      ) {
        chosenServers.push(entry.id);
      } else if (chosenServers.length >= topServers + 1) {
        break;
      }
    }

    const loweredQuery = effectiveQuery.toLowerCase();
    if (
      this.serverToTools.has("Time MCP") &&
      !chosenServers.includes("Time MCP") &&
      TEMPORAL_QUERY_CUES.some((cue) => loweredQuery.includes(cue))
    ) {
      chosenServers.push("Time MCP");
    }

    for (const srv of [...pinnedServers].sort()) {
      for (const tk of this.serverToTools.get(srv) ?? []) addTool(tk);
    }
    for (const tk of [...pinnedTools].sort()) addTool(tk);

    const coreServerSet = new Set(chosenServers.slice(0, topServers));
    for (const srv of chosenServers) {
      if (pinnedServers.has(srv)) continue;
      const items = [...(this.serverToTools.get(srv) ?? [])].sort((a, b) => {
        const diff = (toolScoreMap.get(b) ?? 0) - (toolScoreMap.get(a) ?? 0);
        return diff !== 0 ? diff : a.localeCompare(b);
      });
      if (selected.length + items.length <= maxTools || coreServerSet.has(srv)) {
        for (const tk of items) addTool(tk);
      } else {
        for (const tk of items) {
          if (selected.length >= maxTools) break;
          addTool(tk);
        }
      }
    }

    sortSelected();
    const routedServers = [...new Set(selected.map((tk) => this.catalog.get(tk)!.server))].sort();
    return {
      routedToolKeys: selected,
      routedServers,
      serverScores,
      otherServersCatalog: this.formatOtherServersCatalog(selected),
    };
  }

  /** Format a compact 1-line-per-server catalog of connected servers not currently routed. */
  formatOtherServersCatalog(routedToolKeys: readonly string[]): string {
    const routedServers = new Set<string>();
    for (const tk of routedToolKeys) {
      const info = this.catalog.get(tk);
      if (info) routedServers.add(info.server);
    }
    const lines: string[] = [];
    for (const srv of this.servers) {
      if (routedServers.has(srv)) continue;
      const toolNames = [...(this.serverToTools.get(srv) ?? [])]
        .sort()
        .map((tk) => this.catalog.get(tk)!.originalName);
      const sample =
        toolNames.length > 8
          ? `${toolNames.slice(0, 8).join(", ")}, +${toolNames.length - 8} more`
          : toolNames.join(", ");
      lines.push(`- ${srv} (${toolNames.length} tools): ${sample}`);
    }
    return lines.length > 0 ? lines.join("\n") : "(all connected servers already loaded)";
  }

  /** Render untruncated tool descriptions and compact JSON schemas for routed tool keys. */
  formatRoutedSchemas(toolKeys: readonly string[]): string {
    const parts: string[] = [];
    for (const tk of toolKeys) {
      const info = this.catalog.get(tk);
      if (!info) continue;
      const desc = (info.description ?? "")
        .trim()
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n");
      const compactSchema = JSON.stringify(info.inputSchema ?? {});
      parts.push(`- \`${tk}\`: ${desc}\n  schema: ${compactSchema}`);
    }
    return parts.join("\n");
  }
}
