import assert from "node:assert/strict";
import test from "node:test";
import { batchResultIdentity } from "./batch-drive.mjs";
import { tau2Task } from "./build-corpus-10k.mjs";
import {
  bindTau2OmegaSpecTasks,
  parseTau2OmegaRunArgs,
  selectTau2OmegaTasks,
  tau2OmegaBatchCommands,
  tau2OmegaUserModel,
} from "./tau2-omega-run.mjs";

test("parses the flags omega bench tau-plan --agent omega emits", () => {
  const options = parseTau2OmegaRunArgs([
    "--tau2-checkout", "research/repos/tau2-bench",
    "--agent-llm", "openai/gpt-5.5",
    "--user-llm", "openai/gpt-4.1",
    "--num-trials", "4",
    "--task-split-name", "base",
    "--task-ids", "a", "b",
    "--label", "omega-tau_telecom",
    "--", "--trust-directory",
  ]);
  assert.equal(options.agentLlm, "openai/gpt-5.5");
  assert.equal(options.userLlm, "openai/gpt-4.1");
  assert.equal(options.numTrials, 4);
  assert.deepEqual(options.taskIds, ["a", "b"]);
  assert.equal(options.label, "omega-tau_telecom");
  assert.deepEqual(options.extraOmegaArgs, ["--trust-directory"]);
});

test("refuses splits and flags the Omega route does not run", () => {
  assert.throws(() => parseTau2OmegaRunArgs(["--agent-llm", "m", "--user-llm", "u", "--task-split-name", "test"]), /telecom "base" split only/);
  assert.throws(() => parseTau2OmegaRunArgs(["--user-llm", "u"]), /--agent-llm is required/);
  assert.throws(() => parseTau2OmegaRunArgs(["--agent-llm", "m", "--user-llm", "u", "--seed", "1"]), /unknown option --seed/);
});

test("maps tau2 user-model names to the simulator's OpenAI model id", () => {
  assert.equal(tau2OmegaUserModel("openai/gpt-4.1"), "gpt-4.1");
  assert.equal(tau2OmegaUserModel("gpt-4.1"), "gpt-4.1");
  assert.throws(() => tau2OmegaUserModel("anthropic/claude"), /OpenAI models only/);
});

test("selects tasks by tau2 source id, then by count", () => {
  const tasks = ["x", "y", "z"].map((id) => ({ id: `tau2-telecom-${id}`, tau2: { sourceTaskId: id } }));
  assert.deepEqual(selectTau2OmegaTasks(tasks, { numTasks: 2 }).map((task) => task.tau2.sourceTaskId), ["x", "y"]);
  assert.deepEqual(selectTau2OmegaTasks(tasks, { taskIds: ["z", "x"] }).map((task) => task.tau2.sourceTaskId), ["z", "x"]);
  assert.throws(() => selectTau2OmegaTasks(tasks, { taskIds: ["missing"] }), /has no task missing/);
});

test("runs batch-drive once per trial with the Omega model", () => {
  const commands = tau2OmegaBatchCommands({ specPath: "/tmp/spec.json", label: "run", numTrials: 2, agentLlm: "m", extraOmegaArgs: ["--x"] });
  assert.equal(commands.length, 2);
  assert.match(commands[0][1], /batch-drive\.mjs$/);
  assert.deepEqual(commands[0].slice(2), ["/tmp/spec.json", "run-trial1", "--model", "m", "--x"]);
  assert.equal(commands[1][3], "run-trial2");
});

test("binds each spec task to the locked tau2 task set so batch-drive accepts it", () => {
  const source = { runtime: "tau2-native-runtime/v1", commit: "c".repeat(40), taskSplit: { name: "base" } };
  const row = {
    id: "synthetic-1",
    user_scenario: { instructions: { reason_for_call: "My phone has no service.", known_info: "Line 1" } },
    initial_state: null,
    evaluation_criteria: { actions: [] },
  };
  const task = tau2Task(row, ["base"], source);
  assert.throws(() => batchResultIdentity(task), /material evidence binding: missing-fingerprints/);
  const [bound] = bindTau2OmegaSpecTasks([task], "ab".repeat(32));
  assert.equal(bound.id, task.id);
  assert.equal(batchResultIdentity(bound).fingerprints.sourceCorpusSha256, "ab".repeat(32));
});
