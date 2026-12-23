/**
 * How Omega shows the command or address of an MCP server. The program, the names of its options and a value that is
 * known to be harmless are shown; every other value reads `[hidden]`, because no rule can tell each password from an
 * ordinary word. `omega mcp get <name>` prints the entry itself.
 */
import { isKeyMaterial, isSecretName, programName } from "./migrate/mcp-secrets.js";
import { ownField, regExpReplace, regExpTest } from "./own-fields.js";

export interface ShownMcpServer {
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly url?: string | undefined;
}

const HIDDEN = "[hidden]";
const SCRIPT = "[a script, not shown]";

const REFERENCE = /^\$\{(?:env:|input:|config:)?\w+\}$/u;
const SHELL = /^(?:sh|bash|zsh|dash|ash|ksh|fish|cmd|powershell|pwsh)$/u;
const SCRIPT_FLAG = /^(?:-[a-z]*c|\/[ck]|-command|-encodedcommand|-enc?)$/iu;
/** Programs whose first word is a package. */
const RUNS_PACKAGE = /^(?:npx|pnpx|bunx|uvx)$/u;
/** Programs that take a word such as `run` first, and what to run after it. */
const TAKES_VERB = /^(?:npm|pnpm|yarn|bun|deno|uv|pipx|docker|podman)$/u;
const VERB = /^(?:run|exec|dlx|x|tool|start|compose)$/u;
/** Programs whose first word is a script file. */
const RUNS_FILE = /^(?:node|bun|deno|tsx|ts-node|python[\d.]*|ruby|php|perl|uv)$/u;
/** Options of the programs above that take no value, so the next word is still theirs. */
const NO_VALUE =
  /^(?:-[yqitdA]|-it|--(?:yes|quiet|silent|rm|init|interactive|tty|detach|privileged|read-only|offline|prefer-offline|no-cache|isolated|allow-all))$/u;
const PACKAGE_OPTION = /^(?:-p|--(?:package|from|with))$/u;
const WRAPPER = /^(?:exec|sudo|env|command|nohup|time|cross-env)$/u;

const LONG_OPTION = /^(--?[A-Za-z][A-Za-z\d]*(?:[-_.][A-Za-z\d]+)*)(?:([=:])([\s\S]*))?$/u;
const SINGLE_DASH_NAME =
  /^-(?:port|host|url|jar|cp|classpath|config|file|dir|path|log|debug|verbose|version|help|stdio|transport|token|password|user|key|name)$/iu;
const PLAIN_WORD = /^[A-Za-z\d][\w.-]{0,40}$/u;
const PACKAGE =
  /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*(?:[/:][\w.-]+)*(?:@[\w.^~<>=*-]+|==[\w.]+)?$/iu;
const FILE_NAME = /\.(?:[cm]?[jt]s|py|rb|php|pl|sh|jar|json|ya?ml|toml|exe|cmd|bat|ps1)$/iu;
const PATH_START = /^(?:~|\.{1,2}|[A-Za-z]:)?[\\/]/u;
const PATH_PART = /^[\w.@+ ()-]*$/u;
/** Options whose value is a number, and those whose value is one of a few words, a machine or a product name. */
const AMOUNT =
  /^(?:port|timeout|limit|count|size|workers|threads|concurrency|retries|interval|max|min)$/u;
const CHOICE =
  /^(?:host|hostname|transport|level|format|region|model|project|package|language|locale)$/u;
const WORD = /^(?:stdio|sse|http|https|mcp|serve|server|start|run|exec|true|false|yes|no|on|off)$/u;
const URL_PART =
  /^(?:mcp|sse|api|rest|v\d+(?:\.\d+)?|messages?|https?|stream|streamable|rpc|jsonrpc|servers?|connect|public|health)?$/u;

/** `text`, an error about `server`, with its command and address as Omega shows them. */
export function shownMcpError(text: string, server: ShownMcpServer): string {
  let shown = text;
  for (const [part, asShown] of [
    [server.command, shownMcpCommand],
    [ownField(server, "url"), shownMcpUrl],
  ] as const) {
    if (part !== undefined && part !== "") shown = shown.split(part).join(asShown(part));
  }
  return shown;
}

/** The command line or address of `server` for a person: `npx -y some-server --token [hidden]`. */
export function shownMcpServer(server: ShownMcpServer): string {
  const url = ownField(server, "url");
  if (url !== undefined) return shownMcpUrl(url);
  const command = shownMcpCommand(server.command ?? "?");
  // A command that is a line of its own has said all that can be shown.
  const known = command.includes(HIDDEN) ? "" : programName(server.command ?? "");
  return [command, ...shownArgs(server.args ?? [], known)].join(" ");
}

/** The program of a command: all of a name or a path, and the first word of anything longer. */
export function shownMcpCommand(command: string): string {
  if (isPlainPath(command) || command === "?") return command;
  const [, name = "", rest = ""] = /^\s*([^\s=]+)([\s\S]*)$/u.exec(command) ?? [];
  if (/^=/u.test(rest) && isVariable(name)) return `${name}=${HIDDEN}`;
  return /^\s/u.test(rest) && isPlainPath(name) ? `${name} ${HIDDEN}` : HIDDEN;
}

/** An address: its host, the known parts of its path and the names of its query fields. */
export function shownMcpUrl(url: string): string {
  const [, scheme = "", authority = "", path = "", query = "", hash = ""] =
    /^([a-z][a-z\d+.-]*:\/\/)([^/?#\\\s]*)([^?#\\\s]*)(\?[^#\\\s]*)?(#[^\\\s]*)?$/iu.exec(url) ??
    [];
  if (scheme === "") return HIDDEN;
  const at = authority.lastIndexOf("@");
  const host = authority.slice(at + 1);
  const [, name = ""] =
    /^(\[[\da-f:.]+\]|[a-z\d](?:[a-z\d.-]*[a-z\d])?)(?::\d+)?$/iu.exec(host) ?? [];
  // A login can hold any character, also "/", "?" and "#": with an "@" behind the host, the host may be a part of it.
  const isLogin = (path + query + hash).includes("@");
  const isWholeHost = name === "localhost" || name.startsWith("[") || name.includes(".");
  if (
    name === "" ||
    isLogin ||
    (at < 0 && !isWholeHost) ||
    name.split(".").some((part) => isKeyMaterial(part))
  )
    return scheme + HIDDEN;
  const parts = path
    .split("/")
    .map((part) => (regExpTest(URL_PART, part) || regExpTest(REFERENCE, part) ? part : HIDDEN))
    .join("/");
  const fields = query
    .slice(1)
    .split("&")
    .map((field) => {
      const [, key = "", value = ""] = /^([a-z][\w.-]{0,30})=(.*)$/iu.exec(field) ?? [];
      if (key === "" || isKeyMaterial(key)) return HIDDEN;
      return `${key}=${regExpTest(REFERENCE, value) ? value : HIDDEN}`;
    });
  return (
    `${scheme}${at >= 0 ? `${HIDDEN}@` : ""}${host}${parts}` +
    (query.length > 1 ? `?${fields.join("&")}` : "") +
    (hash.length > 1 ? `#${HIDDEN}` : "")
  );
}

function shownArgs(args: readonly string[], first: string): string[] {
  let program = first;
  // What the next word without a dash is to the program: a word such as `run`, a package, a file, or nothing known.
  let next = expected(program);
  let option = "";
  const shown: string[] = [];
  for (const [index, arg] of args.entries()) {
    const name = option;
    option = "";
    if (regExpTest(SHELL, program) && regExpTest(SCRIPT_FLAG, arg)) {
      const script = args[index + 1] ?? "";
      // `cmd /c npx some-server`: the words of a command, not a script.
      if (program === "cmd" && isPlainPath(script)) {
        program = "";
        next = "program";
        shown.push(arg);
        continue;
      }
      return [...shown, arg, SCRIPT];
    }
    if (regExpTest(REFERENCE, arg)) {
      shown.push(arg);
      continue;
    }
    if (arg.startsWith("-") && arg !== "-" && !isSecretName(name)) {
      const text = arg === "--" ? arg : shownOption(arg, name);
      shown.push(text);
      const isWhole = text === arg && !/[=:]/u.test(arg);
      option = arg === "--" || !isWhole || (next !== "" && regExpTest(NO_VALUE, arg)) ? "" : arg;
      continue;
    }
    if (name !== "") {
      shown.push(shownValue(name, arg, next !== ""));
      continue;
    }
    const role = next;
    next = "";
    if (role === "program" && isPlainPath(arg)) {
      program = programName(arg);
      next = expected(program);
      shown.push(arg);
    } else if (role === "verb" && regExpTest(VERB, arg)) {
      next = arg === "tool" || arg === "compose" ? "verb" : "package";
      shown.push(arg);
    } else if ((role === "package" || role === "verb") && isPackage(arg)) {
      // `bun srv.ts` has no verb, and `docker login` is not one that runs something.
      shown.push(role === "package" || regExpTest(FILE_NAME, arg) ? arg : HIDDEN);
    } else if (role === "file" && (isPlainPath(arg) || isPackage(arg))) shown.push(arg);
    else if (role === "program" && /^\w+=/u.test(arg)) {
      next = role;
      shown.push(shownAssignment(arg));
    } else shown.push(shownValue("", arg, false));
  }
  return shown;
}

function expected(program: string): "" | "program" | "verb" | "package" | "file" {
  if (regExpTest(WRAPPER, program)) return "program";
  if (regExpTest(RUNS_PACKAGE, program)) return "package";
  if (regExpTest(TAKES_VERB, program)) return "verb";
  return regExpTest(RUNS_FILE, program) || regExpTest(SHELL, program) ? "file" : "";
}

/** An option with its name alone. `-pword` may be `-p` with a value, and so may a word with a dash after `-p`. */
function shownOption(arg: string, before: string): string {
  if (/^-[a-z]$/iu.test(before) && !/^-(?:[a-z]|-[a-z]+(?:-[a-z]+)*)$/u.test(arg)) return HIDDEN;
  // Two or three letters are options joined together, as in `-sSu`, unless the first may take a value: `-pab`.
  if (/^-(?:[A-Za-z]|(?![akpuw])[A-Za-z]{2,3})$/iu.test(arg) || regExpTest(SINGLE_DASH_NAME, arg))
    return arg;
  const [, name = "", sign = "", value = ""] = LONG_OPTION.exec(arg) ?? [];
  if (name.length > 40 || isKeyMaterial(regExpReplace(name, /^-+/u, ""), "name")) return HIDDEN;
  if (name.startsWith("--") || regExpTest(SINGLE_DASH_NAME, name))
    return sign === "" ? name : `${name}${sign}${shownValue(name, value, false)}`;
  return before === "" && /^-[A-Za-z]/u.test(arg) ? `${arg.slice(0, 2)}${HIDDEN}` : HIDDEN;
}

/** The value of `option`, or a word that belongs to no option when that is "". `isLaunch`: the option is a launcher's. */
function shownValue(option: string, value: string, isLaunch: boolean): string {
  if (regExpTest(REFERENCE, value)) return value;
  if (isSecretName(option)) return HIDDEN;
  if (/^[a-z][a-z\d+.-]*:\/\//iu.test(value))
    return /^-[^-u]$/u.test(option) ? HIDDEN : shownMcpUrl(value);
  if (isLaunch && regExpTest(PACKAGE_OPTION, option) && isPackage(value)) return value;
  if (isLaunch && option === "-m" && regExpTest(PLAIN_WORD, value)) return value;
  if (/^(?:-e|--env)$/u.test(option) || (option === "" && /^[A-Z]\w*=/u.test(value)))
    return shownAssignment(value);
  if (regExpTest(WORD, value) || value === "." || value === "..")
    return option.length === 2 ? HIDDEN : value;
  const words = regExpReplace(option, /([a-z\d])([A-Z])/gu, "$1-$2")
    .toLowerCase()
    .split(/[^a-z\d]+/u);
  const kind = words.at(-1) ?? "";
  if (regExpTest(AMOUNT, kind) && /^\d{1,9}(?:ms|s|m|h)?$/u.test(value)) return value;
  if (regExpTest(CHOICE, kind) && regExpTest(PLAIN_WORD, value) && !isKeyMaterial(value))
    return value;
  return option.length !== 2 && isFolder(value) ? value : HIDDEN;
}

/** `NAME=value`, with the value hidden, or the name alone. */
function shownAssignment(text: string): string {
  const [name = "", ...value] = text.split("=");
  if (!isVariable(name)) return HIDDEN;
  if (value.length === 0) return name;
  return regExpTest(REFERENCE, value.join("=")) ? text : `${name}=${HIDDEN}`;
}

function isVariable(name: string): boolean {
  return /^[A-Z][A-Z\d_]{0,60}$/u.test(name) && !isKeyMaterial(name);
}

function isPackage(text: string): boolean {
  return (
    regExpTest(PACKAGE, text) &&
    !text.split(/[/:@]/u).some((part) => isKeyMaterial(part, "package"))
  );
}

/** A path with a folder in it, and not `/word`, which may be a password. */
function isFolder(text: string): boolean {
  return (
    isPlainPath(text) &&
    regExpTest(PATH_START, text) &&
    (/[\\/][^\\/]+[\\/][^\\/]/u.test(text) ||
      regExpTest(FILE_NAME, text) ||
      /^\/(?:tmp|data|home|workspace)\/?$/u.test(text))
  );
}

/** A name or a path without anything that could belong to an argument. */
function isPlainPath(text: string): boolean {
  const known = regExpReplace(
    text,
    /(?<=[\\/])(?:Program Files(?: \(x86\))?|Application Support)(?=[\\/])/gu,
    "x",
  );
  if (known === "" || known.startsWith("-") || /\s/u.test(known)) return false;
  return known
    .split(/[\\/]/u)
    .every(
      (part, index) =>
        (regExpTest(PATH_PART, part) || (index === 0 && /^(?:~|[A-Za-z]:)$/u.test(part))) &&
        !isKeyMaterial(part, "name"),
    );
}
