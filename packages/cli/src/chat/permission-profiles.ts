import { randomUUID } from "node:crypto";
/**
 * Reusable named permission profiles for Omega CLI & TUI.
 *
 * Precedence: Managed profiles > Project profiles (trusted workspace only) > User profiles > Built-in profiles.
 * Managed policy mode locks and managed tool/sandbox restrictions ALWAYS remain enforced on top of any profile.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SandboxNetworkPolicy } from "@omega/core";
import { ownField } from "../own-fields.js";
import { directoryTrustAllowsRelaxations } from "./directory-trust.js";
import {
  checkManagedModePolicy,
  loadManagedSettings,
  normalizeSandboxNetworkPolicy,
  type ManagedSettings,
  type ManagedToolPolicy,
} from "./managed-settings.js";
import type { ChatPermissionMode } from "./operator-state.js";
import type { SandboxShellConfinementMode } from "@omega/core";

export interface PermissionProfile {
  readonly name: string;
  readonly description: string;
  readonly source: "builtin" | "user" | "project" | "managed";
  readonly mode: ChatPermissionMode;
  readonly sandboxNetwork?: SandboxNetworkPolicy;
  readonly egressAllowlist?: readonly string[];
  readonly confineShell?: SandboxShellConfinementMode;
  readonly tools?: ManagedToolPolicy;
}

const BUILTIN_PROFILES: readonly PermissionProfile[] = Object.freeze([
  {
    name: "readonly",
    description: "Plan-only read inspection with network off; blocks writes and shell mutations.",
    source: "builtin",
    mode: "plan",
    sandboxNetwork: "none",
  },
  {
    name: "safe-dev",
    description:
      "Interactive approval for edits and commands with workspace-confined shell writes.",
    source: "builtin",
    mode: "default",
  },
  {
    name: "auto-edit",
    description:
      "Auto-approve in-workspace file edits while prompting for shell commands and destructive actions.",
    source: "builtin",
    mode: "auto-edit",
  },
  {
    name: "full-access",
    description:
      "Auto-approve tool calls except interactive rm deletes (blocked if managed bypass lock is active).",
    source: "builtin",
    mode: "full-access",
  },
  {
    name: "ci-strict",
    description: "Offline network-none posture with explicit approval for every mutating tool.",
    source: "builtin",
    mode: "default",
    sandboxNetwork: "none",
  },
]);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function omegaHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = ownField(env, "OMEGA_HOME")?.trim();
  if (override !== undefined && override.length > 0) return path.resolve(override);
  const home = ownField(env, "HOME")?.trim() || os.homedir();
  return path.join(home, ".omega");
}

export function userPermissionProfilesPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(omegaHomeDir(env), "permission-profiles.json");
}

export function projectPermissionProfilesPath(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), ".omega", "permission-profiles.json");
}

/** The keys a profile in a profiles file may hold. `name` and `source` are what the profile list shows and are not read. */
const PROFILE_KEYS: readonly string[] = ["mode", "description", "sandboxNetwork", "egressAllowlist", "tools"];
const PROFILE_KEYS_NOT_READ: readonly string[] = ["name", "source"];
const PROFILE_TOOL_KEYS: readonly string[] = ["allow", "deny", "ask"];

interface ProfilesFile {
  readonly profiles: readonly PermissionProfile[];
  /** What is wrong with each profile that cannot be used, by name. A typo here would drop a protection. */
  readonly problems: ReadonlyMap<string, readonly string[]>;
  /** Why the whole file cannot be used. A missing file has no error and no profiles. */
  readonly error?: string;
}

/** The profiles as the file holds them, by name. Throws when the file is missing, unreadable or not a JSON object. */
function rawProfiles(filePath: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"), (key, value: unknown) =>
    FORBIDDEN_KEYS.has(key) ? undefined : value,
  );
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
  const container = ownField(parsed as Record<string, unknown>, "profiles");
  if (container === undefined) return parsed as Record<string, unknown>;
  if (container === null || typeof container !== "object" || Array.isArray(container)) throw new Error('"profiles" is not an object');
  return container as Record<string, unknown>;
}

function unknownKeys(value: Record<string, unknown>, known: readonly string[], where: string): string[] {
  return Object.keys(value)
    .filter((key) => !known.includes(key) && !PROFILE_KEYS_NOT_READ.includes(key))
    .map((key) => `${where}${JSON.stringify(key)} is not a setting (known: ${known.join(", ")})`);
}

function readProfileEntry(name: string, entry: unknown, source: "user" | "project"): { profile: PermissionProfile } | { problems: string[] } {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return { problems: ["it is not an object"] };
  const obj = entry as Record<string, unknown>;
  const problems = unknownKeys(obj, PROFILE_KEYS, "");
  const list = (holder: Record<string, unknown>, key: string, where: string): string[] | undefined => {
    const value = ownField(holder, key);
    if (value === undefined) return undefined;
    if (Array.isArray(value) && value.every((item) => typeof item === "string" && item.trim().length > 0)) return value as string[];
    problems.push(`${where}${key} must be a list of names`);
    return undefined;
  };
  const mode = ownField(obj, "mode");
  if (mode !== "default" && mode !== "auto-edit" && mode !== "plan" && mode !== "full-access") {
    problems.push("mode must be default, auto-edit, plan or full-access");
  }
  const rawNetwork = ownField(obj, "sandboxNetwork");
  const sandboxNetwork = typeof rawNetwork === "string" ? normalizeSandboxNetworkPolicy(rawNetwork) : undefined;
  if (rawNetwork !== undefined && sandboxNetwork === undefined) {
    problems.push("sandboxNetwork must be full, allowlist (or egress), or off (or none)");
  }
  const egressAllowlist = list(obj, "egressAllowlist", "");
  const rawTools = ownField(obj, "tools");
  let tools: ManagedToolPolicy | undefined;
  if (rawTools !== undefined && (rawTools === null || typeof rawTools !== "object" || Array.isArray(rawTools))) {
    problems.push("tools must be an object");
  } else if (rawTools !== undefined) {
    const holder = rawTools as Record<string, unknown>;
    problems.push(...unknownKeys(holder, PROFILE_TOOL_KEYS, "tools: "));
    const [allow, deny, ask] = PROFILE_TOOL_KEYS.map((key) => list(holder, key, "tools."));
    tools = {
      ...(allow !== undefined ? { allow } : {}),
      ...(deny !== undefined ? { deny } : {}),
      ...(ask !== undefined ? { ask } : {}),
    };
  }
  if (problems.length > 0) return { problems };
  const rawDesc = ownField(obj, "description");
  return {
    profile: {
      name,
      description: typeof rawDesc === "string" && rawDesc.trim().length > 0 ? rawDesc.trim() : `${source} permission profile`,
      source,
      mode: mode as ChatPermissionMode,
      ...(sandboxNetwork !== undefined ? { sandboxNetwork } : {}),
      ...(egressAllowlist !== undefined ? { egressAllowlist } : {}),
      ...(tools !== undefined ? { tools } : {}),
    },
  };
}

function readProfilesFile(filePath: string, source: "user" | "project"): ProfilesFile {
  const profiles: PermissionProfile[] = [];
  const problems = new Map<string, readonly string[]>();
  let raw: Record<string, unknown>;
  try {
    raw = rawProfiles(filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { profiles, problems };
    // The parser's own message quotes the file's text, so it is not repeated.
    return { profiles, problems, error: error instanceof SyntaxError ? "it is not valid JSON" : code !== undefined ? `it could not be read (${code})` : (error as Error).message };
  }
  for (const name of Object.keys(raw)) {
    const read = readProfileEntry(name, ownField(raw, name), source);
    if ("profile" in read) profiles.push(read.profile);
    else problems.set(name, read.problems);
  }
  return { profiles, problems };
}

/** The profiles files this workspace reads, highest precedence first. */
function profilesFiles(workspaceRoot: string, env: NodeJS.ProcessEnv): readonly { path: string; source: "user" | "project" }[] {
  const user = { path: userPermissionProfilesPath(env), source: "user" as const };
  return directoryTrustAllowsRelaxations({ workspaceRoot, env })
    ? [{ path: projectPermissionProfilesPath(workspaceRoot), source: "project" as const }, user]
    : [user];
}

/**
 * Why the profile `name` cannot be used, when the first file that decides it is broken or holds a broken entry for it, or
 * `undefined`. A profile of the same name lower down is never used in its place: it may be less strict.
 */
function brokenProfileReason(name: string, workspaceRoot: string, env: NodeJS.ProcessEnv): string | undefined {
  for (const { path: filePath, source } of profilesFiles(workspaceRoot, env)) {
    const file = readProfilesFile(filePath, source);
    const problems = file.error !== undefined ? [file.error] : file.problems.get(name);
    if (problems !== undefined) {
      return `Permission profile "${name}" was not applied: ${filePath} has a mistake${file.error === undefined ? ` in "${name}"` : ""}: ${problems.join("; ")}. Fix the file and try again.`;
    }
    if (file.profiles.some((profile) => profile.name === name)) return undefined;
  }
  return undefined;
}

/** List all available permission profiles merged in precedence order (managed > project > user > builtin). */
export function listPermissionProfiles(
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  managedOverride?: ManagedSettings,
): readonly PermissionProfile[] {
  const byName = new Map<string, PermissionProfile>();
  for (const p of BUILTIN_PROFILES) byName.set(p.name, p);
  for (const { path: filePath, source } of [...profilesFiles(workspaceRoot, env)].reverse()) {
    const file = readProfilesFile(filePath, source);
    for (const name of file.problems.keys()) byName.delete(name);
    for (const p of file.profiles) byName.set(p.name, p);
  }
  const managed = managedOverride ?? loadManagedSettings(env).settings;
  if (managed.permissionProfiles !== undefined) {
    for (const name of Object.keys(managed.permissionProfiles)) {
      const spec = ownField(managed.permissionProfiles, name);
      if (spec === undefined) continue;
      byName.set(name, {
        name,
        description: spec.description ?? "Managed enterprise permission profile",
        source: "managed",
        mode: spec.mode,
        ...(spec.sandboxNetwork !== undefined ? { sandboxNetwork: spec.sandboxNetwork } : {}),
        ...(spec.egressAllowlist !== undefined ? { egressAllowlist: spec.egressAllowlist } : {}),
        ...(spec.tools !== undefined ? { tools: spec.tools } : {}),
      });
    }
  }
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

export type ResolvePermissionProfileResult =
  | { readonly ok: true; readonly profile: PermissionProfile }
  /** `broken`: the user's or project's own profiles file has a mistake, so no managed policy is involved. */
  | { readonly ok: false; readonly reason: string; readonly broken?: true };

/** Resolve a named profile and verify it does not violate managed mode locks. */
export function resolvePermissionProfile(
  name: string,
  workspaceRoot: string,
  env: NodeJS.ProcessEnv = process.env,
  managedOverride?: ManagedSettings,
): ResolvePermissionProfileResult {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "Permission profile name cannot be empty." };
  }
  const managed = managedOverride ?? loadManagedSettings(env).settings;
  if (managed.permissionProfiles === undefined || ownField(managed.permissionProfiles, trimmed) === undefined) {
    const reason = brokenProfileReason(trimmed, workspaceRoot, env);
    if (reason !== undefined) return { ok: false, reason, broken: true };
  }
  const profiles = listPermissionProfiles(workspaceRoot, env, managed);
  const found = profiles.find((p) => p.name === trimmed);
  if (found === undefined) {
    return {
      ok: false,
      reason: `Unknown permission profile "${trimmed}". Available profiles: ${profiles.map((p) => p.name).join(", ")}.`,
    };
  }
  const modeCheck = checkManagedModePolicy(managed, found.mode);
  if (!modeCheck.allowed) {
    return {
      ok: false,
      reason: `Permission profile "${found.name}" cannot be activated: ${modeCheck.reason}`,
    };
  }
  return { ok: true, profile: found };
}

/** Save or update a user-scoped permission profile atomically (mode 0600). */
export function saveUserPermissionProfile(
  profile: Omit<PermissionProfile, "source">,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const filePath = userPermissionProfilesPath(env);
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  // The other profiles are written back as they are: one with a mistake is refused by name, never dropped or replaced.
  let existing: Record<string, unknown> = {};
  try {
    existing = rawProfiles(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${filePath} was not changed: it cannot be read as permission profiles.`);
  }
  const profiles: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, existing);
  profiles[profile.name] = {
    description: profile.description,
    mode: profile.mode,
    ...(profile.sandboxNetwork !== undefined ? { sandboxNetwork: profile.sandboxNetwork } : {}),
    ...(profile.egressAllowlist !== undefined ? { egressAllowlist: profile.egressAllowlist } : {}),
    ...(profile.tools !== undefined ? { tools: profile.tools } : {}),
  };
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify({ profiles }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(tmpPath, filePath);
  return filePath;
}
