import { describe, expect, it } from "vitest";
import {
  renderWorkflowModeInspect,
  renderWorkflowModeSetReceipt,
  workflowModeGuideItems,
  workflowModeUiRoutingState,
} from "./workflow-mode-action.js";

describe("workflow mode TUI action helpers", () => {
  it("renders inspect and set receipts", () => {
    const inspectAuto = renderWorkflowModeInspect("auto");
    expect(inspectAuto).toContain("current: auto (smart default)");
    expect(inspectAuto).toContain("● auto");
    expect(inspectAuto).not.toContain("OMEGA_CHAT_ORGANISM_AUTO");
    expect(inspectAuto).not.toContain("run_task_tree");
    expect(inspectAuto).not.toContain("--json");
    expect(inspectAuto.split("\n").length).toBeLessThanOrEqual(14);
    expect(renderWorkflowModeSetReceipt("auto")).toContain("workflow -> auto");
    expect(renderWorkflowModeInspect(undefined)).toContain("current: auto (smart default)");
    expect(renderWorkflowModeInspect("organism")).toContain("● organism");
    expect(renderWorkflowModeSetReceipt("organism")).toContain("task plan");
    expect(renderWorkflowModeSetReceipt("elastic")).toContain("adaptive team");
  });

  it("keeps every workflow guide mode actionable", () => {
    expect(workflowModeGuideItems().map((item) => item.mode)).toEqual([
      "elastic",
      "auto",
      "direct",
      "organism",
      "society",
    ]);
    for (const item of workflowModeGuideItems()) {
      expect(item.command).toBe(`/workflow ${item.mode}`);
      expect(item.useWhen.length).toBeGreaterThan(20);
      expect(item.runs.length).toBeGreaterThan(20);
      expect(item.inspect).toMatch(/^\/| · \//);
    }
  });

  it("derives local society chip state from workflow mode", () => {
    expect(workflowModeUiRoutingState("direct")).toEqual({ societyMode: false, societyAuto: false });
    expect(workflowModeUiRoutingState("auto")).toEqual({ societyMode: false, societyAuto: false });
    expect(workflowModeUiRoutingState("elastic")).toEqual({ societyMode: true, societyAuto: false });
  });
});
