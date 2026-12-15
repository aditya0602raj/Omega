import { ownField, regExpTest } from "../own-fields.js";
/**
 * @module telemetry/client
 *
 * Non-blocking PostHog `/batch/` client for Omega CLI/TUI product analytics
 * and scrubbed crash reporting. Guarantees zero network calls and zero disk
 * writes when telemetry is disabled, caches resolved config (avoiding per-event
 * sync disk reads), persists crash events synchronously to the capped offline
 * queue so crashes survive abrupt exit, uses unref'd timers, and enforces a
 * strict <= 500ms flush deadline at exit.
 */
import os from "node:os";
import {
  ensureTelemetryInstallId,
  getTelemetryConfigEpoch,
  isCiEnvironment,
  resolveTelemetryConfig,
  type ResolvedTelemetryConfig,
  type ResolveTelemetryOptions,
} from "./config.js";
import { buildScrubbedCrashReport, type CrashScrubOptions } from "./crash-scrub.js";
import {
  clearTelemetryQueue,
  loadTelemetryQueue,
  MAX_TELEMETRY_QUEUE_EVENTS,
  saveTelemetryQueue,
  type QueuedTelemetryEvent,
} from "./queue.js";
import { sanitizeTelemetryProperties, type TelemetryEventName } from "./schema.js";

export const DEFAULT_EXIT_FLUSH_TIMEOUT_MS = 500;
const AUTO_FLUSH_BATCH_SIZE = 20;
const AUTO_FLUSH_INTERVAL_MS = 30_000;
const MAX_BREADCRUMBS = 10;

export interface TelemetryClientOptions extends ResolveTelemetryOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly version?: string;
  readonly sessionId?: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly isTty?: boolean;
}

export interface TelemetryClient {
  readonly isEnabled: () => boolean;
  readonly getConfig: () => ResolvedTelemetryConfig;
  readonly capture: (
    event: TelemetryEventName,
    properties?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly captureCrash: (
    event: "tui_crash" | "cli_crash",
    error: unknown,
    extra?: Readonly<Record<string, unknown>>,
    scrubOptions?: CrashScrubOptions,
  ) => void;
  readonly flush: (options?: { readonly timeoutMs?: number }) => Promise<boolean>;
  readonly dispose: () => void;
  readonly getPendingCount: () => number;
}

function detectInstallMethod(env: NodeJS.ProcessEnv): string {
  if (
    env["HOMEBREW_PREFIX"] ||
    process.argv[1]?.includes("/homebrew/") ||
    process.argv[1]?.includes("/Cellar/")
  ) {
    return "homebrew";
  }
  if (env["npm_execpath"]?.includes("npx") || env["npm_lifecycle_event"]) {
    return "npm";
  }
  if (process.argv[1]?.includes("node_modules")) {
    return "npm";
  }
  return "source";
}

function detectTerminalKind(env: NodeJS.ProcessEnv): string {
  const termProgram = env["TERM_PROGRAM"]?.trim();
  if (termProgram) return termProgram.slice(0, 48);
  const term = env["TERM"]?.trim();
  if (term) return term.slice(0, 48);
  return "unknown";
}

function detectTerminalSizeBucket(): string {
  const cols = typeof process.stdout.columns === "number" ? process.stdout.columns : undefined;
  const rows = typeof process.stdout.rows === "number" ? process.stdout.rows : undefined;
  if (cols === undefined || rows === undefined) return "unknown";
  if (cols < 90 || rows < 28) return "small";
  if (cols < 140) return "medium";
  return "large";
}

function detectSafeLocale(env: NodeJS.ProcessEnv): string {
  const raw = (env["LC_ALL"] || env["LC_MESSAGES"] || env["LANG"] || "").trim();
  const base = raw.split(".")[0]?.replace(/_/gu, "-") ?? "";
  return regExpTest(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u, base) ? base : "unknown";
}

export function createTelemetryClient(options: TelemetryClientOptions = {}): TelemetryClient {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const resolveOpts: ResolveTelemetryOptions = {
    ...(options.allowInTest !== undefined ? { allowInTest: options.allowInTest } : {}),
    ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}),
  };

  let buffer: QueuedTelemetryEvent[] = [];
  const breadcrumbs: string[] = [];
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let flushing = false;
  let queueHydrated = false;
  let cachedConfig: ResolvedTelemetryConfig | undefined;
  let cachedEpoch = -1;
  let cachedInstallId: string | undefined;

  const currentConfig = (): ResolvedTelemetryConfig => {
    const epoch = getTelemetryConfigEpoch();
    if (cachedConfig !== undefined && cachedEpoch === epoch) {
      return cachedConfig;
    }
    cachedConfig = resolveTelemetryConfig(env, resolveOpts);
    cachedEpoch = epoch;
    if (cachedConfig.installId !== undefined) {
      cachedInstallId = cachedConfig.installId;
    }
    return cachedConfig;
  };

  const commonEnvelope = (): Record<string, unknown> => ({
    ...(options.version !== undefined ? { omega_version: options.version } : {}),
    os: process.platform,
    arch: os.arch(),
    node_version: process.version,
    install_method: detectInstallMethod(env),
    terminal_kind: detectTerminalKind(env),
    terminal_size_bucket: detectTerminalSizeBucket(),
    is_tty: options.isTty ?? process.stdout.isTTY === true,
    is_ci: isCiEnvironment(env),
    locale: detectSafeLocale(env),
    ...(() => {
      const sid = ownField(options, "sessionId");
      return sid !== undefined ? { session_id: sid } : {};
    })(),
  });

  const recordBreadcrumb = (name: string): void => {
    breadcrumbs.push(name);
    if (breadcrumbs.length > MAX_BREADCRUMBS) {
      breadcrumbs.splice(0, breadcrumbs.length - MAX_BREADCRUMBS);
    }
  };

  const ensureTimer = (): void => {
    if (flushTimer !== undefined) return;
    flushTimer = setInterval(() => {
      void flush({ timeoutMs: DEFAULT_EXIT_FLUSH_TIMEOUT_MS });
    }, AUTO_FLUSH_INTERVAL_MS);
    if (typeof flushTimer.unref === "function") {
      flushTimer.unref();
    }
  };

  const enqueueItem = (
    event: TelemetryEventName,
    properties?: Readonly<Record<string, unknown>>,
  ): QueuedTelemetryEvent | undefined => {
    const cfg = currentConfig();
    // With no ingest key (a source build without OMEGA_POSTHOG_KEY) nothing could ever be sent, so
    // nothing is recorded either: no install id, no queue file.
    if (!cfg.enabled || !cfg.apiKey) return undefined;
    recordBreadcrumb(event);
    const installId = cachedInstallId ?? cfg.installId ?? ensureTelemetryInstallId(env);
    cachedInstallId = installId;
    const cleanProps = sanitizeTelemetryProperties(event, properties, commonEnvelope());
    const item: QueuedTelemetryEvent = {
      event,
      distinct_id: installId,
      timestamp: new Date(now()).toISOString(),
      properties: {
        ...cleanProps,
        $process_person_profile: false,
      },
    };
    buffer.push(item);
    if (buffer.length > MAX_TELEMETRY_QUEUE_EVENTS) {
      buffer = buffer.slice(buffer.length - MAX_TELEMETRY_QUEUE_EVENTS);
    }
    return item;
  };

  const capture = (
    event: TelemetryEventName,
    properties?: Readonly<Record<string, unknown>>,
  ): void => {
    const item = enqueueItem(event, properties);
    if (item === undefined) return;
    ensureTimer();
    if (buffer.length >= AUTO_FLUSH_BATCH_SIZE) {
      void flush({ timeoutMs: DEFAULT_EXIT_FLUSH_TIMEOUT_MS });
    }
  };

  const captureCrash = (
    event: "tui_crash" | "cli_crash",
    error: unknown,
    extra?: Readonly<Record<string, unknown>>,
    scrubOptions?: CrashScrubOptions,
  ): void => {
    const cfg = currentConfig();
    if (!cfg.enabled) return;
    const report = buildScrubbedCrashReport(error, {
      ...(options.workspaceRoot !== undefined ? { workspaceRoot: options.workspaceRoot } : {}),
      ...(scrubOptions ?? {}),
    });
    const item = enqueueItem(event, {
      ...(extra ?? {}),
      error_name: report.errorName,
      error_message: report.errorMessage,
      stack_trace: report.stackTrace,
      crash_fingerprint: report.crashFingerprint,
      breadcrumbs: [...breadcrumbs],
    });
    if (item === undefined) return;
    // Persist crashes synchronously to the bounded disk queue so abrupt process exit
    // (e.g. after uncaughtExceptionMonitor) never drops the scrubbed crash report.
    const existing = loadTelemetryQueue(env, now());
    saveTelemetryQueue([...existing, item], env, now());
    ensureTimer();
  };

  const flush = async (flushOpts?: { readonly timeoutMs?: number }): Promise<boolean> => {
    const cfg = currentConfig();
    if (!cfg.enabled) {
      buffer = [];
      return false;
    }
    if (!queueHydrated) {
      queueHydrated = true;
      const persisted = loadTelemetryQueue(env, now());
      if (persisted.length > 0) {
        // Deduplicate crash items already persisted synchronously in this process.
        const seen = new Set(buffer.map((e) => `${e.event}:${e.timestamp}:${e.distinct_id}`));
        const uniquePersisted = persisted.filter(
          (e) => !seen.has(`${e.event}:${e.timestamp}:${e.distinct_id}`),
        );
        buffer = [...uniquePersisted, ...buffer].slice(-MAX_TELEMETRY_QUEUE_EVENTS);
      }
    }
    if (buffer.length === 0) return true;
    // If no API key is configured (e.g. local dev checkout without build-injected key), do not make network requests.
    if (!cfg.apiKey || typeof fetchImpl !== "function") {
      buffer = [];
      return false;
    }
    if (flushing) return false;
    flushing = true;
    const toSend = buffer;
    buffer = [];
    const timeoutMs = Math.min(
      Math.max(10, flushOpts?.timeoutMs ?? DEFAULT_EXIT_FLUSH_TIMEOUT_MS),
      5_000,
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    try {
      const response = await fetchImpl(`${cfg.host}/batch/`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: cfg.apiKey,
          batch: toSend,
        }),
        signal: controller.signal,
      });
      if (response.ok) {
        clearTelemetryQueue(env);
        return true;
      }
      // Persist failed batch to bounded offline disk queue for next run.
      saveTelemetryQueue([...toSend, ...buffer], env, now());
      return false;
    } catch {
      saveTelemetryQueue([...toSend, ...buffer], env, now());
      return false;
    } finally {
      clearTimeout(timer);
      flushing = false;
    }
  };

  const dispose = (): void => {
    if (flushTimer !== undefined) {
      clearInterval(flushTimer);
      flushTimer = undefined;
    }
  };

  return {
    isEnabled: () => currentConfig().enabled,
    getConfig: currentConfig,
    capture,
    captureCrash,
    flush,
    dispose,
    getPendingCount: () => buffer.length,
  };
}

let singletonClient: TelemetryClient | undefined;

export function getTelemetryClient(options?: TelemetryClientOptions): TelemetryClient {
  if (singletonClient === undefined) {
    singletonClient = createTelemetryClient(options);
  }
  return singletonClient;
}

export function resetTelemetryClientForTests(): void {
  singletonClient?.dispose();
  singletonClient = undefined;
}
