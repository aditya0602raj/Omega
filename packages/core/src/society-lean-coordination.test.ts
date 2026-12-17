import { describe, expect, it } from "vitest";
import {
  buildStructuredWaveMerge,
  compactRecalledMemory,
  compressDeltaHandoff,
  createSeenLineHashes,
  createSocietyCallBudget,
  deduplicateMeshInbox,
  deriveRosterRolesFromCandidates,
  shouldSkipRedundantIntegratorRewrite,
  shouldUseRosterDerivedRoles,
} from "./society-lean-coordination.js";

describe("society-lean-coordination", () => {
  it("preserves short non-redundant artifacts without adding a lazy reference", () => {
    const res = compressDeltaHandoff("Decided to use binary search for lookup.", {
      depId: "subtask-1",
      maxChars: 500,
    });
    expect(res.compressed).toBe(false);
    expect(res.lazyRef).toBeUndefined();
    expect(res.text).toBe("Decided to use binary search for lookup.");
  });

  it("compresses long artifacts with delta deduplication and appends a deterministic lazy artifact ref", () => {
    const goal = "Build a thread-safe LRU cache with O(1) get and put operations.";
    const seen = createSeenLineHashes(goal);
    const repeatedLine = "Build a thread-safe LRU cache with O(1) get and put operations.";
    const noise = Array.from(
      { length: 40 },
      (_, i) => `Background commentary line ${i} without actionable details.`,
    ).join("\n");
    const artifact = `${repeatedLine}\n${noise}\nDecision: Use a doubly linked list plus HashMap.\nResult: 100% tests verified.`;

    const res = compressDeltaHandoff(artifact, {
      depId: "subtask-2",
      maxChars: 350,
      seenLineHashes: seen,
    });
    expect(res.compressed).toBe(true);
    expect(res.lazyRef).toMatch(/^\[artifact-ref:subtask-2 chars=\d+ sha=[0-9a-f]{8}\]$/);
    expect(res.text).toContain("Decision: Use a doubly linked list plus HashMap.");
    expect(res.text).toContain("Result: 100% tests verified.");
    expect(res.text).not.toContain(repeatedLine);
    expect(res.text.length).toBeLessThan(artifact.length);
  });

  it("compacts recalled memory and deduplicates repeated mesh inbox lines", () => {
    const seen = createSeenLineHashes(
      "Key constraint: never leak private credentials across tenants.",
    );
    const recalled = [
      "Key constraint: never leak private credentials across tenants.",
      "Summary: agreed on $15 unit price with 10-day lead time.",
      "Extra filler ".repeat(120),
    ].join("\n");
    const compacted = compactRecalledMemory(recalled, seen, 240);
    expect(compacted).toContain("Summary: agreed on $15 unit price");
    expect(compacted).toContain("[artifact-ref:shared-memory");

    const deduped = deduplicateMeshInbox(
      [
        "[agent1 -> agent2]: Please review module A carefully before merging.",
        "[agent1 -> agent2]: Please review module A carefully before merging.",
        "[agent3 -> agent2]: Module B tests passed with 0 errors.",
      ].join("\n"),
    );
    expect(deduped.split("\n")).toHaveLength(2);
  });

  it("derives roles from roster only when >=2 candidates have distinct rich profiles", () => {
    expect(
      shouldUseRosterDerivedRoles([
        { id: "a", name: "Alice", capabilities: "writes code" },
        { id: "b", name: "Bob", capabilities: "reviews code" },
      ]),
    ).toBe(false);

    const richCandidates = [
      {
        id: "agent1",
        name: "agent1",
        capabilities:
          "Lead systems architect specializing in distributed consensus and protocol verification.",
      },
      {
        id: "agent2",
        name: "agent2",
        capabilities:
          "Senior Python developer focusing on clean modular implementation and edge-case testing.",
      },
    ];
    expect(shouldUseRosterDerivedRoles(richCandidates)).toBe(true);
    const roles = deriveRosterRolesFromCandidates(richCandidates);
    expect(roles.map((r) => r.name)).toEqual(["agent1", "agent2"]);
    expect(roles.every((r) => r.required === false)).toBe(true);
  });

  it("skips redundant integrator rewrites only when clean and concise", () => {
    const single = [
      { subtaskId: "s1", role: "impl", assignee: "agent1", state: "done", artifact: "Final code." },
    ];
    expect(shouldSkipRedundantIntegratorRewrite(single, 0, 0)).toBe(true);
    expect(shouldSkipRedundantIntegratorRewrite(single, 1, 0)).toBe(false);
    expect(shouldSkipRedundantIntegratorRewrite(single, 0, 1)).toBe(false);
    expect(buildStructuredWaveMerge(single)).toBe("Final code.");

    const twoShort = [
      { subtaskId: "s1", role: "a", assignee: "agent1", state: "done", artifact: "Part 1 output" },
      { subtaskId: "s2", role: "b", assignee: "agent2", state: "done", artifact: "Part 2 output" },
    ];
    expect(shouldSkipRedundantIntegratorRewrite(twoShort, 0, 0, 1000)).toBe(true);
    expect(buildStructuredWaveMerge(twoShort)).toContain("[agent1 | s1 (a)]");
    expect(buildStructuredWaveMerge(twoShort)).toContain("[agent2 | s2 (b)]");
  });

  it("enforces SocietyCallBudget bounds and rejects invalid limits", () => {
    expect(() => createSocietyCallBudget(0)).toThrow(RangeError);
    expect(() => createSocietyCallBudget(-2)).toThrow(RangeError);
    const budget = createSocietyCallBudget(3);
    expect(budget.remaining()).toBe(3);
    expect(budget.exhausted()).toBe(false);
    budget.record(2);
    expect(budget.used()).toBe(2);
    expect(budget.remaining()).toBe(1);
    budget.record();
    expect(budget.exhausted()).toBe(true);
    expect(budget.remaining()).toBe(0);
  });
});
