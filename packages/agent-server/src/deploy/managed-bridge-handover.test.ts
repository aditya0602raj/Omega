// A bridge project's revisions cannot share its /data directory, so a managed redeploy hands over in sequence: the live
// revision is drained and stopped before the candidate starts, and serves again when the candidate fails to start.
// A deploy that must never stop a live revision in place (refuseInPlaceReplace) is refused before anything is stopped.
// Deterministic Docker/control simulation (harness from managed-identical-repeat.test.ts).
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deployLocalDocker, type LocalDockerDeployOptions } from "./local-docker.js";
import type { DockerCallOptions, DockerRunner } from "./docker-runner.js";
import { RUNTIME_CONTRACT_LABEL, RUNTIME_IMAGE_LABEL } from "./dockerfile.js";
import { LocalDeployError, readLocalRecord } from "./local-record.js";
import { waitForHealth } from "./health-wait.js";
import { controlExecFake } from "./testing/control-exec-fake.js";
import { loopbackGateFake } from "./testing/loopback-gate-fake.js";

vi.mock("./health-wait.js", () => ({ waitForHealth: vi.fn(async () => ({ status: "ok" })) }));
vi.mock("./local-images.js", () => ({
  buildProjectImage: vi.fn(async () => undefined), ensureDependencyImage: vi.fn(), projectBuildArgs: vi.fn(),
  readImageSbom: vi.fn(async () => ({ file: "/fixture/sbom.json", sha256: "a".repeat(64), runtimePackages: 1, projectPackages: 0 }))
}));
vi.mock("./local-docker-ops.js", async (original) => ({
  ...await original<typeof import("./local-docker-ops.js")>(),
  assertLocalNamespaceOwner: vi.fn(async () => "fixture-owner"), existingRevisions: vi.fn(async () => []),
  pruneUntaggedImages: vi.fn(async () => undefined)
}));
const NAME = "fixture", OLD = "omega-deploy-fixture-r1";
const SCRATCH = fileURLToPath(new URL("../../.omega", import.meta.url));
let root: string;
let control: ReturnType<typeof controlExecFake>;
let docker: DockerRunner;
let calls: string[][];
let containers: Map<string, { id: string; running: boolean; args: readonly string[]; options: DockerCallOptions }>;
let contract: string;
let serial: number;
let failRun: boolean;
let leftoverVolume: boolean;
let lines: string[];
const ok = { code: 0, stdout: "", stderr: "" };
const generation = () => readLocalRecord(root, NAME)?.managed?.receipt.committedAdmissionGeneration ?? 0;
// What omega deploy --local-docker passes by default on this train (managed; --unmanaged opts out).
const managedDeploy = (port = 18451, extra: Partial<LocalDockerDeployOptions> = {}) => deployLocalDocker({ projectPath: root, name: NAME, port, docker, log: (line) => lines.push(line),
  managedRevision: { expectedAdmissionGeneration: generation() }, ...extra });
const unmanagedDeploy = (port = 18451, extra: Partial<LocalDockerDeployOptions> = {}) => deployLocalDocker({ projectPath: root, name: NAME, port, docker, log: (line) => lines.push(line), ...extra });
const runLabels = (args: readonly string[]) => Object.fromEntries(args.flatMap((arg, index) => {
  if (arg !== "--label") return [];
  const label = args[index + 1]!, at = label.indexOf("=");
  return at < 0 ? [] : [[label.slice(0, at), label.slice(at + 1)]];
}));
const runs = () => calls.filter(args => args[0] === "run" && args.includes("--detach"));
beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(waitForHealth).mockReset().mockResolvedValue({ status: "ok" } as never);
  failRun = false; leftoverVolume = false; lines = [];
  await mkdir(SCRATCH, { recursive: true });
  root = await mkdtemp(path.join(SCRATCH, "managed-bridge-handover-"));
  await cp(fileURLToPath(new URL("../../fixtures/serve-fixture", import.meta.url)), root, { recursive: true });
  await writeFile(path.join(root, "omega.studio.json"), JSON.stringify({ name: "fixture", entries: [], bridge: {
    image: `registry.example.invalid/team/agent@sha256:${"0".repeat(64)}`, command: ["/opt/container-go/bridge"] } }));
  control = controlExecFake(); calls = []; containers = new Map(); contract = "7"; serial = 0;
  docker = async (args, options) => {
    calls.push([...args]);
    if (args[0] === "exec") {
      // A container that exited refuses exec, as Docker does.
      const target = [...containers.values()].find((item) => args.includes(item.id));
      if (target !== undefined && !target.running) return { code: 1, stdout: "", stderr: `Error response from daemon: container ${target.id} is not running` };
      return control.exec(args, options);
    }
    if (args[0] === "image" && args[1] === "inspect") return { ...ok, stdout: JSON.stringify([{ Id: "runtime", Config: {
      Labels: { [RUNTIME_IMAGE_LABEL]: "serve", [RUNTIME_CONTRACT_LABEL]: contract }, Env: ["NODE_VERSION=22.23.3"]
    } }]) };
    if (args[0] === "volume" && args[1] === "ls") return { ...ok, stdout: leftoverVolume ? "omega-deploy-fixture-data\n" : "" };
    if (args[0] === "run" && args.includes("--detach")) {
      if (failRun) { failRun = false; return { code: 1, stdout: "", stderr: "candidate run failed" }; }
      const id = (++serial).toString(16).padStart(64, "0");
      const runOptions = { ...options };
      containers.set(args[args.indexOf("--name") + 1]!, { id, running: true, args, options: runOptions });
      control.started(args, id, runOptions);
      return { ...ok, stdout: id };
    }
    const found = [...containers].find(([name, item]) => name === args.at(-1) || item.id === args.at(-1));
    if (args[0] === "container" && args[1] === "inspect") {
      if (!found) return { code: 1, stdout: "", stderr: "No such container" };
      const format = args[args.indexOf("--format") + 1]!;
      if (format === "{{json .State}}") return { ...ok, stdout: JSON.stringify(found[1].running
        ? { Status: "running", Running: true, ExitCode: 0, FinishedAt: "0001-01-01T00:00:00Z" }
        : { Status: "exited", Running: false, ExitCode: 1, FinishedAt: "2026-12-14T00:00:00Z" }) };
      if (format === "{{json .Config.Env}}") return { ...ok, stdout: JSON.stringify(["GREETING=original", "OMEGA_SERVE_TOKEN=sha256:fixture-digest"]) };
      // Docker reports the labels the container was run with, so the record-named live container is this deployment's own.
      return { ...ok, stdout: format.includes(".Id") ? JSON.stringify({ id: found[1].id, labels: runLabels(found[1].args) }) : String(found[1].running) };
    }
    if (args[0] === "stop" && found) found[1].running = false;
    if (args[0] === "start" && found) { found[1].running = true; control.started(found[1].args, found[1].id, found[1].options); }
    if (args[0] === "rm" && found) containers.delete(found[0]);
    return ok;
  };
  docker = loopbackGateFake(docker);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ entries: [{ id: "greet", status: "ready", loadError: null }] }));
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

const NEW = "omega-deploy-fixture-r2";
const callIndex = (match: (args: readonly string[]) => boolean) => calls.findIndex(match);

describe("managed redeploy of a bridge project", () => {
  it("stops the live revision before the candidate starts, behind no front, with frontCutover set", async () => {
    const first = await managedDeploy(18451, { env: { GREETING: "one" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } });
    expect(first.revision).toBe(1);
    calls.length = 0;
    const second = await managedDeploy(18451, { env: { GREETING: "two" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } });
    expect(second.revision).toBe(2);
    expect(readLocalRecord(root, NAME)?.current).toBe(2);
    const stopOld = callIndex((args) => args[0] === "stop" && args.at(-1) === OLD);
    const runNew = callIndex((args) => args[0] === "run" && args.includes("--detach") && args[args.indexOf("--name") + 1] === NEW);
    expect(stopOld).toBeGreaterThanOrEqual(0);
    expect(runNew).toBeGreaterThan(stopOld);
    // The candidate takes the deployment's own port: no front is started for a bridge project.
    expect(runs().map((args) => args[args.indexOf("--name") + 1])).toEqual([NEW]);
    expect(runs()[0]!.some((arg) => arg.startsWith("127.0.0.1:18451:"))).toBe(true);
  });

  it("serves the prior revision again when the candidate fails to start", async () => {
    await managedDeploy(18451, { env: { GREETING: "one" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } });
    const before = readLocalRecord(root, NAME);
    failRun = true;
    calls.length = 0;
    await expect(managedDeploy(18451, { env: { GREETING: "two" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } }))
      .rejects.toThrow("Revision 1 is serving again");
    const stopOld = callIndex((args) => args[0] === "stop" && args.at(-1) === OLD);
    const runNew = callIndex((args) => args[0] === "run" && args.includes("--detach") && args[args.indexOf("--name") + 1] === NEW);
    expect(stopOld).toBeGreaterThanOrEqual(0);
    expect(runNew).toBeGreaterThan(stopOld);
    // Revision 1 boots again under its own name, on the deployment's port, after the candidate failed.
    const restart = calls.findIndex((args, index) => index > runNew && args[0] === "run" && args.includes("--detach") && args[args.indexOf("--name") + 1] === OLD);
    expect(restart).toBeGreaterThan(runNew);
    expect(calls[restart]!.some((arg) => arg.startsWith("127.0.0.1:18451:"))).toBe(true);
    expect(containers.get(OLD)?.running).toBe(true);
    expect(readLocalRecord(root, NAME)?.current).toBe(before?.current);
  });

  it("serves the prior revision again when the candidate exits without becoming ready", async () => {
    await managedDeploy(18451, { env: { GREETING: "one" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } });
    const before = readLocalRecord(root, NAME);
    vi.mocked(waitForHealth).mockImplementation(async (_base, options = {}) => {
      if (options.revision === 2) {
        const candidate = containers.get(NEW);
        if (candidate !== undefined) candidate.running = false;
        throw new Error("revision 2 exited before it was healthy");
      }
      return { status: "ok" } as never;
    });
    calls.length = 0;
    await expect(managedDeploy(18451, { env: { GREETING: "two" }, managedRevision: { expectedAdmissionGeneration: generation(), frontCutover: true } }))
      .rejects.toThrow("Revision 1 is serving again");
    const stopOld = callIndex((args) => args[0] === "stop" && args.at(-1) === OLD);
    const runNew = callIndex((args) => args[0] === "run" && args.includes("--detach") && args[args.indexOf("--name") + 1] === NEW);
    expect(stopOld).toBeGreaterThanOrEqual(0);
    expect(runNew).toBeGreaterThan(stopOld);
    expect(containers.get(OLD)?.running).toBe(true);
    expect(readLocalRecord(root, NAME)?.current).toBe(before?.current);
  });

  it("is refused before anything stops when the deploy refuses an in-place replace", async () => {
    await managedDeploy(18451, { env: { GREETING: "one" } });
    const before = readLocalRecord(root, NAME);
    calls.length = 0;
    const refused = managedDeploy(18451, { env: { GREETING: "two" }, managedRevision: { expectedAdmissionGeneration: generation(), refuseInPlaceReplace: true } });
    await expect(refused).rejects.toThrow(LocalDeployError);
    await expect(refused).rejects.toThrow("is a bridge project: its revisions cannot share their data directory, so revision 1 would have to stop before the new one starts");
    expect(calls.filter((args) => args[0] === "stop" || args[0] === "rm" || (args[0] === "run" && args.includes("--detach")))).toEqual([]);
    expect(containers.get(OLD)?.running).toBe(true);
    expect(readLocalRecord(root, NAME)).toEqual(before);
  });

  it("control: an identical repeat with refuseInPlaceReplace is still a no-op, not a refusal", async () => {
    const first = await managedDeploy(18451, { env: { GREETING: "one" } });
    const repeat = await managedDeploy(18451, { env: { GREETING: "one" }, managedRevision: { expectedAdmissionGeneration: generation(), refuseInPlaceReplace: true } });
    expect(repeat).toMatchObject({ revision: 1, container: first.container });
  });
});
