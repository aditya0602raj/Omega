/**
 * Shared managed-policy launch preflight for both the interactive Ink TUI and classic/line-mode chat.
 *
 * Ensures fail-closed handling of malformed admin files, model allowlists, login/provider/org policy,
 * permission mode locks, `--permission-profile`, and `--sandbox-network` flags are enforced identically
 * across both surfaces before a session starts.
 */
import { parseSandboxEgressAllowlist } from "@omega/core";
import type { ModelProvider } from "@omega/core";
import {
  checkManagedLoginPolicy,
  checkManagedModePolicy,
  checkManagedModelPolicy,
  inferActiveManagedLoginMethod,
  loadManagedSettings,
  normalizeSandboxNetworkPolicy,
  type LoadedManagedSettings,
  type ManagedLoginMethod,
} from "./managed-settings.js";
import { launchRequestsFullAccess, type ChatPermissionMode } from "./operator-state.js";
import { chatProviderBackendId } from "./provider-catalog.js";
import { requestedChatBackend } from "./requested-backend.js";
import { resolvePermissionProfile, type PermissionProfile } from "./permission-profiles.js";
import { ownField } from "../own-fields.js";
import {
  CHAT_SANDBOX_NETWORK_ENV_VAR,
  resolveChatSandboxEgressAllowlist,
  resolveChatSandboxNetworkPolicy,
  type ChatSandboxPolicyOptions,
} from "./sandbox-policy.js";

export interface ManagedLaunchEvaluationInput {
  readonly args: readonly string[];
  readonly workspaceRoot: string;
  readonly env: NodeJS.ProcessEnv;
  readonly resolvedModel?: string;
  readonly resolvedVendor?: string;
  /** The resolved startup. It names the provider when the launch arguments do not (a saved backend, `--model auto`). */
  readonly started?: StartedChatRoute;
  readonly loginMethod?: ManagedLoginMethod;
  /** True when evaluating before full startup runtime resolves model/provider (e.g. before TUI entry). */
  readonly preflightOnly?: boolean;
}

interface StartedChatRoute {
  readonly requestedBackend: string | undefined;
  readonly impliedBackend?: string;
  readonly provider: Pick<ModelProvider, "route">;
}

/** The provider a started session sends to: its backend (flag or saved config), else the one its route names. */
function startedModelProvider(started: StartedChatRoute): string | undefined {
  const backend = started.requestedBackend ?? started.impliedBackend;
  return backend !== undefined
    ? chatProviderBackendId(backend)
    : started.provider.route?.providerId;
}

/** The providers an allowlist names outright (`together/*`, `anthropic:claude-*`). */
function allowlistedProviders(allowlist: readonly string[] = []): readonly string[] {
  return allowlist
    .map((rule) => /^\s*([^*/:]+)[/:]/u.exec(rule)?.[1])
    .filter((provider) => provider !== undefined);
}

export type ManagedLaunchEvaluationResult =
  | {
      readonly ok: true;
      readonly managed: LoadedManagedSettings;
      readonly profile?: PermissionProfile;
      readonly sandboxPolicyOptions: ChatSandboxPolicyOptions;
      readonly requestedMode?: ChatPermissionMode;
    }
  | {
      readonly ok: false;
      readonly blockedByManagedSettings: boolean;
      readonly reason: string;
    };

export function launchArgValue(args: readonly string[], flagName: string): string | undefined {
  const eqPrefix = `${flagName}=`;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === undefined) continue;
    if (arg.startsWith(eqPrefix)) return arg.slice(eqPrefix.length).trim() || undefined;
    if (arg === flagName && args[i + 1] !== undefined && !args[i + 1]!.startsWith("-")) {
      return args[i + 1]!.trim() || undefined;
    }
  }
  return undefined;
}

function parseExplicitMode(raw: string | undefined): ChatPermissionMode | undefined {
  if (raw === "default" || raw === "auto-edit" || raw === "plan" || raw === "full-access") {
    return raw;
  }
  return undefined;
}

export function evaluateChatManagedLaunchPolicy(
  input: ManagedLaunchEvaluationInput,
): ManagedLaunchEvaluationResult {
  const managed = loadManagedSettings(input.env);
  if (managed.failClosed === true) {
    const detail = managed.errors.join("; ") || "unreadable or malformed managed settings file";
    return {
      ok: false,
      blockedByManagedSettings: true,
      reason: `Managed settings failed closed (${detail}). Fix or remove the system managed settings file before launching chat.`,
    };
  }

  const rawSandboxNetworkFlag = launchArgValue(input.args, "--sandbox-network");
  const parsedSandboxNetwork =
    rawSandboxNetworkFlag !== undefined
      ? normalizeSandboxNetworkPolicy(rawSandboxNetworkFlag)
      : undefined;
  if (rawSandboxNetworkFlag !== undefined && parsedSandboxNetwork === undefined) {
    return {
      ok: false,
      blockedByManagedSettings: false,
      reason: `Invalid --sandbox-network value "${rawSandboxNetworkFlag}". Expected: full, allowlist (or egress), or off (or none).`,
    };
  }

  const rawEgressAllowlistFlag = launchArgValue(input.args, "--sandbox-egress-allowlist");
  const parsedEgressAllowlist =
    rawEgressAllowlistFlag !== undefined
      ? rawEgressAllowlistFlag
          .split(/[,\s]+/u)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : undefined;

  const explicitModel = launchArgValue(input.args, "--model");
  const explicitBackend = launchArgValue(input.args, "--backend");
  // The route's id is the one sent; the session may still show the name typed (`--model together/meta-llama/x`).
  const effectiveModel =
    input.started?.provider.route?.modelId ?? input.resolvedModel ?? explicitModel;
  const effectiveVendor = input.resolvedVendor ?? explicitBackend;

  if (effectiveModel !== undefined && effectiveModel.length > 0) {
    const modelProvider =
      input.started !== undefined ? startedModelProvider(input.started) : effectiveVendor;
    const modelCheck = checkManagedModelPolicy(managed.settings, effectiveModel, modelProvider);
    // Before startup a saved backend is not known yet, so `--model x` may still be allowed as `provider/x`, and
    // `--model provider/x` as `x`.
    const namedProvider = requestedChatBackend(input.args);
    const typedId = effectiveModel.slice(effectiveModel.indexOf("/") + 1);
    // The started session is checked again with its real provider, before anything is sent.
    const decidedAfterStartup =
      input.preflightOnly === true &&
      modelProvider === undefined &&
      (allowlistedProviders(managed.settings.models?.allowlist).some(
        (provider) => checkManagedModelPolicy(managed.settings, effectiveModel, provider).allowed,
      ) ||
        (namedProvider !== undefined &&
          checkManagedModelPolicy(managed.settings, typedId, namedProvider).allowed));
    if (!modelCheck.allowed && !decidedAfterStartup) {
      return { ok: false, blockedByManagedSettings: true, reason: modelCheck.reason };
    }
  }

  const orgId = launchArgValue(input.args, "--org") ?? input.env["OMEGA_ORG_ID"]?.trim();
  const inferredMethod =
    input.loginMethod ??
    inferActiveManagedLoginMethod({
      ...(effectiveVendor !== undefined ? { backend: effectiveVendor } : {}),
      env: input.env,
    });
  const hasAuthPolicy = managed.settings.auth !== undefined;
  const shouldCheckAuth =
    hasAuthPolicy &&
    (!input.preflightOnly ||
      effectiveVendor !== undefined ||
      orgId !== undefined ||
      managed.settings.auth?.forceOrgId !== undefined ||
      managed.settings.auth?.forceLoginMethod !== undefined ||
      (managed.settings.auth?.allowedLoginMethods?.length ?? 0) > 0);
  if (shouldCheckAuth) {
    const loginCheck = checkManagedLoginPolicy(managed.settings, {
      ...(inferredMethod !== undefined ? { method: inferredMethod } : {}),
      ...(effectiveVendor !== undefined && effectiveVendor.length > 0
        ? { provider: effectiveVendor }
        : {}),
      ...(orgId !== undefined && orgId.length > 0 ? { orgId } : {}),
    });
    if (!loginCheck.allowed) {
      return { ok: false, blockedByManagedSettings: true, reason: loginCheck.reason };
    }
  }

  const requestedProfileName =
    launchArgValue(input.args, "--permission-profile") ??
    managed.settings.defaultPermissionProfile ??
    managed.settings.modes?.defaultProfile;
  let profile: PermissionProfile | undefined;
  if (requestedProfileName !== undefined && requestedProfileName.length > 0) {
    const resolvedProfile = resolvePermissionProfile(
      requestedProfileName,
      input.workspaceRoot,
      input.env,
    );
    if (!resolvedProfile.ok) {
      return { ok: false, blockedByManagedSettings: resolvedProfile.broken !== true, reason: resolvedProfile.reason };
    }
    profile = resolvedProfile.profile;
  }

  const explicitMode = parseExplicitMode(launchArgValue(input.args, "--mode"));
  const requestedMode: ChatPermissionMode | undefined = launchRequestsFullAccess(input.args)
    ? "full-access"
    : (explicitMode ?? profile?.mode);

  if (requestedMode !== undefined) {
    const modeCheck = checkManagedModePolicy(managed.settings, requestedMode);
    if (!modeCheck.allowed) {
      return { ok: false, blockedByManagedSettings: true, reason: modeCheck.reason };
    }
  }

  const sandboxPolicyOptions: ChatSandboxPolicyOptions = {
    env: input.env,
    ...(parsedSandboxNetwork !== undefined
      ? { network: parsedSandboxNetwork }
      : profile?.sandboxNetwork !== undefined
        ? { network: profile.sandboxNetwork }
        : {}),
    ...(parsedEgressAllowlist !== undefined && parsedEgressAllowlist.length > 0
      ? { egressAllowlist: parsedEgressAllowlist }
      : profile?.egressAllowlist !== undefined
        ? { egressAllowlist: profile.egressAllowlist }
        : {}),
    ...(profile?.confineShell !== undefined ? { confineShell: profile.confineShell } : {}),
  };

  const networkProblem = sandboxNetworkProblem(
    sandboxPolicyOptions,
    input.env,
    managed.settings.sandbox !== undefined && ownField(managed.settings.sandbox, "network") !== undefined
      ? "the managed network allowlist"
      : parsedSandboxNetwork !== undefined
        ? `--sandbox-network ${rawSandboxNetworkFlag}`
        : profile?.sandboxNetwork !== undefined
          ? `permission profile "${profile.name}" with network allowlist`
          : `${CHAT_SANDBOX_NETWORK_ENV_VAR}=allowlist`,
  );
  if (networkProblem !== undefined) {
    return { ok: false, blockedByManagedSettings: false, reason: networkProblem };
  }

  return {
    ok: true,
    managed,
    ...(profile !== undefined ? { profile } : {}),
    sandboxPolicyOptions,
    ...(requestedMode !== undefined ? { requestedMode } : {}),
  };
}

/**
 * Why the session's sandbox network and host list cannot work together, or `undefined`. The sandbox refuses the same
 * things when it is built, but by then the session's MCP servers have started, and its text names core's own fields.
 * `source` names what asked for the network, for the refusal of an allowlist network with no hosts.
 */
function sandboxNetworkProblem(options: ChatSandboxPolicyOptions, env: NodeJS.ProcessEnv, source: string): string | undefined {
  const network = resolveChatSandboxNetworkPolicy(env, ownField(options, "network"));
  const typedInEnv = env[CHAT_SANDBOX_NETWORK_ENV_VAR]?.trim() ?? "";
  if (network === undefined && typedInEnv.length > 0) {
    return `Invalid ${CHAT_SANDBOX_NETWORK_ENV_VAR} value "${typedInEnv}". Expected: full, allowlist (or egress), or off (or none).`;
  }
  const hosts = resolveChatSandboxEgressAllowlist(env, options.egressAllowlist) ?? [];
  if (network !== "egress") {
    return hosts.length === 0
      ? undefined
      : `The sandbox host list (--sandbox-egress-allowlist, its environment variable or a permission profile) applies only with --sandbox-network allowlist, and the network is ${network === "none" ? "off" : "full"}. Add --sandbox-network allowlist, or leave the list out.`;
  }
  if (hosts.length === 0) {
    return `${source.charAt(0).toUpperCase()}${source.slice(1)} needs the hosts it may reach. Add --sandbox-egress-allowlist <host,host>, or use --sandbox-network off or full.`;
  }
  try {
    parseSandboxEgressAllowlist(hosts);
    return undefined;
  } catch (error) {
    return (error as Error).message.replace(/^Sandbox egressAllowlist entry/u, "--sandbox-egress-allowlist entry");
  }
}
