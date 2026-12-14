import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadDurableSociety, readSocietyLedger } from "../runtime/society-persistence.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("durable society snapshot scaling", () => {
  it("trims redundant snapshot ledger while preserving all finished assignments/commitments and crash recovery across 400 items", () => {
    const root = mkdtempSync(path.join(tmpdir(), "omega-society-scale-"));
    roots.push(root);
    const ledgerPath = path.join(root, "society.jsonl");
    const snapshotPath = path.join(root, "society.json");

    const society = loadDurableSociety({ societyId: "scale-soc", ledgerPath, snapshotPath });
    society.scaleUp(100);

    const runBlock = (start: number, count: number): number => {
      const t0 = performance.now();
      for (let i = start; i < start + count; i += 1) {
        const workId = "w-" + i;
        const assignment = society.assign({ id: workId, kind: "task", description: "item " + i });
        society.acceptAssignment(assignment.workItem.id);
        society.startAssignment(assignment.workItem.id);
        society.completeAssignment(assignment.workItem.id);
      }
      return (performance.now() - t0) / (count * 4);
    };

    const msPerMove100 = runBlock(0, 100);
    const snapshotSize100 = statSync(snapshotPath).size;

    runBlock(100, 200);

    const msPerMove400 = runBlock(300, 100);
    const snapshotSize400 = statSync(snapshotPath).size;

    // Redundant snapshot ledger is trimmed to <= 64 entries (full ledger lives in NDJSON), while completed assignments are preserved.
    const rawSnapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as { ledger?: unknown[] };
    expect(rawSnapshot.ledger?.length ?? 0).toBeLessThanOrEqual(64);
    expect(snapshotSize400).toBeGreaterThan(snapshotSize100);
    // Per-move latency stays bounded.
    expect(msPerMove400).toBeLessThanOrEqual(Math.max(msPerMove100 * 5, msPerMove100 + 2.0));

    // Leave one open assignment and verify crash recovery restores live + completed state and full ledger.
    const open = society.assign({ id: "w-open", kind: "task", description: "still open" });
    society.acceptAssignment(open.workItem.id);

    const liveCommitments = society.listCommitments().map((c) => [c.receipt.id, c.status]);
    expect(liveCommitments.length).toBeGreaterThanOrEqual(400);

    const recovered = loadDurableSociety({ societyId: "scale-soc", ledgerPath, snapshotPath });
    expect(recovered.listMembers().length).toBe(100);
    expect(recovered.listCommitments().map((c) => [c.receipt.id, c.status])).toEqual(liveCommitments);
    const openAssignments = recovered.listAssignments({ status: "accepted" });
    expect(openAssignments.map((a) => a.workItem.id)).toEqual(["w-open"]);
    expect(recovered.listAssignments({ status: "completed" }).length).toBe(400);
    expect(recovered.getLedger().length).toBe(readSocietyLedger(ledgerPath).length);
  }, 60_000);
});
