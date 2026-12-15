import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createGroundTruthContract,
  createGroundTruthReceipt,
  decidePromotion,
  type AgentWorkflow,
  type PromotionVerdict,
} from "@omega/core";
import {
  deriveRunRecord,
  STUDIO_COMPONENT_SCHEMAS,
  studioOpenApiDocument,
  validateStudioJsonSchema,
  withStudioToken,
} from "@omega/studio-protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioProject } from "../project/types.js";
import { startStudioServer, type StudioServerHandle } from "../server.js";
import { StudioDevStore } from "../store/dev-store.js";
import { readStudioVerdict, recordStudioVerdict } from "./verdicts.js";

const servers: StudioServerHandle[] = [];
const stores: StudioDevStore[] = [];
const roots: string[] = [];

afterEach(async () => {
  try {
    await Promise.all(servers.splice(0).map((s) => s.close()));
  } finally {
    for (const s of stores.splice(0)) s.close();
    for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  }
});

describe("promotion verdicts and run-record evidence.verdictId", () => {
  it("parses an old run record without verdictId unchanged and validates optional verdictId", () => {
    const oldRecord = deriveRunRecord(
      { id: "run-old", workflowId: "wf", status: "succeeded", createdAt: "2026-01-01T00:00:00Z" },
      [],
      { evidence: { state: "verified", reason: "passed checks" } },
    );
    expect(oldRecord.evidence).toEqual({ state: "verified", reason: "passed checks" });
    expect(
      validateStudioJsonSchema(
        STUDIO_COMPONENT_SCHEMAS.RunRecordV1,
        oldRecord,
        studioOpenApiDocument() as never,
      ),
    ).toEqual([]);

    const withVerdict = deriveRunRecord(
      {
        id: "run-cand",
        workflowId: "wf",
        status: "succeeded",
        createdAt: "2026-01-01T00:00:00Z",
        metadata: { verdictId: "verd_123" },
      },
      [],
      { evidence: { state: "verified", reason: "beat baseline" } },
    );
    expect(withVerdict.evidence).toEqual({
      state: "verified",
      reason: "beat baseline",
      verdictId: "verd_123",
    });
    expect(
      validateStudioJsonSchema(
        STUDIO_COMPONENT_SCHEMAS.RunRecordV1,
        withVerdict,
        studioOpenApiDocument() as never,
      ),
    ).toEqual([]);
  });

  it("writes an additive verdict on decidePromotion and serves GET /studio/v1/verdicts/{verdictId} with auth and 404 semantics", async () => {
    const contract = createGroundTruthContract({
      subjectKind: "release",
      requiredTrustTier: "strong",
      allowedOracleKinds: ["execution"],
    });
    const passing = createGroundTruthReceipt({
      subject: { kind: "release", id: "cand-1" },
      contract,
      verifier: { id: "eval-1", kind: "execution", trustTier: "strong", independent: true },
      checks: [{ id: "acc", status: "passed", assertions: ["accuracy >= 0.85"] }],
    });
    const promoted = decidePromotion({
      subject: { kind: "release", id: "cand-1" },
      producer: { id: "author-1" },
      receipts: [passing],
      contract,
      proofReceiptRefs: ["proof-store:cand-1"],
      verdict: {
        verdictId: "verd_promo_1",
        candidateRunId: "run_cand_1",
        baselineRunId: "run_base_1",
        metric: "accuracy",
        candidateScore: 0.91,
        baselineScore: 0.82,
        bar: 0.85,
        reason: "accuracy 0.91 exceeded baseline 0.82 and bar 0.85",
      },
    });
    expect(promoted.decision).toBe("promote");
    expect(promoted.verdict).toEqual({
      verdictId: "verd_promo_1",
      candidateRunId: "run_cand_1",
      baselineRunId: "run_base_1",
      metric: "accuracy",
      candidateScore: 0.91,
      baselineScore: 0.82,
      bar: 0.85,
      decision: "promoted",
      reason: "accuracy 0.91 exceeded baseline 0.82 and bar 0.85",
    });

    const weak = createGroundTruthReceipt({
      subject: { kind: "release", id: "cand-2" },
      verifier: { id: "weak-judge", kind: "execution", trustTier: "weak", independent: true },
      checks: [{ id: "acc", status: "failed", assertions: ["accuracy >= 0.85"] }],
    });
    const rejected = decidePromotion({
      subject: { kind: "release", id: "cand-2" },
      producer: { id: "author-1" },
      receipts: [weak],
      contract,
      verdict: {
        candidateRunId: "run_cand_2",
        baselineRunId: "run_base_1",
        metric: "accuracy",
        candidateScore: 0.72,
        baselineScore: 0.82,
        bar: 0.85,
        reason: "regressed below baseline",
      },
    });
    expect(rejected.decision).toBe("reject");
    expect(rejected.verdict?.decision).toBe("rejected");
    expect(rejected.verdict?.verdictId).toMatch(/^verd_/);

    const root = mkdtempSync(path.join(tmpdir(), "omega-verdicts-route-"));
    roots.push(root);
    const store = await StudioDevStore.open({ location: path.join(root, "studio.sqlite") });
    stores.push(store);
    const saved: PromotionVerdict = recordStudioVerdict(store, promoted.verdict!);
    expect(readStudioVerdict(store, saved.verdictId)).toEqual(saved);
    expect(readStudioVerdict(store, "verd_missing")).toBeUndefined();

    const wf: AgentWorkflow = {
      id: "echo",
      name: "Echo",
      entryNodeIds: ["input"],
      outputNodeId: "final",
      nodes: [
        { id: "input", kind: "input" },
        { id: "final", kind: "output" },
      ],
      edges: [{ id: "input-final", source: "input", target: "final" }],
    };
    const project: StudioProject = {
      name: "verdict-test",
      root,
      source: "manifest",
      secretValues: [],
      entries: [
        {
          id: "echo",
          kind: "workflow",
          label: "Echo",
          source: { module: "./echo.ts", export: "workflow" },
          body: { workflow: wf, agents: [], tools: [], fixture: { workflow: wf } },
        },
      ],
    };
    const token = randomBytes(32).toString("base64url");
    const server = await startStudioServer({ token, project, devStore: store });
    servers.push(server);

    const noAuth = await fetch(`${server.url}/studio/v1/verdicts/${saved.verdictId}`);
    expect(noAuth.status).toBe(401);

    const missing = await fetch(
      `${server.url}/studio/v1/verdicts/verd_missing`,
      withStudioToken(token),
    );
    expect(missing.status).toBe(404);

    const ok = await fetch(
      `${server.url}/studio/v1/verdicts/${saved.verdictId}`,
      withStudioToken(token),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual(saved);
  });
});
