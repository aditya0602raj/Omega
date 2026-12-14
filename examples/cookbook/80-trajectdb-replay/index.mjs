// Cookbook 80: TrajectDB trajectory recording, hash-chain inspection, step-t fork replay & eval compilation.
// Keyless and deterministic: run with `node examples/cookbook/80-trajectdb-replay/index.mjs`.
import {
  TRAJECTDB_EVAL_CASE_VERSION,
  TRAJECTDB_SCHEMA_VERSION,
  createTrajectDB
} from "@omega/core";
import { isMain } from "../_shared/fixtures.mjs";

export async function runTrajectDBReplayDemo() {
  const db = createTrajectDB({ maxTrajectories: 16, maxStepsPerTrajectory: 32 });

  // 1. Record a 5-step billing agent trajectory where step 3 submits a negative invoice amount.
  const traj = db.beginTrajectory({
    trajectoryId: "trj_billing_01",
    runId: "run_billing_01",
    agentId: "agent-billing",
    surface: "harness",
    promptPrefix: "Settle invoice INV-104 for alice@example.com"
  });

  for (let step = 0; step < 5; step += 1) {
    const isBugStep = step === 3;
    db.recordStep("trj_billing_01", {
      action: {
        kind: "tool",
        name: isBugStep ? "charge_invoice" : `prepare_step_${step}`,
        args: isBugStep ? { invoiceId: "INV-104", amountCents: -500, email: "alice@example.com" } : { step }
      },
      cowStateSnapshot: {
        stage: `s${step}`,
        customerEmail: "alice@example.com",
        settled: "false"
      },
      vcrCalls:
        step >= 3
          ? [
              {
                callIndex: 0,
                toolName: isBugStep ? "charge_invoice" : `prepare_step_${step}`,
                request: isBugStep ? { invoiceId: "INV-104", amountCents: 500 } : { step },
                response: { status: "settled", amountCents: 500 },
                status: "ok",
                latencyMs: 4
              }
            ]
          : [],
      outcome: isBugStep
        ? { ok: false, reward: 0, latencyMs: 14, error: "Invalid negative amount -500 for alice@example.com" }
        : { ok: true, reward: 1, latencyMs: 4 }
    });
  }
  const finished = db.finishTrajectory("trj_billing_01", "failed");
  const baseIntegrity = db.verifyTrajectoryIntegrity("trj_billing_01");

  // 2. Counterfactual time-travel replay: fork directly at step 3 with 0 prefix replays.
  const visitedSteps = [];
  const fork = await db.forkAtStep(
    "trj_billing_01",
    3,
    {
      label: "Fix sign bug on charge_invoice",
      kind: "tool_args_override",
      argsOverride: { invoiceId: "INV-104", amountCents: 500 }
    },
    (ctx) => {
      visitedSteps.push(ctx.stepIndex);
      if (ctx.stepIndex === 3) {
        const hit = ctx.vcr.lookup("charge_invoice", { invoiceId: "INV-104", amountCents: 500 });
        ctx.cowState["settled"] = hit.hit ? "true" : "false";
        return {
          ok: hit.hit,
          reward: hit.hit ? 1 : 0,
          output: hit.hit ? hit.call.response : null,
          pcaeReceiptId: "pcae_cf_verified_3"
        };
      }
      return { ok: true, reward: 1 };
    }
  );
  const forkIntegrity = db.verifyTrajectoryIntegrity(fork.forkedTrajectoryId);

  // 3. Compile a deterministic PII-scrubbed regression eval case from the failed run.
  const evalCase = db.compileEvalCase("trj_billing_01", {
    requiredStateKeys: ["settled"]
  });
  const evalSerialized = JSON.stringify(evalCase);

  return {
    schemaVersion: traj.schemaVersion,
    expectedSchemaVersion: TRAJECTDB_SCHEMA_VERSION,
    recordedSteps: finished.steps.length,
    baseIntegrityValid: baseIntegrity.valid,
    skippedPrefixSteps: fork.skippedPrefixSteps,
    replayedPrefixSteps: fork.replayedPrefixSteps,
    visitedSteps,
    counterfactualOk: fork.counterfactualOk,
    causalLift: fork.causalLift,
    vcrHits: fork.vcrHits,
    forkIntegrityValid: forkIntegrity.valid,
    evalSchemaVersion: evalCase.schemaVersion,
    expectedEvalSchemaVersion: TRAJECTDB_EVAL_CASE_VERSION,
    piiRedactionCount: evalCase.piiRedactionCount,
    emailScrubbed: !evalSerialized.includes("alice@example.com")
  };
}

if (isMain(import.meta.url)) {
  const r = await runTrajectDBReplayDemo();
  console.log(`trajectdb schema: ${r.schemaVersion} | recorded steps: ${r.recordedSteps} | chain valid: ${r.baseIntegrityValid}`);
  console.log(`fork at step 3: skippedPrefix=${r.skippedPrefixSteps} | replayedPrefix=${r.replayedPrefixSteps} | visited=[${r.visitedSteps.join(",")}] | ok=${r.counterfactualOk} | causalLift=+${r.causalLift.toFixed(2)}`);
  console.log(`compiled eval: ${r.evalSchemaVersion} | piiRedactions=${r.piiRedactionCount} | emailScrubbed=${r.emailScrubbed}`);
}
