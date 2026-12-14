#!/usr/bin/env node
// Runs tau2-bench telecom tasks with the Omega agent (not tau2's built-in `llm_agent`).
//
// This is the command `omega bench tau-plan --agent omega` plans. It needs a git checkout of
// omega (this file is not shipped in the npm package) and a source install of tau2-bench at
// TAU2_PINNED_COMMIT (`uv sync` inside the checkout). For each trial it writes a batch spec of
// the selected telecom tasks and hands it to batch-drive.mjs, which launches the Omega CLI
// against the tau2 bridge (tau2-bridge.mjs) with tau2's own environment, tools and evaluator.
//
// usage: node bench/harnesses/tui-real-simulation/pty-harness/tau2-omega-run.mjs
//          --agent-llm <omega model> --user-llm <openai model> [--tau2-checkout <path>]
//          [--num-trials N] [--task-split-name base] [--num-tasks N] [--task-ids <id...>]
//          [--label name] [--dry-run] [-- extra omega args...]
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { materialTaskEvidenceFingerprints } from "./corpus-task-fingerprint.mjs";

export const TAU2_OMEGA_RUN_DOMAIN = "telecom";
export const TAU2_OMEGA_RUN_SPLIT = "base";

const here = dirname(fileURLToPath(import.meta.url));

export function tau2OmegaRunUsage() {
  return [
    "usage: node bench/harnesses/tui-real-simulation/pty-harness/tau2-omega-run.mjs --agent-llm <omega model> --user-llm <openai model>",
    "         [--tau2-checkout <path>] [--num-trials N] [--task-split-name base] [--num-tasks N] [--task-ids <id...>]",
    "         [--label name] [--dry-run] [-- extra omega args...]",
  ].join("\n");
}

function positiveInt(value, flag) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${flag} must be a positive integer (got ${value})`);
  return parsed;
}

/** Parse the runner's flags. Pure: no file system or network access. */
export function parseTau2OmegaRunArgs(argv) {
  const separator = argv.indexOf("--");
  const own = separator >= 0 ? argv.slice(0, separator) : argv;
  const extraOmegaArgs = separator >= 0 ? argv.slice(separator + 1) : [];
  const options = { numTrials: 1, taskSplitName: TAU2_OMEGA_RUN_SPLIT, taskIds: [], dryRun: false, extraOmegaArgs };
  for (let index = 0; index < own.length; index += 1) {
    const arg = own[index];
    const next = () => {
      const value = own[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value\n${tau2OmegaRunUsage()}`);
      index += 1;
      return value;
    };
    if (arg === "--agent-llm") options.agentLlm = next();
    else if (arg === "--user-llm") options.userLlm = next();
    else if (arg === "--tau2-checkout") options.tau2Checkout = next();
    else if (arg === "--num-trials") options.numTrials = positiveInt(next(), arg);
    else if (arg === "--num-tasks") options.numTasks = positiveInt(next(), arg);
    else if (arg === "--task-split-name") options.taskSplitName = next();
    else if (arg === "--label") options.label = next();
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--task-ids") {
      while (own[index + 1] !== undefined && !own[index + 1].startsWith("--")) {
        options.taskIds.push(own[index + 1]);
        index += 1;
      }
      if (options.taskIds.length === 0) throw new Error(`--task-ids needs at least one tau2 task id\n${tau2OmegaRunUsage()}`);
    } else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`unknown option ${arg}\n${tau2OmegaRunUsage()}`);
  }
  if (options.help) return options;
  if (!options.agentLlm) throw new Error(`--agent-llm is required\n${tau2OmegaRunUsage()}`);
  if (!options.userLlm) throw new Error(`--user-llm is required\n${tau2OmegaRunUsage()}`);
  if (options.taskSplitName !== TAU2_OMEGA_RUN_SPLIT) {
    throw new Error(`the Omega tau2 route runs the pinned telecom "${TAU2_OMEGA_RUN_SPLIT}" split only (got --task-split-name ${options.taskSplitName})`);
  }
  return options;
}

/**
 * The tau2 user simulator behind the Omega route calls OpenAI models. tau2 names them `openai/<model>`
 * (LiteLLM style); the simulator wants the bare model id.
 */
export function tau2OmegaUserModel(userLlm) {
  const slash = userLlm.indexOf("/");
  if (slash < 0) return userLlm;
  const vendor = userLlm.slice(0, slash);
  if (vendor !== "openai") {
    throw new Error(`the Omega tau2 route's user simulator runs OpenAI models only; --user-llm ${userLlm} names ${vendor}`);
  }
  return userLlm.slice(slash + 1);
}

/** Pick the tasks for a run from the loaded split rows, by source task id and/or a leading count. */
export function selectTau2OmegaTasks(tasks, { taskIds = [], numTasks } = {}) {
  let selected = tasks;
  if (taskIds.length > 0) {
    const bySourceId = new Map(tasks.map((task) => [task.tau2.sourceTaskId, task]));
    const missing = taskIds.filter((id) => !bySourceId.has(id));
    if (missing.length > 0) throw new Error(`tau2 telecom ${TAU2_OMEGA_RUN_SPLIT} split has no task ${missing.join(", ")}`);
    selected = taskIds.map((id) => bySourceId.get(id));
  }
  if (numTasks !== undefined) selected = selected.slice(0, numTasks);
  return selected;
}

/**
 * batch-drive.mjs runs only spec tasks that carry a material evidence binding. Bind each selected task
 * to the source it came from: the locked tau2 telecom task set, whose SHA-256 (corpus-sources.lock.json)
 * loadTau2Tasks has already checked against the checkout.
 */
export function bindTau2OmegaSpecTasks(tasks, sourceCorpusSha256) {
  return tasks.map((task) => ({ ...task, fingerprints: materialTaskEvidenceFingerprints(task, sourceCorpusSha256) }));
}

/** One batch-drive.mjs invocation per trial; batch-drive runs each spec task once. */
export function tau2OmegaBatchCommands({ specPath, label, numTrials, agentLlm, extraOmegaArgs = [] }) {
  return Array.from({ length: numTrials }, (_, index) => [
    process.execPath,
    resolve(here, "batch-drive.mjs"),
    specPath,
    `${label}-trial${index + 1}`,
    "--model",
    agentLlm,
    ...extraOmegaArgs,
  ]);
}

async function main(argv) {
  const options = parseTau2OmegaRunArgs(argv);
  if (options.help) {
    console.log(tau2OmegaRunUsage());
    return 0;
  }
  const { resolveTau2Checkout, assertPinnedTau2Checkout } = await import("./tau2-bridge.mjs");
  const { loadTau2Tasks, tau2Task } = await import("./build-corpus-10k.mjs");
  const { readFileSync } = await import("node:fs");
  const checkout = resolveTau2Checkout(options.tau2Checkout);
  assertPinnedTau2Checkout(checkout);
  const lock = JSON.parse(readFileSync(resolve(here, "corpus-sources.lock.json"), "utf8"));
  const source = { ...lock.sources.tau2, checkout };
  const tasks = loadTau2Tasks("/", source).map(({ task, splitMembership }) => tau2Task(task, splitMembership, source));
  const selected = bindTau2OmegaSpecTasks(selectTau2OmegaTasks(tasks, options), source.taskSet.sha256);
  const label = options.label ?? `tau_omega_${TAU2_OMEGA_RUN_DOMAIN}`;
  const runRoot = resolve(process.env.TUI_SIM_RUN_DIR ?? resolve(process.cwd(), ".omega", "tau2-omega-runs"));
  mkdirSync(runRoot, { recursive: true });
  const specPath = resolve(runRoot, `${label}.spec.json`);
  writeFileSync(specPath, `${JSON.stringify(selected, null, 2)}\n`, { mode: 0o600 });
  const env = {
    ...process.env,
    TUI_SIM_TAU2_CHECKOUT: checkout,
    TUI_SIM_USER_MODEL: tau2OmegaUserModel(options.userLlm),
  };
  const commands = tau2OmegaBatchCommands({ specPath, label, ...options });
  console.log(`tau2 Omega route: agent Omega (${options.agentLlm}), user simulator ${env.TUI_SIM_USER_MODEL}, ${selected.length} telecom task(s), ${options.numTrials} trial(s)`);
  console.log(`spec: ${specPath}`);
  for (const command of commands) {
    console.log(`$ TUI_SIM_TAU2_CHECKOUT=${checkout} TUI_SIM_USER_MODEL=${env.TUI_SIM_USER_MODEL} ${command.join(" ")}`);
    if (options.dryRun) continue;
    const run = spawnSync(command[0], command.slice(1), { stdio: "inherit", env });
    if (run.status !== 0) return run.status ?? 1;
  }
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
