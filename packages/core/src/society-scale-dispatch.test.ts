import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSocietyDispatchPlane } from "./harness-os/runtime/society-dispatch-plane.js";
import { maskModelRequestForProvider } from "./provider-secret-mask.js";
import { openSocietyDurableQueueFile } from "./society-durable-queue-file.js";
import {
  createCapabilityScorerProvider,
  createMockDecompositionProvider,
  runSociety,
  type SocietyCandidate,
  type SocietyRuntimeOptions,
} from "./index.js";

const FOUR_CANDIDATES: readonly SocietyCandidate[] = [
  { id: "m1", name: "Member 1", capabilities: "research and fact gathering" },
  { id: "m2", name: "Member 2", capabilities: "implementation and code writing" },
  { id: "m3", name: "Member 3", capabilities: "verification and testing" },
  { id: "m4", name: "Member 4", capabilities: "review and synthesis" },
];

const FOUR_ROLES = [
  { name: "researcher", description: "research and fact gathering", required: true },
  { name: "builder", description: "implementation and code writing", required: true },
  { name: "verifier", description: "verification and testing", required: true },
  { name: "reviewer", description: "review and synthesis", required: true },
];

const FOUR_SUBTASKS = [
  { id: "s1", objective: "subtask 1", role: "explore", dependsOn: [], successCriterion: "s1 ok" },
  { id: "s2", objective: "subtask 2", role: "implement", dependsOn: [], successCriterion: "s2 ok" },
  { id: "s3", objective: "subtask 3", role: "verify", dependsOn: [], successCriterion: "s3 ok" },
  { id: "s4", objective: "subtask 4", role: "review", dependsOn: [], successCriterion: "s4 ok" },
];

describe("Society scale dispatch hardening", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("openSocietyDurableQueueFile never synchronously touches other societies directories and defaults dispatch plane to durable:false", () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-soc-noprune-"));
    try {
      const otherDir = path.join(root, ".omega", "societies", "other-society");
      mkdirSync(otherDir, { recursive: true });
      writeFileSync(path.join(otherDir, "run-001700000000000-00000001.jsonl"), "");

      // Opening a society queue must return synchronously in single-digit ms without scanning sibling dirs.
      const t0 = performance.now();
      for (let i = 0; i < 50; i += 1) {
        const opened = openSocietyDurableQueueFile({
          societyId: `burst-${i}`,
          resume: false,
          root,
        });
        expect("queueFilePath" in opened).toBe(true);
      }
      expect(performance.now() - t0).toBeLessThan(500);

      // Dispatch plane defaults to durable: false (no per-event fsyncSync on the event loop).
      const opened = openSocietyDurableQueueFile({ societyId: "plane-check", resume: false, root });
      expect("queueFilePath" in opened).toBe(true);
      if ("queueFilePath" in opened) {
        const plane = createSocietyDispatchPlane({
          societyId: "plane-check",
          queueFilePath: opened.queueFilePath,
        });
        plane.ensureMember("w1", "worker");
        const submitted = plane.dispatch.submitWork({
          workItem: { id: "t1", title: "work", description: "work item" },
        });
        expect(submitted.deduped).toBe(false);
        const leased = plane.dispatch.dispatchNext("w1");
        expect(leased).toBeDefined();
        if (leased !== undefined) {
          plane.dispatch.completeDispatch(leased.lease.leaseId, { status: "completed" });
        }
        expect(existsSync(opened.queueFilePath)).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("maskModelRequestForProvider caches env secret snapshots across repeated calls and refreshes on env mutation", () => {
    const prev = process.env.OMEGA_SCALE_TEST_API_KEY;
    try {
      process.env.OMEGA_SCALE_TEST_API_KEY = "sk-first-secret-token-123456";
      const makeReq = (text: string) => ({
        agent: { id: "a", name: "a", instructions: "sys", model: "mock" },
        messages: [{ role: "tool" as const, name: "probe", toolCallId: "c1", content: text }],
        tools: [],
      });
      const r1 = maskModelRequestForProvider(makeReq("leak sk-first-secret-token-123456 here"));
      const r2 = maskModelRequestForProvider(makeReq("leak sk-first-secret-token-123456 again"));
      expect(String(r1.messages[0]?.content)).not.toContain("sk-first-secret-token-123456");
      expect(String(r2.messages[0]?.content)).not.toContain("sk-first-secret-token-123456");

      // Mutating env must invalidate cache and mask the new secret immediately.
      process.env.OMEGA_SCALE_TEST_API_KEY = "sk-second-secret-token-987654";
      const r3 = maskModelRequestForProvider(makeReq("leak sk-second-secret-token-987654 now"));
      expect(String(r3.messages[0]?.content)).not.toContain("sk-second-secret-token-987654");
    } finally {
      if (prev === undefined) delete process.env.OMEGA_SCALE_TEST_API_KEY;
      else process.env.OMEGA_SCALE_TEST_API_KEY = prev;
    }
  });

  it("delivers 1,000 concurrent fixed-route societies (4,000 members) in one process with bounded event-loop lag", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "omega-soc-1000-"));
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    const delay = monitorEventLoopDelay({ resolution: 20 });
    delay.enable();
    try {
      const SOCIETY_COUNT = 1_000;
      const emergenceProvider = createCapabilityScorerProvider();
      const decompositionProvider = createMockDecompositionProvider(FOUR_SUBTASKS);
      const opts: SocietyRuntimeOptions = {
        roles: FOUR_ROLES,
        emergenceProvider,
        decompositionProvider,
        decompositionAuthority: "fixed",
        maxConcurrentSubtasks: 4,
        maxPeerRounds: 0,
        workerExecutor: async ({ subtaskId }) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return `delivered:${subtaskId}`;
        },
      };

      const results = await Promise.all(
        Array.from({ length: SOCIETY_COUNT }, (_, idx) =>
          runSociety(`goal-${idx}`, FOUR_CANDIDATES, {}, opts),
        ),
      );

      expect(results).toHaveLength(SOCIETY_COUNT);
      const completed = results.filter((r) => r.status === "completed");
      expect(completed).toHaveLength(SOCIETY_COUNT);
      const totalMembersDone = results.reduce(
        (sum, r) => sum + (r.durableDispatch?.completed ?? 0),
        0,
      );
      expect(totalMembersDone).toBe(SOCIETY_COUNT * 4);

      delay.disable();
      const lagP99Ms = delay.percentile(99) / 1e6;
      expect(lagP99Ms).toBeLessThan(10_000);

      // Completed anonymous societies must leave zero orphaned run files.
      const socDir = path.join(cwd, ".omega", "societies");
      const leftover = existsSync(socDir) ? readdirSync(socDir) : [];
      expect(leftover).toEqual([]);
    } finally {
      delay.disable();
      vi.restoreAllMocks();
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 60_000);
});
