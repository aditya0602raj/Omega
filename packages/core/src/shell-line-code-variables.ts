/**
 * shell-line-code-variables.ts — whether a line gives a program that looks harmless the power to start or load something the line
 * does not show: `PATH=./x:$PATH git status`, `HOME=x git log`. A program that runs the folder's own code anyway (`node`, `npm`,
 * `make`, `./x`) gains nothing by a variable, so it is not judged here.
 */
import { regExpTest } from "./own-fields.js";
import { parseShellEvents, type ShellEvent } from "./shell-line-commands.js";
import {
  lexShellLine,
  type ShellPart,
  type ShellToken,
  type ShellWord,
} from "./shell-line-lexer.js";
import { assignmentTargets, collectFunctionNames } from "./shell-line-variables.js";
import {
  COMMAND_WRAPPERS,
  isShellProgram,
  scanShellInvocation,
  shellProgramName,
} from "./shell-line-wrappers.js";

/** How `$PATH` and any other expansion stand in the text of a word: neither can be written in a line. */
const KEPT_PATH = "\0";
const UNKNOWN = "\u0001";

/** Programs that start nothing by themselves. */
const PLAIN_PROGRAM =
  /^(?:awk|basename|cat|chmod|column|comm|cp|curl|cut|date|df|diff|dirname|du|e?grep|fd|fgrep|file|find|head|id|jq|ln|ls|mkdir|mv|od|paste|printenv|ps|readlink|realpath|rg|rm|rmdir|sed|seq|sleep|sort|stat|tail|tar|tee|touch|tr|tree|uname|uniq|unzip|wc|wget|which|whoami|xxd|yq|zip)$/;
/** Programs that look up in variables what to start or load: a pager, an editor, a file of settings. */
const STEERED_PROGRAM =
  /^(?:aws|az|bat|crontab|delta|docker|gcloud|gh|git|helm|hg|journalctl|kubectl|less|man|more|mysql|psql|ssh|svn|systemctl)$/;

/** The folders of programs that a system or its package manager owns. */
const SYSTEM_FOLDER = String.raw`(?:(?:/usr(?:/local)?|/opt/homebrew)?/s?bin|/snap/bin)`;
/** For which programs a line's variables decide what starts: a sum of the numbers below. */
type Reach = number;
const PLAIN = 1;
const STEERED = 2;
const PYTHON = 4;
const REACHES: readonly (readonly [Reach, RegExp])[] = [
  [PLAIN, PLAIN_PROGRAM],
  [STEERED, STEERED_PROGRAM],
  [PYTHON, /^(?:aws|az|gcloud)$/],
];
interface CodeVariables {
  readonly names: RegExp;
  readonly reach: Reach;
  /** Values that start nothing. */
  readonly harmless?: RegExp;
}
const CODE_VARIABLES: readonly CodeVariables[] = [
  {
    names: /^PATH$/,
    harmless: new RegExp(
      `^(?:${SYSTEM_FOLDER}|${KEPT_PATH})(?::(?:${SYSTEM_FOLDER}|${KEPT_PATH}))*$`,
    ),
    reach: PLAIN | STEERED,
  },
  {
    names: /^(?:LD_.*|DYLD_.*|GCONV_PATH|BASH_ENV|BASH_FUNC_.*|EXECIGNORE)$/,
    reach: PLAIN | STEERED,
  },
  { names: /^(?:HOME|XDG_CONFIG_(?:HOME|DIRS))$/, reach: STEERED },
  { names: /^SHELL$/, reach: STEERED, harmless: /^(?:\/usr)?\/bin\/\w+$/ },
  {
    names: /^GIT_(?:DIR|COMMON_DIR|EXEC_PATH|TEMPLATE_DIR|CONFIG\w*)$/,
    reach: STEERED,
    harmless: /^(?:1|\/dev\/null)$/,
  },
  {
    names:
      /^(?:(?:\w+_)?(?:PAGER|EDITOR)|MANPAGER|VISUAL|FCEDIT|GIT_(?:SSH|SSH_COMMAND|EXTERNAL_DIFF|PROXY_COMMAND)|(?:GIT|SSH)_ASKPASS)$/,
    reach: STEERED,
    harmless: /^(?:cat|less|more|vim?|nano|true|false|:)?$/,
  },
  { names: /^LESS$/, reach: STEERED, harmless: /^-?[FKMQRSXciqs]*$/ },
  { names: /^(?:LESSOPEN|LESSCLOSE|LESSKEY\w*|LESSEDIT|MANOPT)$/, reach: STEERED, harmless: /^$/ },
  { names: /^(?:\w+_)?BROWSER$/, reach: STEERED, harmless: /^[\w:-]*$/ },
  { names: /^PYTHON(?:PATH|HOME|USERBASE|PYCACHEPREFIX)$/, reach: PYTHON },
];
const SETS = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?(\+?)=(.*)$/s;
const EXEC_ACTION = /^-(?:exec|ok)(?:dir)?$/;
/** `env -S TEXT`: `env` splits the text into words itself. */
const SPLIT_OPTION = /^(?:-\w*S|--split-string=?)(.*)$/s;
/** Shells inside shells (`bash -c`, `$(…)`) read before the rest counts as unknown. */
const MAX_DEPTH = 8;

const joined = (reaches: readonly Reach[]): Reach => reaches.reduce((all, reach) => all | reach, 0);

/** How far a variable reaches that is set to `value`, or to something unknown. */
function reachOf(name: string, value?: string): Reach {
  const variable = CODE_VARIABLES.find(({ names }) => regExpTest(names, name));
  const isHarmless =
    value !== undefined && variable?.harmless !== undefined && regExpTest(variable.harmless, value);
  return variable === undefined || isHarmless ? 0 : variable.reach;
}

/** How far a word reaches when it is a setting (`NAME=value`); undefined when it is none. */
function settingReach(text: string): Reach | undefined {
  const [, name, plus, value] = SETS.exec(text) ?? [];
  if (name === undefined) return undefined;
  return reachOf(name, plus === "+" && name === "PATH" ? `${KEPT_PATH}${value}` : value);
}

const textOf = (word: ShellWord): string =>
  word.parts
    .map((part) =>
      part.kind === "text"
        ? part.text
        : part.kind === "param" && part.name === "PATH"
          ? KEPT_PATH
          : UNKNOWN,
    )
    .join("");

const IN_SYSTEM_FOLDER = new RegExp(`^(?:${SYSTEM_FOLDER}/)?[^/]+$`);
/** The name of a program the system has; a path of another folder stays as it is, for it names what it starts. */
const programName = (word: string): string =>
  IN_SYSTEM_FOLDER.test(word) ? shellProgramName(word) : word;

const bodiesOf = (part: ShellPart): readonly (readonly ShellToken[])[] =>
  part.kind === "command-sub" || part.kind === "process-sub"
    ? [part.body]
    : part.kind === "arith" || part.kind === "complex-param"
      ? part.nested
      : [];

type ShellCommand = Extract<ShellEvent, { kind: "command" }>;
const prefixReach = (event: ShellCommand): Reach =>
  joined(event.assignments.map((word) => settingReach(textOf(word)) ?? 0));

/** How far the settings reach that an event leaves for the commands after it. */
function lastingReach(event: ShellEvent, functions: ReadonlySet<string>, depth = 0): Reach {
  if (event.kind === "for") return reachOf(event.name);
  if (event.kind !== "command") return 0;
  const words = event.words.map(textOf);
  while (words[0] === "command" || words[0] === "builtin") words.shift();
  // A setting before a function's name counts for the commands in the function.
  if (event.words.length === 0 || functions.has(words[0] ?? "")) return prefixReach(event);
  if (words[0] === "eval")
    return depth > MAX_DEPTH
      ? PLAIN | STEERED
      : joined(
          parseShellEvents(lexShellLine(words.slice(1).join(" ")).tokens).map((each) =>
            lastingReach(each, functions, depth + 1),
          ),
        );
  const { targets, aliases } = assignmentTargets({ ...event, assignments: [] }, false);
  // Without another variable a program starts as usual; without `PATH` the shell looks in the folder it is in.
  const removes = words.includes("unset");
  return joined([
    ...targets
      .filter(({ name }) => !removes || name === "PATH")
      .map(({ name, word }) =>
        word === undefined ? reachOf(name) : (settingReach(textOf(word)) ?? 0),
      ),
    ...aliases.map((name) => reachOf(name)),
  ]);
}

/** Whether `line` starts a program that looks harmless with a variable that makes it start or load something else. */
export function hidesStartedCode(line: string): boolean {
  return readsLine(line, 0, 0);
}

/** `given`: how far the variables reach that the shell which runs the line has. */
function readsLine(line: string, given: Reach, depth: number): boolean {
  return (
    depth > MAX_DEPTH ||
    readsTokens(lexShellLine(line).tokens, given, depth, collectFunctionNames(line))
  );
}

function readsTokens(
  tokens: readonly ShellToken[],
  given: Reach,
  depth: number,
  functions: ReadonlySet<string>,
): boolean {
  if (depth > MAX_DEPTH) return true;
  const events = parseShellEvents(tokens);
  const left = events.map((event) => lastingReach(event, functions));
  // A loop runs its first command again after its last, and a function when it is called: there, every setting of the line counts.
  const all = joined([given, ...left]);
  let lasting = given;
  return events.some((event, index) => {
    const reach = functions.size > 0 || (event.kind === "command" && event.inLoop) ? all : lasting;
    lasting = joined([lasting, left[index]!]);
    if (event.kind === "arith")
      return event.nested.some((body) => readsTokens(body, reach, depth + 1, functions));
    const words = [...(event.words ?? []), ...(event.kind === "command" ? event.assignments : [])];
    const parts = words
      .flatMap((word) => word.parts)
      .concat(
        event.kind === "command"
          ? event.redirects.flatMap(({ heredoc, target }) => heredoc ?? target?.parts ?? [])
          : [],
      );
    return (
      parts.flatMap(bodiesOf).some((body) => readsTokens(body, reach, depth + 1, functions)) ||
      (event.kind === "command" &&
        startsHiddenCode(event.words.map(textOf), joined([reach, prefixReach(event)]), depth))
    );
  });
}

/** Whether a command starts such a program, itself or through programs that start another (`env`, `timeout 5`, `find -exec`). */
function startsHiddenCode(words: readonly string[], given: Reach, depth: number): boolean {
  let reach = given;
  let wrapper = "";
  let starts = true; // the next word that is no option or setting is a program
  for (const [index, word] of words.entries()) {
    if (!starts) {
      starts = regExpTest(EXEC_ACTION, word);
      continue;
    }
    const split = wrapper === "env" ? SPLIT_OPTION.exec(word) : null;
    if (split !== null)
      return readsLine(["env", split[1], ...words.slice(index + 1)].join(" "), reach, depth + 1);
    if (wrapper === "command" && /^-\w*[vV]/.test(word)) return false; // it prints where a program is
    const set = index === 0 ? undefined : settingReach(word);
    if (set !== undefined) reach = joined([reach, set]);
    if (set !== undefined || (index > 0 && /^(?:-|\d)/.test(word))) continue;
    const name = programName(word);
    const wraps = Object.hasOwn(COMMAND_WRAPPERS, name);
    if (REACHES.some(([one, programs]) => (reach & one) !== 0 && regExpTest(programs, name)))
      return true;
    if (wraps && index === words.length - 1) return (reach & PLAIN) !== 0;
    if (name === "eval") return readsLine(words.slice(index + 1).join(" "), reach, depth + 1);
    if (isShellProgram(name)) {
      const { inlineCommand, command } = scanShellInvocation(words, index + 1);
      const script = inlineCommand ?? (command === undefined ? undefined : words[command]);
      return script !== undefined && readsLine(script, reach, depth + 1);
    }
    if (wraps) wrapper = name;
    // What follows an option may be its value (`nice -n 5`, `env -u NAME`): the word after it is looked at too.
    starts = wraps || words[index - 1]?.startsWith("-") === true;
  }
  return false;
}
