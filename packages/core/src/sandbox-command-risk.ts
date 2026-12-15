/**
 * @module sandbox-command-risk
 *
 * Hardened risk classification and approval grading for sandbox commands (`LocalSandbox`,
 * `DockerSandbox`, `RemoteSandbox`, `terminal_exec`, and `shell`).
 *
 * Complements `worker-command-approval.ts` (without modifying it) with three security controls:
 * - **C0747 (stdin payload grading):** Non-empty `stdin` delivered to interpreters (`python*`,
 *   `node`, `deno`, `bun`, `perl`, `ruby`, `php`, `lua`, `Rscript`, `tclsh`, `awk`/`gawk`/`mawk`,
 *   `sqlite3`, `osascript`), shells (`sh`, `bash`, `zsh`, …), or command-reading wrappers (`xargs`),
 *   as well as shell here-documents / here-strings feeding interpreters, is graded at least `high`
 *   (`stdin_code_execution`, `opaque_or_egress_shape`) and the `stdin` text itself is scanned for
 *   higher-severity patterns (`critical` / `high`).
 * - **C0748 (Omega credential vault & sensitive store paths):** Commands targeting Omega's own
 *   credential vault (`~/.omega/auth.json`, `~/.omega/connect.json`, `~/.omega/*key*`, HMAC keys,
 *   `$OMEGA_HOME`) or peer agent/host credential stores (`~/.codex/auth.json`,
 *   `~/.claude/.credentials.json`, `~/.config/anthropic`, `~/.config/openai`, `~/.vault-token`,
 *   `~/.pgpass`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.netrc`, `~/.git-credentials`, `~/.kube`) are
 *   graded `high` (`omega_credential_vault` / `sensitive_credential_path`).
 * - **C0749 (remote-code execution & network-egress programs):** Package runners (`npx`, `pnpm dlx`,
 *   `pnpm exec`, `yarn dlx`, `bunx`, `npm exec`, `uvx`, `uv tool run`, `pipx`, remote `go run`),
 *   network-egress / upload tools (`git push`, `git ls-remote`, remote `git clone`/`fetch`/`pull`,
 *   `curl`/`wget` upload flags, `dig`, `nslookup`, `host`, `drill`, `ping`, `traceroute`,
 *   `nc`/`ncat`/`netcat`/`socat`, `scp`/`sftp`/`ftp`/`telnet`, `ssh`, remote `rsync`), ad-hoc HTTP
 *   servers (`python -m http.server`, `php -S`, `ruby -run -e httpd`), and inline eval / shell
 *   escapes (`python -c`, `node -e`, `php -r`, `lua -e`, `Rscript -e`, `awk ... system(`,
 *   `sqlite3 ... .shell/.system`, `osascript`, GNU `sed` `e` command) are upgraded out of `low`
 *   to `high` so they require explicit approval.
 */
import { createHash } from "node:crypto";
import { ownField, regExpTest } from "./own-fields.js";
import { readOnlyBinaryWriteTargets } from "./shell-file-writes.js";
import { SHELL_PROGRAMS } from "./shell-line-wrappers.js";
import {
  classifyOmegaCommandRisk,
  createOmegaWorkerCommandApproval,
  splitOmegaShellCommandSegments,
  type OmegaCommandRiskAssessment,
  type OmegaCommandRiskLevel,
  type OmegaWorkerCommandApproval,
  type OmegaWorkerCommandApprovalPolicy
} from "./worker-command-approval.js";

const RISK_ORDER: Readonly<Record<OmegaCommandRiskLevel, number>> = {
  low: 0,
  moderate: 1,
  high: 2,
  critical: 3
};

/**
 * Non-shell interpreters and code-reading tools that execute code supplied on standard input.
 * Combined with {@link SHELL_PROGRAMS} and `xargs` for C0747 stdin grading.
 */
export const CODE_READING_INTERPRETER_PROGRAMS: ReadonlySet<string> = new Set([
  "python",
  "python2",
  "python3",
  "node",
  "nodejs",
  "deno",
  "bun",
  "perl",
  "ruby",
  "php",
  "lua",
  "luajit",
  "rscript",
  "tclsh",
  "wish",
  "awk",
  "gawk",
  "mawk",
  "nawk",
  "sqlite3",
  "osascript",
  "bc",
  "jq"
]);

/** Versioned interpreter basenames (e.g. `python3.12`, `ruby3.3`, `php8.3`, `lua5.4`, `perl5.38`). */
const VERSIONED_INTERPRETER_RE = /^(?:python\d*(?:\.\d+)*|ruby\d*(?:\.\d+)*|php\d*(?:\.\d+)*|lua\d*(?:\.\d+)*|perl\d*(?:\.\d+)*|node\d+)$/i;

/** Command wrappers peeled to identify the actual executed program in a command segment. */
const SEGMENT_WRAPPERS = new Map<string, { readonly valueFlags: ReadonlySet<string>; readonly positionalCount?: number }>([
  ["env", { valueFlags: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]) }],
  ["command", { valueFlags: new Set() }],
  ["exec", { valueFlags: new Set(["-a"]) }],
  ["nohup", { valueFlags: new Set() }],
  ["nice", { valueFlags: new Set(["-n", "--adjustment"]) }],
  ["time", { valueFlags: new Set(["-f", "-o", "--format", "--output"]) }],
  ["timeout", { valueFlags: new Set(["-k", "--kill-after", "-s", "--signal"]), positionalCount: 1 }],
  ["stdbuf", { valueFlags: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]) }],
  ["sudo", { valueFlags: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-U", "--user", "--group", "--chdir"]) }]
]);

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Tokenize a single shell command segment conservatively (preserving quoted substrings). */
function tokenizeSegmentWords(segment: string): string[] {
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  let escape = false;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (escape) {
      current += ch;
      escape = false;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = undefined;
      else if (ch === "\\") escape = true;
      else current += ch;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        words.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) words.push(current);
  return words;
}

/** Normalize an executable token to its lowercase basename (handling both POSIX and Windows separators). */
function programBasename(token: string): string {
  const trimmed = token.trim();
  if (trimmed.length === 0) return "";
  const slashIdx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  return base.toLowerCase();
}

/**
 * Peel leading env assignments (`KEY=VAL`) and command wrappers (`env`, `nice`, `timeout`, `sudo`, …)
 * from tokenized segment words, returning the effective program basename and remaining argument words.
 */
function peelToEffectiveProgram(words: readonly string[]): { readonly program: string; readonly args: readonly string[] } | undefined {
  let i = 0;
  let hops = 0;
  while (i < words.length && hops < 16) {
    hops += 1;
    while (i < words.length && ENV_ASSIGNMENT_RE.test(words[i]!)) i += 1;
    const raw = words[i];
    if (raw === undefined) return undefined;
    const base = programBasename(raw);
    const wrapper = SEGMENT_WRAPPERS.get(base);
    if (wrapper === undefined) {
      return { program: base, args: words.slice(i + 1) };
    }
    i += 1;
    let skippedPositional = 0;
    const needPositional = wrapper.positionalCount ?? 0;
    while (i < words.length) {
      const tok = words[i]!;
      if (tok === "--") {
        i += 1;
        break;
      }
      if (base === "env" && ENV_ASSIGNMENT_RE.test(tok)) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-") && tok.length > 1) {
        const eqIdx = tok.indexOf("=");
        const flagName = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;
        i += 1;
        if (eqIdx < 0 && wrapper.valueFlags.has(flagName)) {
          i += 1;
        }
        continue;
      }
      if (skippedPositional < needPositional) {
        skippedPositional += 1;
        i += 1;
        continue;
      }
      break;
    }
  }
  return undefined;
}

/** Whether a program basename reads and executes code/commands from stdin (interpreters, shells, or `xargs`). */
export function isCodeReadingInterpreterName(name: string): boolean {
  const base = programBasename(name);
  if (base.length === 0) return false;
  return CODE_READING_INTERPRETER_PROGRAMS.has(base) || VERSIONED_INTERPRETER_RE.test(base);
}

/** Whether a program basename or command line invokes a code-reading interpreter, shell, or `xargs`. */
export function isCodeReadingStdinProgram(programOrLine: string): boolean {
  const words = tokenizeSegmentWords(programOrLine);
  const effective = peelToEffectiveProgram(words);
  if (effective === undefined) return false;
  return (
    isCodeReadingInterpreterName(effective.program) ||
    SHELL_PROGRAMS.has(effective.program) ||
    effective.program === "xargs"
  );
}

/**
 * Patterns matching Omega's own credential vault and high-value credential files (C0748).
 * Checked against command arguments and shell lines so vault access never rates `low`.
 */
const OMEGA_VAULT_COMMAND_PATTERN =
  /(?:(?:~|\$HOME|\$\{HOME\}|\/(?:Users|home)\/[^/\s"'`]+)\/(?:\.omega|\.config\/omega)(?:\/|$|\s|["'`])|\$OMEGA_HOME\b|\$\{OMEGA_HOME\}|\$XDG_CONFIG_HOME\/omega(?:\/|$|\s|["'`])|\$\{XDG_CONFIG_HOME\}\/omega(?:\/|$|\s|["'`])|(?:^|[\s/"'`])\.config\/omega\/hub\.json\b|(?:^|[\s/"'`])\.omega\/(?:auth\.json|connect\.json|profiles\/|[^/\s"'`]*(?:key|secret|token|hmac)[^/\s"'`]*))/i;

const PEER_CREDENTIAL_VAULT_PATTERN =
  /(?:~|\$HOME|\$\{HOME\}|\/(?:Users|home)\/[^/\s"'`]+)\/(?:\.codex\/auth\.json|\.claude\/\.credentials\.json|\.config\/(?:anthropic|openai|configstore|gcloud|gh|op)|\.vault-token|\.pgpass|\.ssh(?:\/|$)|\.aws(?:\/|$)|\.gnupg(?:\/|$)|\.netrc\b|\.git-credentials\b|\.kube(?:\/|$)|\.docker\/config\.json|\.npmrc\b|\.pypirc\b|\.cargo\/credentials(?:\.toml)?\b|\.azure(?:\/|$)|\.terraform\.d(?:\/|$)|Library\/Keychains(?:\/|$))/i;

/** Detect a shell heredoc (`<<EOF` / `<<-'EOF'`) or here-string (`<<<`) feeding an interpreter. */
const HEREDOC_OR_HERESTRING_RE = /<<-?\s*['"]?[\w.-]+['"]?|<<</;

/** Detect a shell command line feeding a heredoc or here-string into a code-reading interpreter (even inside `bash -lc '...'`). */
const INTERPRETER_HEREDOC_LINE_RE =
  /\b(?:python\d*(?:\.\d+)*|node\d*|nodejs|deno|bun|perl\d*(?:\.\d+)*|ruby\d*(?:\.\d+)*|php\d*(?:\.\d+)*|lua(?:jit|\d*(?:\.\d+)*)?|Rscript|tclsh|(?:g|m|n)?awk|sqlite3|osascript)\b[^\n|;&]*(?:<<-?\s*(?:['"]|\\)?[\w.-]+['"]?|<<<)/i;

/** Detect remote git URL operands (`https://`, `http://`, `ssh://`, `git://`, `git@host:`, `ext::`). */
const REMOTE_URL_OPERAND_RE = /(?:^|[\s=])(?:https?:\/\/|ssh:\/\/|git:\/\/|ext::|git@[^\s:]+:)/i;

/** Detect a remote Go module path in `go run` (e.g. `go run github.com/user/pkg@latest`). */
const REMOTE_GO_RUN_RE = /(?:^|\s)(?:https?:\/\/|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+\/\S+)/i;

interface SegmentRiskHit {
  readonly level: OmegaCommandRiskLevel;
  readonly factor: string;
}

const DNS_AND_NETWORK_EGRESS_PROGRAMS: ReadonlySet<string> = new Set([
  "dig",
  "nslookup",
  "host",
  "drill",
  "ping",
  "ping6",
  "traceroute",
  "traceroute6",
  "tracepath",
  "nc",
  "ncat",
  "netcat",
  "socat",
  "scp",
  "sftp",
  "ftp",
  "telnet",
  "ssh"
]);

const REMOTE_PACKAGE_RUNNERS: ReadonlySet<string> = new Set([
  "npx",
  "bunx",
  "uvx",
  "pnpx"
]);

/** Skip global git flags (`-C <dir>`, `-c <k=v>`, `--git-dir=<dir>`, etc.) to locate the git subcommand. */
function findGitSubcommand(args: readonly string[]): { readonly subcommand: string; readonly rest: readonly string[]; readonly hasHookConfig: boolean } | undefined {
  let hasHookConfig = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") return undefined;
    if (arg === "-c" || arg === "--config-env") {
      const next = args[i + 1] ?? "";
      if (/^(?:diff\.external|core\.pager|pager\.|core\.sshCommand|core\.fsmonitor|credential\.helper|alias\.)/i.test(next)) {
        hasHookConfig = true;
      }
      i += 1;
      continue;
    }
    if (arg.startsWith("-c") && arg.length > 2) {
      const val = arg.slice(2);
      if (/^(?:diff\.external|core\.pager|pager\.|core\.sshCommand|core\.fsmonitor|credential\.helper|alias\.)/i.test(val)) {
        hasHookConfig = true;
      }
      continue;
    }
    if (arg === "-C" || arg === "--git-dir" || arg === "--work-tree" || arg === "--namespace" || arg === "--super-prefix") {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    return { subcommand: arg.toLowerCase(), rest: args.slice(i + 1), hasHookConfig };
  }
  return undefined;
}

const PACKAGE_RUNNER_VALUE_FLAGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["pnpm", new Set(["-C", "--dir", "--filter", "-F", "--package", "--config", "--store-dir", "--workspace-concurrency", "--reporter", "--loglevel"])],
  ["npm", new Set(["-C", "--prefix", "--registry", "--userconfig", "--globalconfig", "--cache", "--loglevel", "--workspace", "-w", "--package"])],
  ["yarn", new Set(["--cwd", "--modules-folder", "--cache-folder", "--registry", "--network-concurrency", "--mutex"])],
  ["bun", new Set(["--cwd", "--config", "-c", "--env-file", "--preload", "-r"])]
]);

function findPackageRunnerSubcommand(program: string, args: readonly string[]): string | undefined {
  const valueFlags = PACKAGE_RUNNER_VALUE_FLAGS.get(program);
  let i = 0;
  while (i < args.length) {
    const token = args[i] ?? "";
    if (token === "--") return args[i + 1];
    if (token.startsWith("-")) {
      if (!token.includes("=") && valueFlags?.has(token) && i + 1 < args.length) {
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    return token;
  }
  return undefined;
}

const STDIN_SCRIPT_OPERAND = /^(?:-|\/dev\/stdin|\/dev\/fd\/\d+|\/proc\/(?:self|\d+)\/fd\/\d+)$/;

function splitUnquotedPipes(command: string): string[] {
  const stages: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "|" && command[i + 1] !== "|" && command[i - 1] !== "|") {
      stages.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) stages.push(current.trim());
  return stages;
}

/**
 * Per-program argv grammar for the piped-interpreter check. `valueFlags` take a separate value (a count of words,
 * usually 1); `argvCodeFlags` carry the program text on argv, so stdin is data; `programFileFlags` name the program
 * file, so the stage reads code from stdin only when that file is stdin; `stdinFlags` read the program from stdin
 * whatever follows; `firstOperandIsProgram` (awk, jq) means the first operand is the program text, never a file;
 * `stdinIsData` means stdin is never code (bc evaluates arithmetic only). Programs not listed here use the
 * conservative fallback: any flag is skipped, the first operand is a script file, and no operand means stdin.
 */
interface StdinProgramGrammar {
  readonly valueFlags?: ReadonlyMap<string, number>;
  readonly argvCodeFlags?: ReadonlySet<string>;
  readonly programFileFlags?: ReadonlySet<string>;
  readonly stdinFlags?: ReadonlySet<string>;
  readonly firstOperandIsProgram?: boolean;
  readonly stdinIsData?: boolean;
}

const oneValue = (...flags: string[]): ReadonlyMap<string, number> => new Map(flags.map((flag) => [flag, 1]));
const PYTHON_GRAMMAR: StdinProgramGrammar = { valueFlags: oneValue("-W", "-X", "--check-hash-based-pycs"), argvCodeFlags: new Set(["-c", "-m"]) };
const NODE_GRAMMAR: StdinProgramGrammar = {
  valueFlags: oneValue("-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "-C", "--conditions", "--env-file", "--title"),
  argvCodeFlags: new Set(["-e", "--eval", "-p", "--print"])
};
const AWK_GRAMMAR: StdinProgramGrammar = {
  valueFlags: oneValue("-v", "-F", "--assign", "--field-separator", "-i", "--include", "-l", "--load"),
  argvCodeFlags: new Set(["-e", "--source"]),
  programFileFlags: new Set(["-f", "--file", "-E", "--exec"]),
  firstOperandIsProgram: true
};
const SHELL_GRAMMAR: StdinProgramGrammar = {
  valueFlags: oneValue("-o", "+o", "-O", "+O", "--rcfile", "--init-file"),
  argvCodeFlags: new Set(["-c"]),
  stdinFlags: new Set(["-s"])
};
const STDIN_PROGRAM_GRAMMARS: ReadonlyMap<string, StdinProgramGrammar> = new Map<string, StdinProgramGrammar>([
  ["node", NODE_GRAMMAR],
  ["nodejs", NODE_GRAMMAR],
  ["perl", { valueFlags: oneValue("-I"), argvCodeFlags: new Set(["-e", "-E"]) }],
  ["ruby", { valueFlags: oneValue("-r", "-I", "-C", "-E", "--encoding"), argvCodeFlags: new Set(["-e"]) }],
  ["php", { valueFlags: oneValue("-d", "-c", "-z"), argvCodeFlags: new Set(["-r", "-B", "-R", "-E"]), programFileFlags: new Set(["-f", "-F"]) }],
  ["lua", { valueFlags: oneValue("-l"), argvCodeFlags: new Set(["-e"]) }],
  ["luajit", { valueFlags: oneValue("-l", "-j", "-O"), argvCodeFlags: new Set(["-e"]) }],
  ["rscript", { argvCodeFlags: new Set(["-e"]) }],
  ["osascript", { valueFlags: oneValue("-l", "-s"), argvCodeFlags: new Set(["-e"]) }],
  ["awk", AWK_GRAMMAR],
  ["gawk", AWK_GRAMMAR],
  ["mawk", AWK_GRAMMAR],
  ["nawk", AWK_GRAMMAR],
  ["jq", {
    valueFlags: new Map<string, number>([["--arg", 2], ["--argjson", 2], ["--slurpfile", 2], ["--rawfile", 2], ["--indent", 1], ["-L", 1]]),
    programFileFlags: new Set(["-f", "--from-file"]),
    firstOperandIsProgram: true
  }],
  ["bc", { stdinIsData: true }],
  ...[...SHELL_PROGRAMS].map((shell): [string, StdinProgramGrammar] => [shell, SHELL_GRAMMAR])
]);

function stdinProgramGrammar(program: string): StdinProgramGrammar | undefined {
  const known = STDIN_PROGRAM_GRAMMARS.get(program);
  if (known !== undefined) return known;
  if (/^python\d*(?:\.\d+)*$/.test(program)) return PYTHON_GRAMMAR;
  if (/^node\d+$/.test(program)) return NODE_GRAMMAR;
  if (/^(?:perl|ruby|php|lua)\d+(?:\.\d+)*$/.test(program)) return STDIN_PROGRAM_GRAMMARS.get(program.replace(/[\d.]+$/, ""));
  return undefined;
}

function interpreterStageReadsStdin(segment: string): boolean {
  const firstLine = segment.split(/\r?\n/, 1)[0] ?? "";
  const words = tokenizeSegmentWords(firstLine);
  const effective = peelToEffectiveProgram(words);
  if (effective === undefined) return false;
  const program = effective.program;
  if (!isCodeReadingStdinProgram(program)) return false;
  const grammar = stdinProgramGrammar(program) ?? {};
  if (grammar.stdinIsData === true) return false;
  const firstOperandIsProgram = grammar.firstOperandIsProgram === true;
  const args = effective.args;
  let i = 0;
  while (i < args.length) {
    const token = args[i] ?? "";
    if (token === "--") {
      const next = args[i + 1];
      if (next === undefined) return !firstOperandIsProgram;
      return !firstOperandIsProgram && STDIN_SCRIPT_OPERAND.test(next);
    }
    // An operand: the first one is the script file (stdin only when it names stdin), or, for awk/jq, the program text.
    if (token === "-" || !/^[-+]./.test(token)) return !firstOperandIsProgram && STDIN_SCRIPT_OPERAND.test(token);
    const eq = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = eq >= 0 ? token.slice(0, eq) : token;
    // A short flag with its value attached (`-cprint(1)`, `-fprog.awk`, `-F,`).
    const attached = !token.startsWith("--") && token.length > 2 ? token.slice(0, 2) : undefined;
    if (grammar.argvCodeFlags?.has(name) === true || (attached !== undefined && grammar.argvCodeFlags?.has(attached) === true)) return false;
    if (grammar.stdinFlags?.has(name) === true) return true;
    if (grammar.programFileFlags?.has(name) === true) {
      const file = eq >= 0 ? token.slice(eq + 1) : args[i + 1];
      return file !== undefined && STDIN_SCRIPT_OPERAND.test(file);
    }
    if (attached !== undefined && grammar.programFileFlags?.has(attached) === true) return STDIN_SCRIPT_OPERAND.test(token.slice(2));
    const valueCount = eq >= 0 ? undefined : grammar.valueFlags?.get(name);
    i += 1 + (valueCount ?? 0);
  }
  // No operand: the program reads its code from stdin, except awk/jq (no program text: usage error, or jq's `.` filter).
  return !firstOperandIsProgram;
}

/**
 * True when a shell pipeline pipes input into a code-reading interpreter or shell with no
 * non-stdin script file operand (e.g. `printf "..." | python3`, `cat <<EOF | python3`,
 * `echo ... | base64 -d | node`).
 */
export function hasPipedCodeReadingInterpreter(command: string): boolean {
  const segments = splitOmegaShellCommandSegments(command);
  const lines = [command, ...segments.all];
  for (const line of lines) {
    const stages = splitUnquotedPipes(line);
    if (stages.length < 2) continue;
    for (let idx = 1; idx < stages.length; idx += 1) {
      if (interpreterStageReadsStdin(stages[idx]!)) return true;
    }
  }
  return false;
}

const SAFE_GIT_ENV_VARIABLES = /^(?:GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)|GIT_TERMINAL_PROMPT|GIT_PAGER_IN_USE|GIT_OPTIONAL_LOCKS|GIT_NO_LAZY_FETCH)$/i;
const DANGEROUS_NON_GIT_ENV_VARIABLES = /^(?:PS[0-4]|BASH_ENV|ENV|ZDOTDIR|IFS|CDPATH|PROMPT_COMMAND|SHELLOPTS|BASHOPTS|BASH_FUNC_.*|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|PYTHONSTARTUP|PYTHONHOME|PYTHONPATH|PYTHONINSPECT|PERL5LIB|PERL5OPT|PERLLIB|RUBYOPT|RUBYLIB|AWKPATH|RIPGREP_CONFIG_PATH|EDITOR|VISUAL|FCEDIT|SUDO_EDITOR|PAGER|MANPAGER|SYSTEMD_PAGER|SSH_ASKPASS|LESSOPEN|LESSCLOSE)$/i;
const SHELL_DECLARATION_BUILTINS = new Set(["export", "declare", "typeset", "local", "readonly"]);

function isDangerousEnvVariable(name: string): boolean {
  if (/^GIT_/i.test(name)) return !regExpTest(SAFE_GIT_ENV_VARIABLES, name);
  return DANGEROUS_NON_GIT_ENV_VARIABLES.test(name);
}

/**
 * Inspect leading `NAME=VAL` prefixes, `env` operands (`NAME=VAL` and `-S`/`--split-string`),
 * and shell variable declarations (`export`/`declare`/`typeset`/`local`/`readonly`).
 */
function collectEnvAndWrapperHits(words: readonly string[]): SegmentRiskHit[] {
  const hits: SegmentRiskHit[] = [];
  const checkAssignment = (word: string): void => {
    const eqIdx = word.indexOf("=");
    if (eqIdx <= 0) return;
    const name = word.slice(0, eqIdx);
    if (isDangerousEnvVariable(name)) {
      hits.push({ level: "high", factor: "env_command_injection" });
    }
  };
  let i = 0;
  let hops = 0;
  while (i < words.length && hops < 16) {
    hops += 1;
    while (i < words.length && ENV_ASSIGNMENT_RE.test(words[i]!)) {
      checkAssignment(words[i]!);
      i += 1;
    }
    const raw = words[i];
    if (raw === undefined) break;
    const base = programBasename(raw);
    if (SHELL_DECLARATION_BUILTINS.has(base)) {
      for (const operand of words.slice(i + 1)) {
        if (ENV_ASSIGNMENT_RE.test(operand)) checkAssignment(operand);
      }
      break;
    }
    const wrapper = SEGMENT_WRAPPERS.get(base);
    if (wrapper === undefined) break;
    i += 1;
    let skippedPositional = 0;
    const needPositional = wrapper.positionalCount ?? 0;
    while (i < words.length) {
      const tok = words[i]!;
      if (tok === "--") { i += 1; break; }
      if (base === "env" && ENV_ASSIGNMENT_RE.test(tok)) {
        checkAssignment(tok);
        i += 1;
        continue;
      }
      if (base === "env" && (tok === "-S" || tok === "--split-string" || tok.startsWith("--split-string=") || (tok.startsWith("-S") && tok.length > 2))) {
        hits.push({ level: "high", factor: "opaque_or_egress_shape" });
        const payload = tok.startsWith("--split-string=")
          ? tok.slice("--split-string=".length)
          : tok.startsWith("-S") && tok.length > 2
            ? tok.slice(2)
            : (words[i + 1] ?? "");
        if (payload.length > 0) hits.push(...classifySingleSegment(payload));
      }
      if (tok.startsWith("-") && tok.length > 1) {
        const eqIdx = tok.indexOf("=");
        const flagName = eqIdx >= 0 ? tok.slice(0, eqIdx) : tok;
        i += 1;
        if (eqIdx < 0 && wrapper.valueFlags.has(flagName)) i += 1;
        continue;
      }
      if (skippedPositional < needPositional) {
        skippedPositional += 1;
        i += 1;
        continue;
      }
      break;
    }
  }
  return hits;
}

const DANGEROUS_GIT_CONFIG_KEY_RE = /^(?:alias\.|core\.(?:pager|editor|fsmonitor|sshcommand|hookspath|askpass|gitproxy|alternaterefscommand)|sequence\.editor|pager\.|diff\.(?:external|.+\.(?:command|textconv))|(?:diff|merge)tool\..+\.(?:cmd|path)|merge\..+\.driver|filter\.|credential\.(?:.+\.)?helper|gpg\.(?:.+\.)?program|gpg\.ssh\.defaultkeycommand|remote\..+\.(?:uploadpack|receivepack|vcs)|uploadpack\.packobjectshook|protocol\.|include(?:if)?\.|init\.templatedir|submodule\..+\.update|interactive\.difffilter|trailer\..+\.(?:command|cmd)|sendemail\.|(?:guitool|browser|man)\..+\.(?:cmd|path)|web\.browser)(?:=|$)/i;

function isDangerousGitConfigSetting(raw: string): boolean {
  const eq = raw.indexOf("=");
  const key = (eq >= 0 ? raw.slice(0, eq) : raw).trim().toLowerCase();
  return regExpTest(DANGEROUS_GIT_CONFIG_KEY_RE, key);
}

/** Detect dangerous git global/subcommand exec hooks, templates, config writes, and external diff flags. */
function collectGitHardenedHits(args: readonly string[]): SegmentRiskHit[] {
  const hits: SegmentRiskHit[] = [];
  const globalWithArg = new Set(["-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--attr-source"]);
  let subIdx = -1;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg === "-c") {
      if (isDangerousGitConfigSetting(args[i + 1] ?? "")) hits.push({ level: "high", factor: "git_command_hook" });
      i += 1;
      continue;
    }
    if (arg.startsWith("-c") && arg.length > 2) {
      if (isDangerousGitConfigSetting(arg.slice(2))) hits.push({ level: "high", factor: "git_command_hook" });
      continue;
    }
    if (arg === "--config-env" || arg.startsWith("--config-env=")) {
      hits.push({ level: "high", factor: "git_command_hook" });
      if (arg === "--config-env") i += 1;
      continue;
    }
    if (arg === "--exec-path" || arg.startsWith("--exec-path=")) {
      hits.push({ level: "high", factor: "git_command_hook" });
      continue;
    }
    if (globalWithArg.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    subIdx = i;
    break;
  }
  if (subIdx < 0) return hits;

  const sub = args[subIdx]!.toLowerCase();
  const rest = args.slice(subIdx + 1);
  if (sub === "instaweb" || sub === "filter-branch") {
    hits.push({ level: "high", factor: "git_command_hook" });
    return hits;
  }
  if (sub === "bisect" && rest[0]?.toLowerCase() === "run") {
    hits.push({ level: "high", factor: "git_command_hook" });
    return hits;
  }
  if (sub === "submodule") {
    for (const word of rest) {
      if (word === "--") break;
      if (word === "foreach") {
        hits.push({ level: "high", factor: "git_command_hook" });
        return hits;
      }
    }
  }
  if (sub === "config") {
    const readOpts = new Set(["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--get-color", "--get-colorbool", "-l", "--list", "--unset", "--unset-all", "--remove-section"]);
    const valOpts = new Set(["-f", "--file", "--blob", "--type", "--default", "--comment", "--value"]);
    const positionals: string[] = [];
    let verb: string | undefined;
    let reads = false;
    let adds = false;
    for (let i = 0; i < rest.length; i += 1) {
      const w = rest[i]!;
      if (w === "--") { positionals.push(...rest.slice(i + 1)); break; }
      if (w.startsWith("-") && w.length > 1) {
        const name = w.includes("=") ? w.slice(0, w.indexOf("=")) : w;
        if (name === "-e" || name === "--edit" || name === "--rename-section") {
          hits.push({ level: "high", factor: "git_command_hook" });
          return hits;
        }
        if (name === "--add" || name === "--replace-all") adds = true;
        else if (readOpts.has(name)) reads = true;
        else if (valOpts.has(name) && !w.includes("=")) i += 1;
        continue;
      }
      if (verb === undefined && positionals.length === 0 && /^(?:get|list|set|unset|rename-section|remove-section|edit)$/.test(w)) {
        verb = w;
        if (verb === "edit" || verb === "rename-section") {
          hits.push({ level: "high", factor: "git_command_hook" });
          return hits;
        }
        continue;
      }
      positionals.push(w);
    }
    const writes = verb === "set" || adds || (verb === undefined && positionals.length >= 2);
    if (!reads && verb !== "get" && verb !== "list" && verb !== "unset" && verb !== "remove-section" && writes && positionals[0] && isDangerousGitConfigSetting(positionals[0])) {
      hits.push({ level: "high", factor: "git_command_hook" });
    }
    return hits;
  }

  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i]!;
    if (w === "--") break;
    if (!w.startsWith("-") || w.length < 2) continue;
    const eq = w.indexOf("=");
    const flag = (eq >= 0 ? w.slice(0, eq) : w).toLowerCase();
    if (flag === "--ext-diff" && (sub === "diff" || sub === "log" || sub === "show" || sub === "whatchanged")) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if ((flag === "--upload-pack" && (sub === "clone" || sub === "ls-remote" || sub === "fetch" || sub === "pull")) ||
      ((sub === "clone" || sub === "ls-remote") && /^-[^-]*u/.test(w))) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if ((flag === "--receive-pack" || flag === "--exec") && (sub === "push" || sub === "send-pack" || sub === "archive")) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if (flag === "--remote" && sub === "archive") {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if ((flag === "--template") && (sub === "clone" || sub === "init")) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if (sub === "clone" && (flag === "-c" || flag === "--config" || (!w.startsWith("--") && w.includes("c")))) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if (sub === "grep" && (flag === "--open-files-in-pager" || (!w.startsWith("--") && w.includes("O")))) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if (sub === "rebase" && (flag === "--exec" || (!w.startsWith("--") && w.includes("x")))) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if ((sub === "difftool" || sub === "mergetool") && (flag === "--extcmd" || (!w.startsWith("--") && w.includes("x")))) {
      hits.push({ level: "high", factor: "git_command_hook" });
    } else if (sub === "send-email" && ["--smtp-server", "--to-cmd", "--cc-cmd", "--header-cmd"].includes(flag)) {
      hits.push({ level: "high", factor: "git_command_hook" });
    }
  }
  return hits;
}

const RG_VALUE_FLAGS = new Set([
  "-e", "--regexp", "-f", "--file", "-g", "--glob", "--iglob", "-t", "--type", "-T", "--type-not",
  "--type-add", "--type-clear", "-m", "--max-count", "--max-columns", "--max-depth", "-d",
  "-A", "-B", "-C", "--after-context", "--before-context", "--context", "-j", "--threads",
  "--color", "--colors", "--encoding", "-E", "--engine", "--field-context-separator",
  "--field-match-separator", "--max-filesize", "-M", "--path-separator", "--sort", "--sortr",
  "-r", "--replace"
]);

function collectRipgrepHardenedHits(args: readonly string[]): SegmentRiskHit[] {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg.length < 2) continue;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      if (flag === "--pre" || flag === "--pre-glob" || flag === "--config-path" || flag === "--hostname-bin" || flag === "--search-zip") {
        return [{ level: "high", factor: "rg_command_exec" }];
      }
      if (eq < 0 && RG_VALUE_FLAGS.has(flag)) i += 1;
      continue;
    }
    const shortVal = "efgtTmdABCjEMr";
    let consumedNext = false;
    for (let k = 1; k < arg.length; k += 1) {
      const ch = arg[k]!;
      if (ch === "z") return [{ level: "high", factor: "rg_command_exec" }];
      if (shortVal.includes(ch)) {
        if (k === arg.length - 1) consumedNext = true;
        break;
      }
    }
    if (consumedNext) i += 1;
  }
  return [];
}

function collectSortHardenedHits(args: readonly string[]): SegmentRiskHit[] {
  const hits: SegmentRiskHit[] = [];
  const skipValueFlags = new Set(["-k", "-t", "-S", "--key", "--field-separator", "--buffer-size"]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg.length < 2) continue;
    const eq = arg.indexOf("=");
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    if (flag === "--compress-program") {
      hits.push({ level: "high", factor: "arbitrary_command_exec" });
      if (eq < 0) i += 1;
    } else if (flag === "-T" || flag === "--temporary-directory" || flag === "--files0-from" || (!arg.startsWith("--") && arg.includes("T"))) {
      hits.push({ level: "high", factor: "file_write" });
      if (eq < 0 && (flag === "-T" || flag === "--temporary-directory" || flag === "--files0-from" || (!arg.startsWith("--") && arg.endsWith("T")))) {
        i += 1;
      }
    } else if (eq < 0 && skipValueFlags.has(flag)) {
      i += 1;
    }
  }
  return hits;
}

const JQ_TWO_ARG_FLAGS = new Set(["--arg", "--argjson", "--slurpfile", "--rawfile"]);
const JQ_ONE_ARG_FLAGS = new Set(["--indent", "-L", "--library-path", "-f", "--from-file"]);

/** Strip non-interpolated JSON strings from a jq filter so `.env` / `"env"` stay safe while string interpolations are kept. */
function stripPlainJqStrings(filter: string): string {
  let out = "";
  const stack: Array<{ mode: "string" } | { mode: "interp"; parens: number }> = [];
  for (let i = 0; i < filter.length; i += 1) {
    const ch = filter[i]!;
    const top = stack[stack.length - 1];
    if (top?.mode === "string") {
      if (ch === "\\") {
        if (filter[i + 1] === "(") {
          stack.push({ mode: "interp", parens: 1 });
          out += " ";
        }
        i += 1;
      } else if (ch === '"') {
        stack.pop();
        out += " ";
      }
      continue;
    }
    if (ch === '"') {
      stack.push({ mode: "string" });
      out += " ";
      continue;
    }
    if (top?.mode === "interp") {
      if (ch === "(") top.parens += 1;
      else if (ch === ")") {
        top.parens -= 1;
        if (top.parens === 0) {
          stack.pop();
          out += " ";
          continue;
        }
      }
    }
    out += ch;
  }
  return out;
}

function collectJqHardenedHits(args: readonly string[]): SegmentRiskHit[] {
  let fromFile = false;
  let filter: string | undefined;
  let afterDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!afterDash && arg === "--") { afterDash = true; continue; }
    if (!afterDash && arg.startsWith("-") && arg.length > 1) {
      const eq = arg.indexOf("=");
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      if (flag === "-f" || flag === "--from-file") fromFile = true;
      if (eq < 0) {
        if (JQ_TWO_ARG_FLAGS.has(flag)) i += 2;
        else if (JQ_ONE_ARG_FLAGS.has(flag)) i += 1;
      }
      continue;
    }
    if (!fromFile) {
      filter = arg;
      break;
    }
  }
  if (filter === undefined) return [];
  const scanned = stripPlainJqStrings(filter);
  if (/\$ENV\b/.test(scanned) || /(?<![.$A-Za-z0-9_])env(?![A-Za-z0-9_])(?![ \t]*:)/.test(scanned)) {
    return [{ level: "high", factor: "credential_access" }];
  }
  return [];
}

const PS_VALUE_FLAGS = new Set(["-p", "-u", "-U", "-g", "-G", "-t", "-C", "-o", "-O", "-k", "-N", "--pid", "--ppid", "--user", "--User", "--group", "--Group", "--tty", "--format", "--sort", "--deselect"]);

function collectPsHardenedHits(args: readonly string[]): SegmentRiskHit[] {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const flag = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg;
      if (flag === "--environment" || flag === "--env") {
        return [{ level: "high", factor: "credential_access" }];
      }
      if (!arg.includes("=") && PS_VALUE_FLAGS.has(flag)) i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      if (/^-[A-Za-z]*e[A-Za-z]*$/.test(arg)) return [{ level: "high", factor: "credential_access" }];
      if (PS_VALUE_FLAGS.has(arg) || /^-[A-Za-z]*[puUgGtCoOkN]$/.test(arg)) i += 1;
      continue;
    }
    if (/^[A-Za-z]*e[A-Za-z]*$/.test(arg)) {
      return [{ level: "high", factor: "credential_access" }];
    }
    if (/^[A-Za-z]*[puUgGtCoOkN]$/.test(arg)) i += 1;
  }
  return [];
}

function classifySingleSegment(segment: string): SegmentRiskHit[] {
  const hits: SegmentRiskHit[] = [];
  if (OMEGA_VAULT_COMMAND_PATTERN.test(segment)) {
    hits.push({ level: "high", factor: "omega_credential_vault" });
  }
  if (PEER_CREDENTIAL_VAULT_PATTERN.test(segment)) {
    hits.push({ level: "high", factor: "sensitive_credential_path" });
  }
  if (INTERPRETER_HEREDOC_LINE_RE.test(segment)) {
    hits.push({ level: "high", factor: "stdin_code_execution" });
    hits.push({ level: "high", factor: "opaque_or_egress_shape" });
  }

  const words = tokenizeSegmentWords(segment);
  hits.push(...collectEnvAndWrapperHits(words));
  const effective = peelToEffectiveProgram(words);
  if (effective === undefined) {
    // Bare `env` (or `env` with only flags/assignments and no wrapped program) prints the entire environment.
    if (words.some((word) => programBasename(word) === "env")) {
      hits.push({ level: "high", factor: "credential_access" });
    }
    return hits;
  }

  const { program, args } = effective;
  const joinedArgs = args.join(" ");

  if (program === "printenv") {
    hits.push({ level: "high", factor: "credential_access" });
  } else if (program === "rg") {
    hits.push(...collectRipgrepHardenedHits(args));
  } else if (program === "ack" && args.some((a) => {
    const f = a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
    return f === "--pager" || f === "--man";
  })) {
    hits.push({ level: "high", factor: "arbitrary_command_exec" });
  } else if (program === "git") {
    hits.push(...collectGitHardenedHits(args));
  } else if (program === "jq") {
    hits.push(...collectJqHardenedHits(args));
  } else if (program === "ps") {
    hits.push(...collectPsHardenedHits(args));
  } else if (program === "sort") {
    hits.push(...collectSortHardenedHits(args));
  }

  if (
    (program === "sort" || program === "uniq" || program === "tree" || program === "xxd")
    && readOnlyBinaryWriteTargets(program, args).length > 0
  ) {
    hits.push({ level: "high", factor: "file_write" });
  }

  // C0747: shell heredoc / here-string feeding a code-reading interpreter (e.g. `python3 <<'EOF'`).
  if (isCodeReadingInterpreterName(program) && HEREDOC_OR_HERESTRING_RE.test(segment)) {
    hits.push({ level: "high", factor: "stdin_code_execution" });
    hits.push({ level: "high", factor: "opaque_or_egress_shape" });
  }

  // C0749: remote-code package runners (`npx`, `bunx`, `uvx`, `pnpm dlx`/`exec`, `yarn dlx`, `npm exec`, `pipx`, `uv tool run`, remote `go run`).
  const runnerSub =
    program === "pnpm" || program === "yarn" || program === "npm" || program === "bun"
      ? findPackageRunnerSubcommand(program, args)
      : undefined;
  if (REMOTE_PACKAGE_RUNNERS.has(program)) {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "pnpm" && (runnerSub === "dlx" || runnerSub === "exec")) {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "yarn" && runnerSub === "dlx") {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "npm" && (runnerSub === "exec" || runnerSub === "x")) {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "bun" && runnerSub === "x") {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "pipx") {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "uv" && args[0] === "tool" && args[1] === "run") {
    hits.push({ level: "high", factor: "remote_code_execution" });
  } else if (program === "go" && args[0] === "run" && REMOTE_GO_RUN_RE.test(args.slice(1).join(" "))) {
    hits.push({ level: "high", factor: "remote_code_execution" });
  }

  // C0749: DNS & network-egress programs.
  if (DNS_AND_NETWORK_EGRESS_PROGRAMS.has(program)) {
    hits.push({ level: "high", factor: "network_egress" });
  } else if (program === "rsync" && args.some((a) => !a.startsWith("-") && (a.includes("::") || /^[^/]+:/.test(a)))) {
    hits.push({ level: "high", factor: "network_egress" });
  }

  // C0749: curl / wget upload & mutating HTTP egress.
  if (program === "curl") {
    const isUpload = args.some((a, idx) => {
      if (/^-[a-zA-Z]*[dFT]/.test(a)) return true;
      if (/^--(?:data(?:-[a-z]+)?|form(?:-string)?|upload-file|json)(?:=|$)/i.test(a)) return true;
      if (a === "-X" || a === "--request") {
        const method = (args[idx + 1] ?? "").toUpperCase();
        return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
      }
      if (/^(?:-X|--request=)(?:POST|PUT|PATCH|DELETE)$/i.test(a)) return true;
      return false;
    });
    if (isUpload) {
      hits.push({ level: "high", factor: "network_egress_upload" });
    }
  } else if (program === "wget") {
    const isUpload = args.some((a) =>
      /^--(?:post-data|post-file|body-data|body-file)(?:=|$)/i.test(a) ||
      /^--method=(?:POST|PUT|PATCH|DELETE)$/i.test(a)
    );
    if (isUpload) {
      hits.push({ level: "high", factor: "network_egress_upload" });
    }
  }

  // C0749: git network-egress / remote transport / hook commands.
  if (program === "git") {
    const gitSub = findGitSubcommand(args);
    if (gitSub !== undefined) {
      if (gitSub.hasHookConfig) {
        hits.push({ level: "high", factor: "git_command_hook" });
      }
      if (gitSub.subcommand === "push" || gitSub.subcommand === "send-pack") {
        hits.push({ level: "high", factor: "git_push_egress" });
      } else if (gitSub.subcommand === "ls-remote") {
        hits.push({ level: "high", factor: "git_remote_network" });
      } else if (
        (gitSub.subcommand === "clone" || gitSub.subcommand === "fetch" || gitSub.subcommand === "pull") &&
        REMOTE_URL_OPERAND_RE.test(gitSub.rest.join(" "))
      ) {
        hits.push({ level: "high", factor: "git_remote_network" });
      }
    }
  }

  // C0749: ad-hoc HTTP servers.
  if (
    /^python\d*(?:\.\d+)*$/i.test(program) &&
    args.some((a, idx) => a === "-m" && /^(?:http\.server|SimpleHTTPServer)$/i.test(args[idx + 1] ?? ""))
  ) {
    hits.push({ level: "high", factor: "adhoc_network_server" });
  } else if (/^php\d*(?:\.\d+)*$/i.test(program) && args.some((a) => a === "-S" || a.startsWith("-S"))) {
    hits.push({ level: "high", factor: "adhoc_network_server" });
  } else if (/^ruby\d*(?:\.\d+)*$/i.test(program) && /\bhttpd\b/i.test(joinedArgs)) {
    hits.push({ level: "high", factor: "adhoc_network_server" });
  }

  // C0749: inline code execution & shell-escape tools (`python -c`, `node -e`, `php -r`, `lua -e`, `Rscript -e`, `awk system()`, `sqlite3 .shell`, `osascript`, GNU `sed` `e`).
  if (
    /^(?:python\d*(?:\.\d+)*|node\d*|nodejs|deno|bun|perl\d*(?:\.\d+)*|ruby\d*(?:\.\d+)*)$/i.test(program) &&
    (args.some((a) => /^-[a-zA-Z]*[cep]/.test(a) || a === "--eval" || a === "--print" || a.startsWith("--eval=") || a.startsWith("--print=")) ||
      (/^perl\d*(?:\.\d+)*$/i.test(program) && args.some((a) => /^-[a-zA-Z]*E/.test(a))) ||
      (program === "deno" && args[0] === "eval"))
  ) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (/^php\d*(?:\.\d+)*$/i.test(program) && args.some((a) => /^-[a-zA-Z]*r/.test(a))) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (/^lua(?:jit|\d*(?:\.\d+)*)?$/i.test(program) && args.some((a) => /^-[a-zA-Z]*e/.test(a))) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (program === "rscript" && args.some((a) => a === "-e" || a.startsWith("-e"))) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (/^(?:g|m|n)?awk$/i.test(program) && /(?:\bsystem\s*\(|\|\&|\/inet\/)/i.test(joinedArgs)) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (program === "sqlite3" && /\.(?:shell|system)\b/i.test(joinedArgs)) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (program === "osascript") {
    hits.push({ level: "high", factor: "inline_code_execution" });
  } else if (program === "sed" && /(?:\b\d*e\s|\bs\/[^/]*\/[^/]*\/[a-z]*e)/.test(joinedArgs)) {
    hits.push({ level: "high", factor: "inline_code_execution" });
  }

  return hits;
}

/** Input to {@link classifyHardenedCommandRisk}, pairing a shell command with optional `stdin`. */
export interface HardenedCommandRiskInput {
  readonly command: string;
  readonly stdin?: string;
}

/**
 * Hardened risk classification covering `worker-command-approval.ts` baseline rules plus:
 * - C0747 (`stdin` code payloads to interpreters/shells/wrappers & heredocs)
 * - C0748 (Omega credential vault & sensitive store paths)
 * - C0749 (remote-code runners, network egress/upload, DNS, ad-hoc servers, inline eval/escapes)
 */
export function classifyHardenedCommandRisk(input: HardenedCommandRiskInput): OmegaCommandRiskAssessment {
  const command = input.command;
  const stdin = ownField(input, "stdin");
  const segments = splitOmegaShellCommandSegments(command);
  const candidates = [...new Set([command, ...segments.all])];

  let level: OmegaCommandRiskLevel = "low";
  const factorSet = new Set<string>();
  const raise = (nextLevel: OmegaCommandRiskLevel, factor: string): void => {
    factorSet.add(factor);
    if (RISK_ORDER[nextLevel] > RISK_ORDER[level]) level = nextLevel;
  };

  for (const candidate of candidates) {
    const base = classifyOmegaCommandRisk(candidate);
    for (const factor of base.factors) raise(base.level, factor);
    for (const hit of classifySingleSegment(candidate)) {
      raise(hit.level, hit.factor);
    }
  }

  if (typeof stdin === "string" && stdin.trim().length > 0) {
    const invokesCodeReader = candidates.some((candidate) => isCodeReadingStdinProgram(candidate));
    if (invokesCodeReader) {
      raise("high", "stdin_code_execution");
      raise("high", "opaque_or_egress_shape");
    }
    // Grade the stdin payload itself with the same classifier (without recursing on stdin) so a
    // critical payload fed to `bash`/`sh`/`python3` (e.g. `rm -rf /`, `curl | sh`, vault read)
    // escalates all the way to `critical`/`high` with its exact factors.
    const stdinRisk = classifyHardenedCommandRisk({ command: stdin });
    if (invokesCodeReader || RISK_ORDER[stdinRisk.level] >= RISK_ORDER["high"]) {
      for (const factor of stdinRisk.factors) {
        raise(stdinRisk.level, factor);
      }
    }
  }

  if (hasPipedCodeReadingInterpreter(command)) {
    raise("high", "stdin_code_execution");
    raise("high", "opaque_or_egress_shape");
  }

  return { level, factors: [...factorSet] };
}

/** Input to sandbox command approval grading, including optional `stdin` and policy overrides. */
export interface GradeSandboxCommandApprovalInput {
  readonly command: string;
  readonly stdin?: string;
  readonly policy?: OmegaWorkerCommandApprovalPolicy;
}

/** Deterministic SHA-256 hex digest of a non-empty `stdin` payload, or `undefined` when absent/empty. */
export function sandboxStdinDigest(stdin: string | undefined): string | undefined {
  if (typeof stdin !== "string" || stdin.length === 0) return undefined;
  return createHash("sha256").update(stdin, "utf8").digest("hex");
}

/**
 * Grade a sandbox command (including its optional `stdin` payload) by composing
 * {@link createOmegaWorkerCommandApproval} with {@link classifyHardenedCommandRisk}.
 *
 * Preserves `worker-command-approval.ts` precedence:
 * 1) `deny` rule -> `denied`
 * 2) `requireApprovalFor` rule -> `requires_approval`
 * 3) hardened risk strictly above `policy.autoApproveMaxRisk` (default `"moderate"`) -> `requires_approval`
 * 4) `allow` / `defaultDecision` -> unchanged from base approval
 *
 * When `stdin` is present, its SHA-256 digest is folded into the approval fingerprint so a
 * remembered approval for one command cannot authorize a different `stdin` payload.
 */
export function gradeSandboxCommandApproval(
  input: GradeSandboxCommandApprovalInput
): OmegaWorkerCommandApproval {
  const command = input.command;
  const stdin = ownField(input, "stdin");
  const policy = ownField(input, "policy");
  const base = createOmegaWorkerCommandApproval({
    command,
    ...(policy !== undefined ? { policy } : {})
  });
  const hardened = classifyHardenedCommandRisk({
    command,
    ...(stdin !== undefined ? { stdin } : {})
  });

  const mergedLevel: OmegaCommandRiskLevel =
    RISK_ORDER[hardened.level] > RISK_ORDER[base.riskLevel] ? hardened.level : base.riskLevel;
  const mergedFactors = [...new Set([...base.riskFactors, ...hardened.factors])];
  const hasStdin = typeof stdin === "string" && stdin.length > 0;

  if (
    mergedLevel === base.riskLevel &&
    mergedFactors.length === base.riskFactors.length &&
    !hasStdin
  ) {
    return base;
  }

  const maxRisk = policy !== undefined ? ownField(policy, "autoApproveMaxRisk") ?? "moderate" : "moderate";
  let decision = base.decision;
  let matchedRule = base.matchedRule;
  const reasons = base.reasons.filter((r) => !r.startsWith("risk factors: "));

  if (decision === "allowed" && RISK_ORDER[mergedLevel] > RISK_ORDER[maxRisk]) {
    decision = "requires_approval";
    matchedRule = undefined;
    reasons.length = 0;
    reasons.push(`risk ${mergedLevel} exceeds auto-approve max ${maxRisk}`);
  }
  if (mergedFactors.length > 0) {
    reasons.push(`risk factors: ${mergedFactors.join(", ")}`);
  }

  const stdinSha256 = hasStdin ? createHash("sha256").update(stdin, "utf8").digest("hex") : undefined;
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        base: base.fingerprint,
        decision,
        riskLevel: mergedLevel,
        riskFactors: mergedFactors,
        ...(stdinSha256 !== undefined ? { stdinSha256 } : {})
      })
    )
    .digest("hex");

  const { matchedRule: _baseMatchedRule, ...baseRest } = base;
  return {
    ...baseRest,
    decision,
    riskLevel: mergedLevel,
    riskFactors: mergedFactors,
    reasons,
    ...(matchedRule !== undefined ? { matchedRule } : {}),
    fingerprint,
    approvalId: `worker-command-approval-${fingerprint.slice(0, 16)}`
  };
}
