/**
 * @module sandbox-linux-landlock
 *
 * Linux kernel Landlock LSM confinement for child commands spawned by LocalSandbox.
 * Works unprivileged on Linux kernel >= 5.13 (Debian 12 ABI >= 3, Ubuntu 24.04 ABI >= 4-8),
 * including Ubuntu 24.04 hosts where `kernel.apparmor_restrict_unprivileged_userns=1` blocks `unshare`.
 *
 * - Filesystem write confinement (ABI >= 1): denies all filesystem writes/deletes/renames/creates
 *   outside the explicit `writableRoots` (workspace + extraWritablePaths + sandbox private temp dir)
 *   and safe character device nodes (`/dev/null`, `/dev/zero`, `/dev/full`, `/dev/tty`, `/dev/pts`).
 * - TCP network confinement (ABI >= 4):
 *   - `none`: denies all outbound/inbound TCP (`LANDLOCK_ACCESS_NET_CONNECT_TCP | BIND_TCP`).
 *   - `egress`: denies all TCP except `CONNECT_TCP` to the local Omega egress allowlist proxy port.
 */
import { spawnSync } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";

const PYTHON3_CANDIDATES = ["/usr/bin/python3", "/bin/python3", "/usr/local/bin/python3"] as const;

/** Result of probing the host Linux kernel for Landlock filesystem confinement support. */
export type LinuxLandlockProbe =
  | { readonly ok: true; readonly abi: number; readonly pythonPath: string }
  | { readonly ok: false; readonly reason: string };

const PROBE_SCRIPT = [
  "import ctypes, sys",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "abi = libc.syscall(444, 0, 0, 1)",
  "if abi <= 0:",
  "    sys.stderr.write(f'errno={ctypes.get_errno()}')",
  "    sys.exit(1)",
  "sys.stdout.write(str(abi))",
].join("\n");

/**
 * Self-contained Python Landlock activator. Fails closed (exit 126) on any syscall error
 * before executing the target command via os.execvp.
 */
export const LINUX_LANDLOCK_EXEC_SCRIPT = [
  "import ctypes, json, os, struct, sys",
  "roots = json.loads(sys.argv[1])",
  "net_mode = sys.argv[2]",
  "proxy_port = int(sys.argv[3])",
  "cmd = sys.argv[4:]",
  "if not cmd:",
  "    sys.exit(126)",
  "libc = ctypes.CDLL(None, use_errno=True)",
  "SYS_CREATE = 444",
  "SYS_ADD = 445",
  "SYS_RESTRICT = 446",
  "PR_SET_NO_NEW_PRIVS = 38",
  "RULE_PATH_BENEATH = 1",
  "RULE_NET_PORT = 2",
  "abi = libc.syscall(SYS_CREATE, 0, 0, 1)",
  "if abi <= 0:",
  "    sys.stderr.write(f'omega-landlock: unavailable abi={abi} errno={ctypes.get_errno()}\\n')",
  "    sys.exit(126)",
  "fs_file_write = (1 << 1) | ((1 << 14) if abi >= 3 else 0)",
  "fs_dir_write = (1 << 1) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12)",
  "if abi >= 2:",
  "    fs_dir_write |= (1 << 13)",
  "if abi >= 3:",
  "    fs_dir_write |= (1 << 14)",
  "handled_fs = fs_dir_write if roots is not None else 0",
  "handled_net = ((1 << 0) | (1 << 1)) if (net_mode in ('none', 'egress') and abi >= 4) else 0",
  "if net_mode in ('none', 'egress') and abi < 4:",
  "    sys.stderr.write(f'omega-landlock: network confinement requires Landlock ABI >= 4 (got {abi})\\n')",
  "    sys.exit(126)",
  "if abi >= 4:",
  "    attr = struct.pack('<QQ', handled_fs, handled_net)",
  "else:",
  "    attr = struct.pack('<Q', handled_fs)",
  "rfd = libc.syscall(SYS_CREATE, ctypes.c_char_p(attr), len(attr), 0)",
  "if rfd < 0:",
  "    sys.stderr.write(f'omega-landlock: create_ruleset failed errno={ctypes.get_errno()}\\n')",
  "    sys.exit(126)",
  "if roots is not None:",
  "    allow_paths = list(roots) + ['/dev/null', '/dev/zero', '/dev/full', '/dev/tty', '/dev/pts']",
  "    for p in allow_paths:",
  "        if not os.path.exists(p):",
  "            continue",
  "        try:",
  "            fd = os.open(p, os.O_PATH | os.O_CLOEXEC)",
  "        except OSError:",
  "            continue",
  "        try:",
  "            rights = fs_dir_write if os.path.isdir(p) else fs_file_write",
  "            rule = struct.pack('<Qi', rights, fd)",
  "            rc = libc.syscall(SYS_ADD, rfd, RULE_PATH_BENEATH, ctypes.c_char_p(rule), 0)",
  "            if rc != 0:",
  "                sys.stderr.write(f'omega-landlock: add_rule path failed errno={ctypes.get_errno()}\\n')",
  "                sys.exit(126)",
  "        finally:",
  "            os.close(fd)",
  "if net_mode == 'egress' and handled_net != 0:",
  "    if proxy_port <= 0 or proxy_port > 65535:",
  "        sys.stderr.write('omega-landlock: invalid egress proxy port\\n')",
  "        sys.exit(126)",
  "    net_rule = struct.pack('<QQ', (1 << 1), proxy_port)",
  "    rc = libc.syscall(SYS_ADD, rfd, RULE_NET_PORT, ctypes.c_char_p(net_rule), 0)",
  "    if rc != 0:",
  "        sys.stderr.write(f'omega-landlock: add_rule net failed errno={ctypes.get_errno()}\\n')",
  "        sys.exit(126)",
  "if libc.prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0:",
  "    sys.stderr.write(f'omega-landlock: prctl NO_NEW_PRIVS failed errno={ctypes.get_errno()}\\n')",
  "    sys.exit(126)",
  "if libc.syscall(SYS_RESTRICT, rfd, 0) != 0:",
  "    sys.stderr.write(f'omega-landlock: restrict_self failed errno={ctypes.get_errno()}\\n')",
  "    sys.exit(126)",
  "os.close(rfd)",
  "os.execvp(cmd[0], cmd)",
].join("\n");

let cachedLandlockProbe: LinuxLandlockProbe | undefined;

function firstExecutable(
  candidates: readonly string[],
  hasExecutable?: (candidate: string) => boolean,
): string | undefined {
  const check =
    hasExecutable ??
    ((candidate: string) => {
      try {
        accessSync(candidate, fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  return candidates.find((candidate) => check(candidate));
}

/** Probe the host Linux kernel for Landlock ABI and isolated Python launcher support. */
export function probeLinuxLandlock(
  hasExecutable?: (candidate: string) => boolean,
): LinuxLandlockProbe {
  if (hasExecutable === undefined && cachedLandlockProbe !== undefined) {
    return cachedLandlockProbe;
  }
  const pythonPath = firstExecutable(PYTHON3_CANDIDATES, hasExecutable);
  if (pythonPath === undefined) {
    const res: LinuxLandlockProbe = {
      ok: false,
      reason: "python3 executable not found at /usr/bin/python3 or /bin/python3",
    };
    if (hasExecutable === undefined) cachedLandlockProbe = res;
    return res;
  }
  if (process.platform !== "linux") {
    return { ok: false, reason: `Linux Landlock is unavailable on platform "${process.platform}"` };
  }
  const run = spawnSync(pythonPath, ["-c", PROBE_SCRIPT], {
    encoding: "utf8",
    timeout: 5_000,
    env: { PATH: "/usr/bin:/bin" },
  });
  const parsed = run.status === 0 ? Number.parseInt((run.stdout ?? "").trim(), 10) : NaN;
  const result: LinuxLandlockProbe =
    Number.isInteger(parsed) && parsed >= 1
      ? { ok: true, abi: parsed, pythonPath }
      : {
          ok: false,
          reason: `Linux Landlock LSM probe failed (${(run.stderr ?? "").trim() || (run.error?.message ?? `exit ${String(run.status)}`)})`,
        };
  if (hasExecutable === undefined) cachedLandlockProbe = result;
  return result;
}

/** Clear the cached Landlock probe result for test isolation. */
export function resetLinuxLandlockProbeForTests(): void {
  cachedLandlockProbe = undefined;
}

/** Return an actionable hint explaining why Linux Landlock confinement is unavailable. */
export function linuxLandlockRecoveryHint(): string {
  return (
    "Fix: run on Linux kernel >= 5.13 with the Landlock LSM enabled (check `cat /sys/kernel/security/lsm`) and `python3` installed, " +
    "switch to a Docker sandbox (`--sandbox docker`), or set `OMEGA_SHELL_CONFINEMENT=off` to explicitly allow unconfined shell execution."
  );
}

/** Parameters for wrapping a command inside a Linux Landlock filesystem sandbox. */
export interface BuildLinuxLandlockCommandInput {
  readonly writableRoots?: readonly string[];
  readonly networkMode?: "full" | "none" | "egress";
  readonly egressProxyPort?: number;
  readonly pythonPath?: string;
  readonly command: string;
  readonly args: readonly string[];
}

/** Wrap a shell or executable invocation with a Linux Landlock confinement launcher. */
export function buildLinuxLandlockCommand(input: BuildLinuxLandlockCommandInput): {
  readonly command: string;
  readonly args: readonly string[];
} {
  const pythonPath = input.pythonPath ?? firstExecutable(PYTHON3_CANDIDATES) ?? "/usr/bin/python3";
  const rootsJson =
    input.writableRoots === undefined ? "null" : JSON.stringify([...input.writableRoots]);
  const netMode = input.networkMode ?? "full";
  const proxyPort = input.egressProxyPort !== undefined ? String(input.egressProxyPort) : "0";
  return {
    command: pythonPath,
    args: [
      "-c",
      LINUX_LANDLOCK_EXEC_SCRIPT,
      rootsJson,
      netMode,
      proxyPort,
      input.command,
      ...input.args,
    ],
  };
}
