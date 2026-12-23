import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalSandbox, type ModelProvider, type ToolApprovalRequest } from "@omega/core";
import { multiProviderLoginCommand } from "../auth/cli-commands.js";
import { chatCommand } from "../chat-command.js";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import { makeChatApproveTool } from "./approval-gate.js";
import { createAuthSlashCommands } from "./auth-surface.js";
import { loadWorkspaceLifecycleHooks } from "./lifecycle-hooks.js";
import {
  checkManagedLoginPolicy,
  checkManagedModePolicy,
  checkManagedModelPolicy,
  evaluateManagedToolPolicy,
  filterMcpServersByManagedPolicy,
  loadManagedSettings,
  MANAGED_SETTINGS_ENV_VAR,
  setManagedSettingsSystemPathForTests,
} from "./managed-settings.js";
import { loginCommand } from "../auth-command.js";
import { evaluateChatManagedLaunchPolicy } from "./managed-launch-policy.js";
import { loadChatMcpTools } from "./mcp-bridge.js";
import { createModelSlashCommands } from "./model-surface.js";
import { createDefaultChatOperatorState } from "./operator-state.js";
import {
  listPermissionProfiles,
  resolvePermissionProfile,
  saveUserPermissionProfile,
} from "./permission-profiles.js";
import { createSafetyControlSlashCommands } from "./safety-controls-surface.js";
import { chatSandboxPolicy } from "./sandbox-policy.js";

const cleanupDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  setManagedSettingsSystemPathForTests(undefined);
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function writeManaged(dir: string, payload: unknown): Promise<NodeJS.ProcessEnv> {
  const file = path.join(dir, "managed-settings.json");
  await writeFile(file, JSON.stringify(payload, null, 2), "utf8");
  setManagedSettingsSystemPathForTests(file);
  return { ...process.env, HOME: dir, OMEGA_HOME: path.join(dir, ".omega") };
}

/** A stdio MCP server in the user's config that leaves a file when it starts; returns that file's path. */
async function writeProbeMcpServer(dir: string): Promise<string> {
  const started = path.join(dir, "mcp-started");
  const server = path.join(dir, "server.mjs");
  await writeFile(server, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(started)}, "1"); process.exit(0);`);
  await writeFile(path.join(dir, ".omega", "config.json"), JSON.stringify({ mcpServers: [{ name: "probe", command: process.execPath, args: [server] }] }));
  return started;
}

function makeEchoProvider(id = "echo-test"): ModelProvider {
  return {
    id,
    supports: [],
    generate: async () => ({
      content: "ok",
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
  };
}

describe("Managed settings layer and named permission profiles", () => {
  it("enforces managed hook policy: disableHooks, allowManagedHooksOnly, and managed hooks override", async () => {
    const ws = await makeTempDir("omega-managed-hooks-");
    await mkdir(path.join(ws, ".omega"), { recursive: true });
    await writeFile(
      path.join(ws, ".omega", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "terminal_exec", command: ["echo", "workspace-hook"] }],
        },
      }),
      "utf8",
    );

    const disabledEnv = await writeManaged(ws, { disableHooks: true });
    const disabled = loadWorkspaceLifecycleHooks({
      workspaceRoot: ws,
      env: disabledEnv,
      trusted: true,
    });
    expect(disabled.skipped).toBe("managed_policy_disabled");
    expect(disabled.totalHooks).toBe(0);

    const managedOnlyEnv = await writeManaged(ws, {
      allowManagedHooksOnly: true,
      hooks: {
        PreToolUse: [{ matcher: "terminal_exec", command: ["echo", "admin-hook"] }],
      },
    });
    const managedOnly = loadWorkspaceLifecycleHooks({
      workspaceRoot: ws,
      env: managedOnlyEnv,
      trusted: true,
    });
    expect(managedOnly.ok).toBe(true);
    expect(managedOnly.totalHooks).toBe(1);
    expect(managedOnly.hooksByEvent?.get("PreToolUse")?.[0]?.command).toEqual([
      "echo",
      "admin-hook",
    ]);

    const mergedEnv = await writeManaged(ws, {
      hooks: {
        PreToolUse: [{ matcher: "terminal_exec", command: ["echo", "admin-first"] }],
      },
    });
    const merged = loadWorkspaceLifecycleHooks({
      workspaceRoot: ws,
      env: mergedEnv,
      trusted: true,
    });
    expect(merged.ok).toBe(true);
    expect(merged.totalHooks).toBe(2);
    expect(merged.hooksByEvent?.get("PreToolUse")?.map((h) => h.command)).toEqual([
      ["echo", "admin-first"],
      ["echo", "workspace-hook"],
    ]);
  });

  it("enforces managed MCP allowlist, denylist, and allowedTransports in mcp-bridge", async () => {
    const dir = await makeTempDir("omega-managed-mcp-");
    const env = await writeManaged(dir, {
      mcp: {
        allowlist: ["corp-*"],
        denylist: ["corp-blocked"],
        allowedTransports: ["http"],
      },
    });
    const servers = [
      { name: "corp-docs", url: "https://mcp.corp.example/sse" },
      { name: "corp-local", command: "node", args: ["server.js"] },
      { name: "corp-blocked", url: "https://blocked.corp.example/sse" },
      { name: "personal-db", url: "https://personal.example/sse" },
    ];
    const filtered = filterMcpServersByManagedPolicy(loadManagedSettings(env).settings, servers);
    expect(filtered.allowed.map((s) => s.name)).toEqual(["corp-docs"]);
    expect(filtered.blocked.map((b) => b.name).sort()).toEqual([
      "corp-blocked",
      "corp-local",
      "personal-db",
    ]);

    const factory = vi.fn(() => ({
      listTools: async () => [],
      callTool: async () => ({ content: [] }),
      close: async () => undefined,
    }));
    const bridged = await loadChatMcpTools(servers, { env, mcpClientFactory: factory });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(
      bridged.diagnostics.filter(
        (d) => d.status === "unavailable" && (d.error ?? "").includes("managed"),
      ).length,
    ).toBe(3);
  });

  it("enforces managed tool deny/ask rules and mode locks even over full-access", async () => {
    const dir = await makeTempDir("omega-managed-gate-");
    const env = await writeManaged(dir, {
      tools: {
        deny: ["terminal_exec:curl*"],
        ask: ["file_read"],
      },
      modes: {
        disableBypassMode: true,
        disableAutoMode: true,
        allowedModes: ["default", "plan"],
      },
    });
    const settings = loadManagedSettings(env).settings;
    expect(
      evaluateManagedToolPolicy(settings.tools, "terminal_exec", "curl https://blocked.example")
        .decision,
    ).toBe("deny");
    expect(evaluateManagedToolPolicy(settings.tools, "file_read", "README.md").decision).toBe(
      "ask",
    );
    expect(checkManagedModePolicy(settings, "full-access").allowed).toBe(false);
    expect(checkManagedModePolicy(settings, "auto-edit").allowed).toBe(false);
    expect(checkManagedModePolicy(settings, "default").allowed).toBe(true);

    const sandbox = new LocalSandbox(chatSandboxPolicy(dir, { confineShell: "off", env }));
    const confirmCalls: string[] = [];
    const approve = makeChatApproveTool(
      {
        env,
        stdout: { write: () => true },
        confirm: async (req) => {
          confirmCalls.push(req.tool ?? req.command);
          return false;
        },
      },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      undefined,
      () => "full-access",
    );

    const deniedCurl: ToolApprovalRequest = {
      id: "req-curl",
      callId: "call-curl",
      toolName: "terminal_exec",
      arguments: { command: "curl https://blocked.example" },
      reason: "test",
    };
    const curlDecision = await approve(deniedCurl);
    expect(curlDecision.approved).toBe(false);
    expect(curlDecision.reason).toContain("Blocked by managed settings");
    expect(confirmCalls).toEqual([]);

    const askedRead: ToolApprovalRequest = {
      id: "req-read",
      callId: "call-read",
      toolName: "file_read",
      arguments: { path: "README.md" },
      reason: "test",
    };
    const readDecision = await approve(askedRead);
    expect(readDecision.approved).toBe(false);
    expect(confirmCalls).toEqual(["file_read"]);
  });

  it("enforces managed login method/org/provider and model allowlist/denylist in /login, omega login, /model, and chat startup", async () => {
    const dir = await makeTempDir("omega-managed-auth-model-");
    const env = await writeManaged(dir, {
      auth: {
        allowedMethods: ["gateway", "oauth-browser"],
        allowedProviders: ["future-agi", "anthropic"],
        allowedOrgs: ["org-acme"],
      },
      models: {
        allowlist: ["claude-*", "echo-allowed"],
        denylist: ["claude-opus-legacy", "claude-fable-5-1"],
      },
    });
    const settings = loadManagedSettings(env).settings;
    expect(
      checkManagedLoginPolicy(settings, {
        method: "api-key",
        provider: "anthropic",
        orgId: "org-acme",
      }).allowed,
    ).toBe(false);
    expect(
      checkManagedLoginPolicy(settings, {
        method: "oauth-browser",
        provider: "openai",
        orgId: "org-acme",
      }).allowed,
    ).toBe(false);
    expect(
      checkManagedLoginPolicy(settings, {
        method: "oauth-browser",
        provider: "anthropic",
        orgId: "org-other",
      }).allowed,
    ).toBe(false);
    expect(
      checkManagedLoginPolicy(settings, {
        method: "oauth-browser",
        provider: "anthropic",
        orgId: "org-acme",
      }).allowed,
    ).toBe(true);
    expect(checkManagedModelPolicy(settings, "gpt-5").allowed).toBe(false);
    expect(checkManagedModelPolicy(settings, "claude-opus-legacy").allowed).toBe(false);
    expect(checkManagedModelPolicy(settings, "claude-sonnet-4").allowed).toBe(true);

    // 1. omega login enforces managed auth policy
    let loginErr = "";
    const loginCode = await multiProviderLoginCommand(
      ["--provider", "openai", "--api-key", "sk-test-123"],
      {
        env,
        stdout: { write: () => true },
        stderr: {
          write: (s) => {
            loginErr += s;
            return true;
          },
        },
      },
    );
    expect(loginCode).toBe(2);
    expect(loginErr).toMatch(/managed (?:settings|policy)/i);

    // 2. /login slash command enforces managed auth policy
    let authOut = "";
    const authCmds = createAuthSlashCommands({
      io: {
        env,
        stdout: {
          write: (s) => {
            authOut += s;
            return true;
          },
        },
      },
      json: false,
      workspaceRoot: dir,
      getProviderId: () => "anthropic",
      getModel: () => "claude-sonnet-4",
      getBackend: () => "anthropic",
    });
    await authCmds.login.run("/login openai", undefined);
    expect(authOut).toMatch(/blocked by managed settings/i);

    // 3. /model slash command enforces managed model policy
    let modelOut = "";
    const switchModel = vi.fn(async (target: string) => ({
      ok: true as const,
      model: target,
      providerId: "anthropic",
    }));
    const modelCmds = createModelSlashCommands({
      io: {
        env,
        stdout: {
          write: (s) => {
            modelOut += s;
            return true;
          },
        },
      },
      json: true,
      getModel: () => "claude-sonnet-4",
      getProviderId: () => "anthropic",
      getBackend: () => "anthropic",
      isSwitchable: () => true,
      switchModel,
    });
    await modelCmds.model.run("/model gpt-5", undefined);
    expect(switchModel).not.toHaveBeenCalled();
    expect(JSON.parse(modelOut).model.status).toBe("failed");

    // The line-mode shorthand must be checked after canonicalization, not as the raw alias.
    await modelCmds.model.run("/model fable", undefined);
    expect(switchModel).not.toHaveBeenCalled();
    expect(modelOut).toMatch(/claude-fable-5-1.*blocked by managed policy/s);

    // 4. chat startup blocks disallowed model and locked full-access mode
    let startupOut = "";
    const blockedModelExit = await chatCommand(["--no-tui", "--model", "gpt-5", "hi"], {
      env,
      workspace: dir,
      provider: makeEchoProvider("gpt-5"),
      stdout: {
        write: (s) => {
          startupOut += s;
          return true;
        },
      },
    });
    expect(blockedModelExit).toBe(2);
    expect(startupOut).toMatch(/managed (?:settings|policy)/i);

    const lockModeEnv = await writeManaged(dir, {
      modes: { disableBypassMode: true },
      models: { allowlist: ["echo-allowed"] },
    });
    let lockModeOut = "";
    const blockedModeExit = await chatCommand(
      ["--no-tui", "--full-access", "--model", "echo-allowed", "hi"],
      {
        env: lockModeEnv,
        workspace: dir,
        provider: makeEchoProvider("echo-allowed"),
        stdout: {
          write: (s) => {
            lockModeOut += s;
            return true;
          },
        },
      },
    );
    expect(blockedModeExit).toBe(2);
    expect(lockModeOut).toMatch(/managed (?:settings|policy)/i);
  });

  it("supports reusable named permission profiles at launch and in-session via /profile while honoring managed locks", async () => {
    const dir = await makeTempDir("omega-profiles-");
    const env = await writeManaged(dir, {
      modes: { disableBypassMode: true },
      sandbox: { network: "none" },
      permissionProfiles: {
        "corp-review": {
          mode: "plan",
          description: "Corporate read-only review profile",
          tools: { deny: ["terminal_exec"] },
        },
      },
    });
    saveUserPermissionProfile(
      {
        name: "dev-fast",
        mode: "auto-edit",
        description: "Developer fast edit profile",
        tools: { ask: ["web_fetch"] },
      },
      env,
    );

    const listed = listPermissionProfiles(dir, env);
    expect(listed.map((p) => p.name)).toEqual(
      expect.arrayContaining(["readonly", "safe-dev", "auto-edit", "dev-fast", "corp-review"]),
    );

    // Managed lock blocks full-access profile resolution
    const fullRes = resolvePermissionProfile("full-access", dir, env);
    expect(fullRes.ok).toBe(false);

    // Managed sandbox network policy overrides chatSandboxPolicy defaults
    const sbxPolicy = chatSandboxPolicy(dir, { env, network: "full" });
    expect(sbxPolicy.network).toBe("none");

    // In-session /profile slash command switches profile & updates operator state
    const state = createDefaultChatOperatorState();
    let slashOut = "";
    const registry = new ChatSlashRegistry<void>().registerAll(
      createSafetyControlSlashCommands<void>({
        io: {
          env,
          stdout: {
            write: (s) => {
              slashOut += s;
              return true;
            },
          },
        },
        json: false,
        workspaceRoot: dir,
        state,
      }),
    );

    expect(await registry.dispatch("/permission-profile list", undefined)).toBe(true);
    expect(slashOut).toContain("corp-review");
    expect(slashOut).toContain("dev-fast");

    slashOut = "";
    expect(await registry.dispatch("/permission-profile use corp-review", undefined)).toBe(true);
    expect(state.permissionProfile).toBe("corp-review");
    expect(state.permissionMode).toBe("plan");
    expect(slashOut).toContain('Active permission profile set to "corp-review"');

    slashOut = "";
    expect(await registry.dispatch("/permission-profile use full-access", undefined)).toBe(true);
    expect(state.permissionMode).toBe("plan");
    expect(slashOut).toMatch(/managed (?:settings|policy)/i);

    // Launch with --permission-profile selects profile cleanly
    const openEnv = await writeManaged(dir, {
      permissionProfiles: {
        "corp-review": { mode: "plan", description: "Review only" },
      },
    });
    let launchOut = "";
    async function* lines() {
      yield "/mode --json";
    }
    const okExit = await chatCommand(
      [
        "--no-tui",
        "--lean",
        "--json",
        "--permission-profile",
        "corp-review",
        "--sandbox-network",
        "full",
        "--model",
        "echo-test",
      ],
      {
        env: openEnv,
        workspace: dir,
        stdin: lines(),
        provider: makeEchoProvider("echo-test"),
        stdout: {
          write: (s) => {
            launchOut += s;
            return true;
          },
        },
      },
    );
    expect(okExit, launchOut).toBe(0);
    expect(launchOut).toContain('"plan"');
  });

  it.each([
    ["an unknown tool rule", { mode: "plan", tools: { denny: ["terminal_exec"] } }, 'tools: "denny" is not a setting (known: allow, deny, ask)'],
    ["an unknown setting", { mode: "plan", network: "none" }, '"network" is not a setting'],
    ["an unknown network", { mode: "plan", sandboxNetwork: "nonee" }, "sandboxNetwork must be full, allowlist (or egress), or off (or none)"],
    ["a network that is not text", { mode: "plan", sandboxNetwork: false }, "sandboxNetwork must be"],
    ["an unknown mode", { mode: "plann" }, "mode must be default, auto-edit, plan or full-access"],
    ["no mode", { tools: { deny: ["terminal_exec"] } }, "mode must be"],
    ["a tool rule that is not a list", { mode: "plan", tools: { deny: "terminal_exec" } }, "tools.deny must be a list of names"],
    ["a tool list with a non-name", { mode: "plan", tools: { deny: ["terminal_exec", 7] } }, "tools.deny must be a list of names"],
    ["tools that are not an object", { mode: "plan", tools: ["terminal_exec"] }, "tools must be an object"],
    ["a host list that is not a list", { mode: "plan", sandboxNetwork: "egress", egressAllowlist: "example.com" }, "egressAllowlist must be a list of names"],
  ])("refuses a profile with %s, and never uses the built-in of the same name instead", async (_what, profile, problem) => {
    const dir = await makeTempDir("omega-profile-mistake-");
    const env = await writeManaged(dir, {});
    const file = path.join(dir, ".omega", "permission-profiles.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ profiles: { "ci-strict": profile, good: { name: "good", mode: "plan" } } }));

    const resolved = resolvePermissionProfile("ci-strict", dir, env);
    expect(resolved).toMatchObject({ ok: false, broken: true });
    expect(resolved.ok ? "" : resolved.reason).toContain(problem);
    expect(resolved.ok ? "" : resolved.reason).toContain(file);
    expect(listPermissionProfiles(dir, env).map((p) => p.name)).not.toContain("ci-strict");
    expect(resolvePermissionProfile("good", dir, env)).toMatchObject({ ok: true, profile: { mode: "plan" } });

    let out = "";
    let calls = 0;
    const provider: ModelProvider = { id: "echo-test", supports: [], async generate() { calls += 1; return { content: "ok", toolCalls: [] }; } };
    const code = await chatCommand(["--permission-profile", "ci-strict", "say hi"], { env, workspace: dir, provider, stdout: { write: (s) => { out += s; return true; } } });
    expect(code).toBe(2);
    expect(out).toContain(problem);
    expect(out).not.toContain("Blocked by managed settings");
    expect(calls).toBe(0);
  });

  it("refuses every profile a broken profiles file could change, without quoting the file", async () => {
    const dir = await makeTempDir("omega-profile-json-");
    const env = await writeManaged(dir, { permissionProfiles: { corp: { mode: "plan" } } });
    const file = path.join(dir, ".omega", "permission-profiles.json");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '{ "profiles": { "readonly": secret-text } }');
    const resolved = resolvePermissionProfile("readonly", dir, env);
    expect(resolved).toMatchObject({ ok: false, reason: expect.stringContaining(`${file} has a mistake: it is not valid JSON`) });
    expect(JSON.stringify(resolved)).not.toContain("secret-text");
    expect(resolvePermissionProfile("corp", dir, env).ok).toBe(true);
    expect(() => saveUserPermissionProfile({ name: "dev", mode: "plan", description: "" }, env)).toThrow("was not changed");
  });

  it("keeps the other profiles as they are when one is saved", async () => {
    const dir = await makeTempDir("omega-profile-save-");
    const env = await writeManaged(dir, {});
    const file = path.join(dir, ".omega", "permission-profiles.json");
    await mkdir(path.dirname(file), { recursive: true });
    const typo = { mode: "plan", tools: { denny: ["terminal_exec"] } };
    await writeFile(file, JSON.stringify({ profiles: { typo } }));
    saveUserPermissionProfile({ name: "dev", mode: "plan", description: "Dev" }, env);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ profiles: { typo, dev: { mode: "plan", description: "Dev" } } });
    expect(resolvePermissionProfile("typo", dir, env).ok).toBe(false);
  });

  it("reads an unknown managed network as none", async () => {
    const dir = await makeTempDir("omega-managed-network-");
    const env = await writeManaged(dir, { sandbox: { network: "nonee" }, permissionProfiles: { corp: { mode: "plan", sandboxNetwork: "of" } } });
    expect(chatSandboxPolicy(dir, { env, network: "full" }).network).toBe("none");
    expect(resolvePermissionProfile("corp", dir, env)).toMatchObject({ ok: true, profile: { sandboxNetwork: "none" } });
  });

  it.each([
    ["the flag alone", ["--sandbox-network", "allowlist"], {}, "--sandbox-network allowlist needs the hosts it may reach. Add --sandbox-egress-allowlist <host,host>"],
    ["the variable alone", [], { OMEGA_SANDBOX_NETWORK: "egress" }, "OMEGA_SANDBOX_NETWORK=allowlist needs the hosts it may reach"],
    ["a profile alone", ["--permission-profile", "listed"], {}, 'Permission profile "listed" with network allowlist needs the hosts'],
    ["a list with full network", ["--sandbox-egress-allowlist", "example.com"], {}, "applies only with --sandbox-network allowlist, and the network is full"],
    ["a list with the network off", ["--sandbox-network", "off", "--sandbox-egress-allowlist", "example.com"], {}, "and the network is off"],
    ["an entry that is no host", ["--sandbox-network", "allowlist", "--sandbox-egress-allowlist", "0.0.0.0/0"], {}, '--sandbox-egress-allowlist entry "0.0.0.0/0"'],
    ["an unknown variable value", [], { OMEGA_SANDBOX_NETWORK: "nonee" }, 'Invalid OMEGA_SANDBOX_NETWORK value "nonee"'],
  ])("refuses %s before any MCP server starts", async (_what, args, extraEnv, reason) => {
    const dir = await makeTempDir("omega-sandbox-pair-");
    const env = { ...(await writeManaged(dir, {})), OMEGA_SANDBOX_NETWORK: "", OMEGA_SANDBOX_EGRESS_ALLOWLIST: "", ...extraEnv };
    await mkdir(path.join(dir, ".omega"), { recursive: true });
    await writeFile(path.join(dir, ".omega", "permission-profiles.json"), JSON.stringify({ profiles: { listed: { mode: "default", sandboxNetwork: "allowlist" } } }));
    const started = await writeProbeMcpServer(dir);
    let out = "";
    const code = await chatCommand(["--trust-directory", "trusted", ...args, "say hi"], {
      env, workspace: dir, provider: makeEchoProvider("echo-test"), stdout: { write: (s) => { out += s; return true; } }
    });
    expect(out).toContain(reason);
    expect(code).toBe(2);
    expect(existsSync(started)).toBe(false);
  });

  it("starts with an allowlist network and its hosts, from flags or the environment", async () => {
    const dir = await makeTempDir("omega-sandbox-pair-ok-");
    const env = await writeManaged(dir, {});
    for (const [args, extraEnv] of [
      [["--sandbox-network", "allowlist", "--sandbox-egress-allowlist", "example.com"], {}],
      [["--sandbox-network", "allowlist"], { OMEGA_SANDBOX_EGRESS_ALLOWLIST: "example.com" }],
      [[], { OMEGA_SANDBOX_NETWORK: "off" }],
    ] as const) {
      expect(evaluateChatManagedLaunchPolicy({ args, workspaceRoot: dir, env: { ...env, ...extraEnv } }).ok).toBe(true);
    }
    await mkdir(path.join(dir, ".omega"), { recursive: true });
    const started = await writeProbeMcpServer(dir);
    await chatCommand(["--trust-directory", "trusted", "--sandbox-network", "off", "say hi"], { env, workspace: dir, provider: makeEchoProvider("echo-test"), stdout: { write: () => true } });
    expect(existsSync(started)).toBe(true);
  });

  it("cannot be disabled or weakened by user OMEGA_MANAGED_SETTINGS_PATH and fails closed on malformed admin files", async () => {
    const dir = await makeTempDir("omega-managed-hardened-");
    const sysPath = path.join(dir, "system-managed-settings.json");
    await writeFile(
      sysPath,
      JSON.stringify({
        models: { allowlist: ["claude-*"] },
        modes: { disableBypassMode: true },
        tools: { deny: ["terminal_exec"] },
      }),
      "utf8",
    );
    setManagedSettingsSystemPathForTests(sysPath);

    // 1. Pointing OMEGA_MANAGED_SETTINGS_PATH at a missing file MUST NOT disable system policy
    const bypassMissingEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir,
      OMEGA_HOME: path.join(dir, ".omega"),
      [MANAGED_SETTINGS_ENV_VAR]: path.join(dir, "does-not-exist.json"),
    };
    const loadedMissing = loadManagedSettings(bypassMissingEnv);
    expect(loadedMissing.active).toBe(true);
    expect(checkManagedModelPolicy(loadedMissing.settings, "gpt-5").allowed).toBe(false);
    expect(checkManagedModePolicy(loadedMissing.settings, "full-access").allowed).toBe(false);

    // 2. Pointing OMEGA_MANAGED_SETTINGS_PATH at a non-root permissive file MUST NOT disable system policy
    const permissivePath = path.join(dir, "user-permissive.json");
    await writeFile(
      permissivePath,
      JSON.stringify({ modes: { disableBypassMode: false } }),
      "utf8",
    );
    const bypassPermissiveEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: dir,
      OMEGA_HOME: path.join(dir, ".omega"),
      [MANAGED_SETTINGS_ENV_VAR]: permissivePath,
    };
    const loadedPermissive = loadManagedSettings(bypassPermissiveEnv);
    expect(loadedPermissive.active).toBe(true);
    expect(checkManagedModePolicy(loadedPermissive.settings, "full-access").allowed).toBe(false);

    // 3. Malformed admin file MUST fail closed (not empty permissive settings)
    const badSysPath = path.join(dir, "malformed-managed.json");
    await writeFile(badSysPath, "{ not valid json", "utf8");
    setManagedSettingsSystemPathForTests(badSysPath);
    const badLoaded = loadManagedSettings({
      ...process.env,
      HOME: dir,
      OMEGA_HOME: path.join(dir, ".omega"),
    });
    expect(badLoaded.active).toBe(true);
    expect(badLoaded.failClosed).toBe(true);
    expect(badLoaded.errors.length).toBeGreaterThan(0);

    let failClosedOut = "";
    const failClosedExit = await chatCommand(["--no-tui", "--model", "echo-test", "hi"], {
      env: { ...process.env, HOME: dir, OMEGA_HOME: path.join(dir, ".omega") },
      workspace: dir,
      provider: makeEchoProvider("echo-test"),
      stdout: {
        write: (s) => {
          failClosedOut += s;
          return true;
        },
      },
    });
    expect(failClosedExit).toBe(2);
    expect(failClosedOut).toMatch(/failed closed|managed settings/i);

    const sandbox = new LocalSandbox({ mode: "local", root: dir });
    const approve = makeChatApproveTool(
      {
        env: { ...process.env, HOME: dir, OMEGA_HOME: path.join(dir, ".omega") },
        stdout: { write: () => true },
      },
      true,
      sandbox,
      false,
      () => [],
      undefined,
      undefined,
      () => "full-access",
    );
    const toolRes = await approve({
      runId: "r-fc",
      toolName: "file_read",
      arguments: { path: "README.md" },
      risk: "low",
    } as unknown as ToolApprovalRequest);
    expect(toolRes.approved).toBe(false);
    expect(toolRes.reason).toMatch(/failed closed/i);
  });

  it("enforces managed policy on TUI launch flags, /login, omega login, and missing method/orgId", async () => {
    const dir = await makeTempDir("omega-managed-tui-");
    const env = await writeManaged(dir, {
      auth: {
        forceLoginMethod: "oauth-browser",
        forceOrgId: "org-acme",
        allowedProviders: ["anthropic"],
      },
      models: { allowlist: ["claude-*"] },
      modes: { disableBypassMode: true },
      permissionProfiles: {
        "corp-review": {
          mode: "default",
          tools: { deny: ["terminal_exec"] },
        },
      },
    });

    // Omitted method or orgId MUST fail closed when forceLoginMethod / forceOrgId is configured
    const settings = loadManagedSettings(env).settings;
    expect(checkManagedLoginPolicy(settings, { provider: "anthropic" }).allowed).toBe(false);
    expect(
      checkManagedLoginPolicy(settings, { method: "oauth-browser", provider: "anthropic" }).allowed,
    ).toBe(false);
    expect(
      checkManagedLoginPolicy(settings, {
        method: "oauth-browser",
        provider: "anthropic",
        orgId: "org-acme",
      }).allowed,
    ).toBe(true);

    // omega login refuses disallowed method (api-key) with exit 2
    let loginErr = "";
    const loginExit = await loginCommand(
      ["anthropic", "--api-key", "--key", "sk-test-fake-000000"],
      {
        env: { ...env, OMEGA_ORG_ID: "org-acme" },
        stdout: { write: () => true },
        stderr: {
          write: (s) => {
            loginErr += s;
            return true;
          },
        },
        isTty: false,
      },
    );
    expect(loginExit).toBe(2);
    expect(loginErr).toMatch(/managed settings|oauth-browser/i);

    // /login slash command refuses wrong method or missing orgId
    let slashLoginOut = "";
    const authCmds = createAuthSlashCommands({
      io: {
        env,
        stdout: {
          write: (s) => {
            slashLoginOut += s;
            return true;
          },
        },
      },
      json: false,
      workspaceRoot: dir,
      getProviderId: () => "anthropic",
      getModel: () => "claude-sonnet-4",
      getBackend: () => "anthropic",
    });
    await authCmds.login.run("/login anthropic --api-key", undefined);
    expect(slashLoginOut).toMatch(/blocked by managed settings/i);

    // TUI launch preflight blocks --tui --model <blocked> and --tui --full-access BEFORE Ink mounts!
    let tuiBlockedModelOut = "";
    const tuiModelExit = await chatCommand(["--tui", "--model", "gpt-5"], {
      env: { ...env, OMEGA_ORG_ID: "org-acme" },
      workspace: dir,
      stdout: {
        write: (s) => {
          tuiBlockedModelOut += s;
          return true;
        },
      },
    });
    expect(tuiModelExit).toBe(2);
    expect(tuiBlockedModelOut).toMatch(/managed (?:settings|policy)/i);

    let tuiBlockedModeOut = "";
    const tuiModeExit = await chatCommand(
      ["--tui", "--model", "claude-sonnet-4", "--full-access"],
      {
        env: { ...env, OMEGA_ORG_ID: "org-acme" },
        workspace: dir,
        stdout: {
          write: (s) => {
            tuiBlockedModeOut += s;
            return true;
          },
        },
      },
    );
    expect(tuiModeExit).toBe(2);
    expect(tuiBlockedModeOut).toMatch(/managed (?:settings|policy)/i);

    let tuiBadNetworkOut = "";
    const tuiNetExit = await chatCommand(
      ["--tui", "--model", "claude-sonnet-4", "--sandbox-network", "bogus"],
      {
        env: { ...env, OMEGA_ORG_ID: "org-acme" },
        workspace: dir,
        stdout: {
          write: (s) => {
            tuiBadNetworkOut += s;
            return true;
          },
        },
      },
    );
    expect(tuiNetExit).toBe(2);
    expect(tuiBadNetworkOut).toMatch(/Invalid --sandbox-network/i);
  });
});
