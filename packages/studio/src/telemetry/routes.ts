import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createOssTelemetryClient,
  type OssTelemetryClient,
  type OssTelemetryConfigOptions,
  type OssTelemetryFetch,
  type OssTelemetryStatus
} from "@omega/core/oss-telemetry";
import { StudioProtocolError } from "@omega/studio-protocol";
import { drainRequest } from "../http/body.js";
import type { StudioReply } from "../http/reply.js";
import { STUDIO_SERVER_VERSION } from "../routes/info.js";

export const STUDIO_TELEMETRY_STATUS_PATH = "/api/telemetry/status";
export const STUDIO_TELEMETRY_TOGGLE_PATH = "/api/telemetry/toggle";
export const STUDIO_TELEMETRY_EVENTS_PATH = "/api/telemetry/events";

const TELEMETRY_PATHS: ReadonlySet<string> = new Set([
  STUDIO_TELEMETRY_STATUS_PATH,
  STUDIO_TELEMETRY_TOGGLE_PATH,
  STUDIO_TELEMETRY_EVENTS_PATH
]);

const ALLOWED_UI_EVENTS: ReadonlySet<string> = new Set([
  "studio_opened",
  "studio_view_changed",
  "studio_run_inspected",
  "studio_trace_forked",
  "studio_feature_used",
  "$exception"
]);

const MAX_TOGGLE_BODY_BYTES = 4 * 1024;
const MAX_EVENTS_BODY_BYTES = 32 * 1024;
const MAX_EVENTS_PER_REQUEST = 25;

export interface StudioTelemetryOptions extends OssTelemetryConfigOptions {
  readonly fetch?: OssTelemetryFetch;
  readonly flushIntervalMs?: number;
  readonly skipLifecycle?: boolean;
  readonly serverMode?: "dev" | "serve";
}

export interface StudioTelemetryStatusResponse {
  readonly enabled: boolean;
  readonly userEnabled: boolean;
  readonly configured: boolean;
  readonly source: OssTelemetryStatus["source"];
}

export interface StudioTelemetryController {
  readonly serverClient: OssTelemetryClient;
  readonly uiForwarder: OssTelemetryClient;
  readonly skipLifecycle: boolean;
  readonly serverMode: "dev" | "serve";
  handleRequest(req: IncomingMessage, res: ServerResponse, pathname: string, reply: StudioReply): Promise<boolean>;
  shutdown(): Promise<void>;
}

function publicStatus(status: OssTelemetryStatus): StudioTelemetryStatusResponse {
  return {
    enabled: status.enabled,
    userEnabled: status.userEnabled,
    configured: status.configured,
    source: status.source
  };
}

async function readBoundedJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) {
      throw new StudioProtocolError("body_too_large", "Telemetry request body is too large.", 413);
    }
    chunks.push(bytes);
  }
  const text = Buffer.concat(chunks, size).toString("utf8").trim();
  if (text.length === 0) {
    throw new StudioProtocolError("invalid_request", "Telemetry request body must be JSON.", 400);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new StudioProtocolError("invalid_request", "Telemetry request body is not valid JSON.", 400);
  }
}

function ownField(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || typeof obj !== "object") return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

export function createStudioTelemetry(options: StudioTelemetryOptions = {}): StudioTelemetryController {
  const optEnv = ownField(options, "env") as OssTelemetryConfigOptions["env"];
  const optConfigDir = ownField(options, "configDir") as string | undefined;
  const optApiKey = ownField(options, "apiKey") as string | undefined;
  const optHost = ownField(options, "host") as string | undefined;
  const optAllowInTest = ownField(options, "allowInTest") as boolean | undefined;
  const sharedConfig: OssTelemetryConfigOptions = {
    ...(optEnv === undefined ? {} : { env: optEnv }),
    ...(optConfigDir === undefined ? {} : { configDir: optConfigDir }),
    ...(optApiKey === undefined ? {} : { apiKey: optApiKey }),
    ...(optHost === undefined ? {} : { host: optHost }),
    ...(optAllowInTest === undefined ? {} : { allowInTest: optAllowInTest })
  };
  const customFetch = ownField(options, "fetch") as OssTelemetryFetch | undefined;
  const flushIntervalMs = ownField(options, "flushIntervalMs") as number | undefined;
  const skipLifecycle = ownField(options, "skipLifecycle") === true;
  const serverMode = ownField(options, "serverMode") === "serve" ? "serve" : "dev";

  const serverClient = createOssTelemetryClient({
    ...sharedConfig,
    surface: "studio",
    version: STUDIO_SERVER_VERSION,
    ...(customFetch === undefined ? {} : { fetch: customFetch }),
    ...(flushIntervalMs === undefined ? {} : { flushIntervalMs })
  });

  const uiForwarder = createOssTelemetryClient({
    ...sharedConfig,
    surface: "studio-ui",
    version: STUDIO_SERVER_VERSION,
    ...(customFetch === undefined ? {} : { fetch: customFetch }),
    ...(flushIntervalMs === undefined ? {} : { flushIntervalMs })
  });

  const handleRequest = async (
    req: IncomingMessage,
    _res: ServerResponse,
    pathname: string,
    reply: StudioReply
  ): Promise<boolean> => {
    if (!TELEMETRY_PATHS.has(pathname)) return false;

    const method = req.method ?? "GET";
    if (pathname === STUDIO_TELEMETRY_STATUS_PATH) {
      await drainRequest(req);
      if (method !== "GET" && method !== "HEAD") {
        throw new StudioProtocolError("method_not_allowed", "Telemetry status supports GET only.", 405);
      }
      reply.json(200, publicStatus(serverClient.getStatus()), { "cache-control": "no-store" });
      return true;
    }

    if (pathname === STUDIO_TELEMETRY_TOGGLE_PATH) {
      if (method !== "POST") {
        await drainRequest(req);
        throw new StudioProtocolError("method_not_allowed", "Telemetry toggle supports POST only.", 405);
      }
      const body = await readBoundedJson(req, MAX_TOGGLE_BODY_BYTES);
      const enabled = ownField(body, "enabled");
      if (typeof enabled !== "boolean") {
        throw new StudioProtocolError("invalid_request", "Body must be a JSON object with a boolean enabled field.", 400);
      }
      const next = serverClient.setEnabled(enabled);
      if (!next.enabled) {
        void uiForwarder.flush(50);
      }
      reply.json(200, publicStatus(next), { "cache-control": "no-store" });
      return true;
    }

    // POST /api/telemetry/events
    if (method !== "POST") {
      await drainRequest(req);
      throw new StudioProtocolError("method_not_allowed", "Telemetry events endpoint supports POST only.", 405);
    }
    const body = await readBoundedJson(req, MAX_EVENTS_BODY_BYTES);
    const items: unknown[] = [];
    const batch = ownField(body, "events");
    if (Array.isArray(batch)) {
      items.push(...batch.slice(0, MAX_EVENTS_PER_REQUEST));
    } else if (typeof ownField(body, "event") === "string") {
      items.push(body);
    } else {
      throw new StudioProtocolError("invalid_request", "Body must include event or events array.", 400);
    }

    const status = uiForwarder.getStatus();
    let accepted = 0;
    let dropped = 0;
    for (const entry of items) {
      const name = ownField(entry, "event");
      if (typeof name !== "string" || !ALLOWED_UI_EVENTS.has(name)) {
        dropped += 1;
        continue;
      }
      const rawProps = ownField(entry, "properties");
      const props = rawProps !== null && rawProps !== undefined && typeof rawProps === "object" && !Array.isArray(rawProps)
        ? (rawProps as Record<string, unknown>)
        : undefined;
      if (uiForwarder.capture(name, props)) accepted += 1;
      else dropped += 1;
    }
    reply.json(202, { accepted, dropped, enabled: status.enabled }, { "cache-control": "no-store" });
    return true;
  };

  const shutdown = async (): Promise<void> => {
    await Promise.all([
      serverClient.shutdown(500),
      uiForwarder.shutdown(500)
    ]);
  };

  return {
    serverClient,
    uiForwarder,
    skipLifecycle,
    serverMode,
    handleRequest,
    shutdown
  };
}

/** Record Studio server started/stopped lifecycle events cleanly without shifting lines in http/server.ts. */
export function recordStudioServerStarted(
  telemetry: StudioTelemetryController,
  params: { readonly storeExternal: boolean; readonly storeLocation: string; readonly entryCount: number; readonly hasWorker: boolean; readonly hasEmbedders: boolean }
): number {
  const startedAtMs = Date.now();
  if (!telemetry.skipLifecycle) {
    telemetry.serverClient.capture("studio_server_started", {
      server_mode: telemetry.serverMode,
      store_kind: params.storeExternal ? "postgres" : params.storeLocation === ":memory:" ? "memory" : "sqlite",
      entry_count: params.entryCount,
      has_worker: params.hasWorker,
      has_embedders: params.hasEmbedders
    });
  }
  return startedAtMs;
}

export async function recordStudioServerStopped(
  telemetry: StudioTelemetryController,
  startedAtMs: number | undefined
): Promise<void> {
  if (!telemetry.skipLifecycle && startedAtMs !== undefined) {
    telemetry.serverClient.capture("studio_server_stopped", {
      server_mode: telemetry.serverMode,
      uptime_ms: Math.max(0, Date.now() - startedAtMs)
    });
  }
  await telemetry.shutdown().catch(() => undefined);
}
