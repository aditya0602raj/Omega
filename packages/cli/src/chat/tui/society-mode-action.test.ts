import { describe, expect, it } from "vitest";
import {
  renderSocietyConfigInspect,
  renderSocietyConfigSetReceipt,
  renderSocietyModeSetReceipt,
} from "./society-mode-action.js";

describe("society mode action receipts", () => {
  it("renders concise team mode receipt with toggle-off hint and no --json jargon", () => {
    const text = renderSocietyModeSetReceipt("on");

    expect(text).toContain("society mode -> ON");
    expect(text).toContain("Fixed team of specialists");
    expect(text).toContain("/society-mode off");
    expect(text).not.toContain("--json");
  });

  it("renders elastic society mode receipt concisely", () => {
    const text = renderSocietyModeSetReceipt("elastic");

    expect(text).toContain("society mode -> ELASTIC");
    expect(text).toContain("Adaptive team sized to each task");
    expect(text).toContain("/society-mode off");
    expect(text).not.toContain("run_task_tree");
  });

  it("keeps auto and off modes clear with toggle hints", () => {
    expect(renderSocietyModeSetReceipt("auto")).toContain("Automatically chooses direct, fixed team, or adaptive team");
    expect(renderSocietyModeSetReceipt("off")).toContain("Enable with /society-mode on | elastic | auto");
  });

  it("renders society config cleanly without --json jargon", () => {
    const text = renderSocietyConfigInspect({
      mode: "ELASTIC",
      depth: 2,
      maxAgents: 6,
      addressee: "researcher",
    });

    expect(text).toContain("routing: ELASTIC adaptive fork-join lane | talking to researcher");
    expect(text).toContain("depth: 2 recursion levels");
    expect(text).toContain("agents: up to 6");
    expect(text).toContain("/society-config depth <0-4>");
    expect(text).not.toContain("--json");
  });

  it("renders depth and agent setting receipts with inspection commands", () => {
    expect(renderSocietyConfigSetReceipt({ field: "depth", value: 3 })).toContain("society depth -> 3 recursion levels");
    expect(renderSocietyConfigSetReceipt({ field: "agents", value: 8 })).toContain("society agent budget -> up to 8 agents");
    expect(renderSocietyConfigSetReceipt({ field: "agents", value: 8 })).toContain("/society-config");
  });
});
