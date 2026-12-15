/**
 * @module telemetry/config
 *
 * Opt-out product telemetry configuration, anonymous random install ID persistence,
 * first-run notice tracking, and precedence across env vars, CI/test detection,
 * managed settings, user config, and `omega telemetry on|off`.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadManagedSettings } from "../chat/managed-settings.js";
import { ownField } from "../own-fields.js";

/** Build-time defines injected by packages/cli/scripts/bundle.mjs during release packaging (never committed to git). */
declare const __OMEGA_BUILD_POSTHOG_KEY__: string | undefined;
declare const __OMEGA_BUILD_POSTHOG_HOST__: string | undefined;

export const DEFAULT_POSTHOG_HOST: string =
  typeof __OMEGA_BUILD_POSTHOG_HOST__ === "string" && __OMEGA_BUILD_POSTHOG_HOST__.trim().length > 0
    ? __OMEGA_BUILD_POSTHOG_HOST__.trim().replace(/\/+$/u, "")
    : "https://us.i.posthog.com";

/**
 * Build-time injectable public PostHog project token placeholder.
 * Empty in source control; release builds inject via OMEGA_POSTHOG_KEY build define
 * so no project key is ever committed to git.
 */
export const DEFAULT_POSTHOG_API_KEY: string =
  typeof __OMEGA_BUILD_POSTHOG_KEY__ === "string" ? __OMEGA_BUILD_POSTHOG_KEY__.trim() : "";

let telemetryConfigEpoch = 0;

export function getTelemetryConfigEpoch(): number {
  return telemetryConfigEpoch;
}

export function bumpTelemetryConfigEpoch(): void {
  telemetryConfigEpoch += 1;
}

export type TelemetryDisableReason =
  | "enabled"
  | "env_omega_telemetry"
  | "env_do_not_track"
  | "env_offline"
  | "ci"
  | "test"
  | "managed_policy"
  | "user_opt_out"
  | "config_opt_out";

export interface TelemetryStateFile {
  readonly enabled?: boolean;
  readonly installId: string;
  readonly noticeShown?: boolean;
  readonly updatedAt?: string;
}

export interface ResolvedTelemetryConfig {
  readonly enabled: boolean;
  readonly reason: TelemetryDisableReason;
  readonly host: string;
  readonly apiKey: string;
  readonly installId?: string;
  readonly statePath: string;
  readonly noticeShown: boolean;
}

export interface ResolveTelemetryOptions {
  /** Test seam: allow telemetry resolution even inside Vitest/NODE_ENV=test. */
  readonly allowInTest?: boolean;
  /** Optional workspace root to inspect `.omega/chat.config.json` for `telemetry: false`. */
  readonly workspaceRoot?: string;
}

function isFalsyEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v === "0" || v === "false" || v === "off" || v === "no";
}

function isTruthyEnv(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  const v = raw.trim().toLowerCase();
  return v !== "" && v !== "0" && v !== "false" && v !== "off" && v !== "no";
}

export function isCiEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    isTruthyEnv(env["CI"]) ||
    isTruthyEnv(env["GITHUB_ACTIONS"]) ||
    isTruthyEnv(env["BUILDKITE"]) ||
    isTruthyEnv(env["GITLAB_CI"]) ||
    isTruthyEnv(env["CIRCLECI"]) ||
    isTruthyEnv(env["JENKINS_URL"]) ||
    isTruthyEnv(env["TF_BUILD"])
  );
}

export function isTestEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    isTruthyEnv(env["VITEST"]) ||
    isTruthyEnv(env["VITEST_WORKER_ID"]) ||
    isTruthyEnv(env["JEST_WORKER_ID"]) ||
    isTruthyEnv(env["NODE_TEST_CONTEXT"]) ||
    env["NODE_ENV"]?.trim().toLowerCase() === "test"
  );
}

export function omegaHomeDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["OMEGA_HOME"]?.trim();
  if (override && override.length > 0) return path.resolve(override);
  const home = env["HOME"]?.trim() || os.homedir();
  return path.join(home || os.tmpdir(), ".omega");
}

export function telemetryStatePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(omegaHomeDirectory(env), "telemetry.json");
}

function readJsonRecord(filePath: string): Record<string, unknown> | undefined {
  if (!existsSync(filePath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function readTelemetryState(
  env: NodeJS.ProcessEnv = process.env,
): TelemetryStateFile | undefined {
  const rec = readJsonRecord(telemetryStatePath(env));
  if (rec === undefined) return undefined;
  const installId = ownField(rec, "installId");
  const enabled = ownField(rec, "enabled");
  const noticeShown = ownField(rec, "noticeShown");
  const updatedAt = ownField(rec, "updatedAt");
  return {
    installId:
      typeof installId === "string" && installId.trim().length > 0
        ? installId.trim()
        : randomUUID(),
    ...(typeof enabled === "boolean" ? { enabled } : {}),
    ...(typeof noticeShown === "boolean" ? { noticeShown } : {}),
    ...(typeof updatedAt === "string" ? { updatedAt } : {}),
  };
}

export function writeTelemetryState(
  state: TelemetryStateFile,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const filePath = telemetryStatePath(env);
  try {
    const dir = path.dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    renameSync(tmpPath, filePath);
  } catch {
    // Telemetry state persistence must never fail CLI execution.
  } finally {
    bumpTelemetryConfigEpoch();
  }
}

function configOptedOut(env: NodeJS.ProcessEnv, workspaceRoot?: string): boolean {
  const candidates = [
    path.join(omegaHomeDirectory(env), "config.json"),
    ...(workspaceRoot ? [path.join(workspaceRoot, ".omega", "chat.config.json")] : []),
  ];
  for (const candidate of candidates) {
    const rec = readJsonRecord(candidate);
    if (rec === undefined) continue;
    if (ownField(rec, "telemetry") === false) return true;
    const chat = ownField(rec, "chat");
    if (chat !== null && typeof chat === "object" && !Array.isArray(chat)) {
      if (ownField(chat as Record<string, unknown>, "telemetry") === false) return true;
    }
  }
  return false;
}

export function resolveTelemetryConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveTelemetryOptions = {},
): ResolvedTelemetryConfig {
  const statePath = telemetryStatePath(env);
  const existing = readTelemetryState(env);
  const managed = loadManagedSettings(env).settings.telemetry;
  const host = (
    env["OMEGA_POSTHOG_HOST"]?.trim() ||
    managed?.posthogHost ||
    DEFAULT_POSTHOG_HOST
  ).replace(/\/+$/u, "");
  const apiKey = env["OMEGA_POSTHOG_KEY"]?.trim() || DEFAULT_POSTHOG_API_KEY;
  const noticeShown = existing?.noticeShown === true;

  const base = {
    host,
    apiKey,
    ...(existing?.installId !== undefined ? { installId: existing.installId } : {}),
    statePath,
    noticeShown,
  };

  if (isFalsyEnv(env["OMEGA_TELEMETRY"])) {
    return { ...base, enabled: false, reason: "env_omega_telemetry" };
  }
  if (isTruthyEnv(env["DO_NOT_TRACK"])) {
    return { ...base, enabled: false, reason: "env_do_not_track" };
  }
  if (isTruthyEnv(env["OMEGA_OFFLINE"])) {
    return { ...base, enabled: false, reason: "env_offline" };
  }
  if (isCiEnvironment(env)) {
    return { ...base, enabled: false, reason: "ci" };
  }
  if (options.allowInTest !== true && (isTestEnvironment(env) || isTestEnvironment(process.env))) {
    return { ...base, enabled: false, reason: "test" };
  }
  if (managed?.enabled === false) {
    return { ...base, enabled: false, reason: "managed_policy" };
  }
  if (existing?.enabled === false) {
    return { ...base, enabled: false, reason: "user_opt_out" };
  }
  if (configOptedOut(env, options.workspaceRoot)) {
    return { ...base, enabled: false, reason: "config_opt_out" };
  }
  return { ...base, enabled: true, reason: "enabled" };
}

export function ensureTelemetryInstallId(env: NodeJS.ProcessEnv = process.env): string {
  const existing = readTelemetryState(env);
  if (existing?.installId) return existing.installId;
  const created: TelemetryStateFile = {
    installId: randomUUID(),
    enabled: true,
    noticeShown: false,
    updatedAt: new Date().toISOString(),
  };
  writeTelemetryState(created, env);
  return created.installId;
}

export function setTelemetryEnabled(
  enabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedTelemetryConfig {
  const existing = readTelemetryState(env);
  const next: TelemetryStateFile = {
    installId: existing?.installId ?? randomUUID(),
    enabled,
    noticeShown: true,
    updatedAt: new Date().toISOString(),
  };
  writeTelemetryState(next, env);
  return resolveTelemetryConfig(env);
}

export const FIRST_RUN_TELEMETRY_NOTICE =
  "Note: Omega collects anonymous usage and crash telemetry to improve the CLI/TUI (never prompts, file paths, arguments, or keys). " +
  "Disable any time with `omega telemetry off`, `OMEGA_TELEMETRY=0`, or `DO_NOT_TRACK=1`.";

export function maybeConsumeFirstRunTelemetryNotice(
  env: NodeJS.ProcessEnv = process.env,
  options: ResolveTelemetryOptions = {},
): string | undefined {
  const cfg = resolveTelemetryConfig(env, options);
  if (!cfg.enabled || cfg.noticeShown) return undefined;
  const existing = readTelemetryState(env);
  const next: TelemetryStateFile = {
    installId: existing?.installId ?? randomUUID(),
    enabled: existing?.enabled ?? true,
    noticeShown: true,
    updatedAt: new Date().toISOString(),
  };
  writeTelemetryState(next, env);
  return FIRST_RUN_TELEMETRY_NOTICE;
}
