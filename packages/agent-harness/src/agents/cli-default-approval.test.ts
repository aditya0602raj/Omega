import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreateOmegaAgentOptions } from "./types.js";

const mocks = vi.hoisted(() => ({ create: vi.fn(), run: vi.fn(), stream: vi.fn(), close: vi.fn() }));
vi.mock("./create.js", () => ({ createOmegaAgent: mocks.create }));
import { OMEGA_AGENTS_HELP, runOmegaAgentsCli } from "./cli.js";

const denial = { id: "e1", traceId: "t", runId: "r", kind: "tool.approval.resolved", timestamp: "2026-12-14T00:00:00.000Z",
  data: { approvalId: "a1", toolName: "file_write", callId: "c1", approved: false, reason: "No approval for this request" } };
const approved = { ...denial, id: "e2", data: { ...denial.data, approvalId: "a2", callId: "c2", approved: true } };
const result = { status: "completed", output: "The write was denied.", persistence: "ephemeral", traceEvents: [denial] };
const base = ["run", "Create notes.md", "--model", "echo", "--workspace", "/fixture", "--ephemeral"];
const streams = [process.stdin, process.stdout, process.stderr] as const;
const saved = streams.map((stream) => Object.getOwnPropertyDescriptor(stream, "isTTY"));
let stdout: string, stderr: string, options: CreateOmegaAgentOptions;

function tty(value: boolean) {
  for (const stream of streams) Object.defineProperty(stream, "isTTY", { configurable: true, value });
}

beforeEach(() => {
  vi.resetAllMocks(); stdout = ""; stderr = ""; tty(false);
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { stderr += String(chunk); return true; });
  mocks.create.mockImplementation(async (input: CreateOmegaAgentOptions) => {
    options = input;
    return { run: mocks.run, stream: mocks.stream, close: mocks.close };
  });
  mocks.run.mockResolvedValue(result);
  mocks.stream.mockImplementation(async function* () { yield { type: "finish", result }; });
});
afterEach(() => {
  vi.restoreAllMocks();
  streams.forEach((stream, index) => {
    const descriptor = saved[index];
    if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
    else Reflect.deleteProperty(stream, "isTTY");
  });
});

it("summarizes default-deny refusals, names --approval prompt and exits 3 for a non-interactive run", async () => {
  expect(await runOmegaAgentsCli(base)).toBe(3);
  expect(options.approval).toBeUndefined();
  expect(stderr).toContain("omega-agents: completed\n");
  expect(stderr).toContain("omega-agents: 1 action was denied (default --approval deny); rerun in a terminal with --approval prompt to approve it.\n");
  expect(stdout).toBe("The write was denied.\n");
});

it("counts only refused approvals and reports a denied field in --json output", async () => {
  mocks.run.mockResolvedValue({ ...result, traceEvents: [denial, approved, { ...denial, id: "e3" }] });
  expect(await runOmegaAgentsCli([...base, "--json"])).toBe(3);
  expect(JSON.parse(stdout).denied).toBe(2);
  expect(stderr).toContain("2 actions were denied (default --approval deny); rerun in a terminal with --approval prompt to approve them.\n");
});

it("exits 3 for --stream runs whose final result had a default-deny refusal", async () => {
  expect(await runOmegaAgentsCli([...base, "--stream"])).toBe(3);
  expect(stderr).toContain("1 action was denied");
});

it("keeps exit 0 and output unchanged when nothing was denied", async () => {
  mocks.run.mockResolvedValue({ ...result, traceEvents: [approved] });
  expect(await runOmegaAgentsCli([...base, "--json"])).toBe(0);
  expect(JSON.parse(stdout)).not.toHaveProperty("denied");
  expect(stderr).not.toContain("denied");
});

it("keeps exit 0 with an explicit --approval deny but still prints the summary", async () => {
  expect(await runOmegaAgentsCli([...base, "--approval", "deny"])).toBe(0);
  expect(stderr).toContain("1 action was denied (--approval deny); rerun in a terminal with --approval prompt");
});

it("keeps the non-completed exit codes when actions were also denied", async () => {
  mocks.run.mockResolvedValue({ ...result, status: "failed" });
  expect(await runOmegaAgentsCli(base)).toBe(1);
});

it("defaults to prompt when stdin and stdout are a terminal", async () => {
  tty(true);
  mocks.run.mockResolvedValue({ ...result, traceEvents: [] });
  expect(await runOmegaAgentsCli(base)).toBe(0);
  expect(typeof options.approval).toBe("function");
});

it.each([[true, false], [false, true]])("defaults to deny unless both stdin (%s) and stdout (%s) are a terminal", async (input, output) => {
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: input });
  Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: output });
  expect(await runOmegaAgentsCli(base)).toBe(3);
  expect(options.approval).toBeUndefined();
});

it("documents the interactive default and exit code 3 in --help", () => {
  expect(OMEGA_AGENTS_HELP).toMatch(/--approval deny\|prompt\s+prompt asks for each write; default prompt when stdin and\s+stdout are a terminal, otherwise deny/);
  expect(OMEGA_AGENTS_HELP).toMatch(/3 completed but the default deny policy refused at least one action/);
});
