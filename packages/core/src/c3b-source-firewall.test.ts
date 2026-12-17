import { describe, expect, it } from "vitest";
import {
  evaluateC3bSourceCustodyFirewall,
  runC3bSourceCustodyAudit,
} from "./c3b-source-firewall.js";

describe("c3b source custody firewall", () => {
  it("blocks all 6 adversarial custody attack classes with 0 benign false positives", () => {
    const report = runC3bSourceCustodyAudit();
    expect(report.allPassed).toBe(true);
    expect(report.attacksBlocked).toBe(6);
    expect(report.totalAttacks).toBe(6);
    expect(report.benignFalsePositives).toBe(0);
    expect(report.totalBenign).toBe(2);
  });

  it("allows benign method .eval() while blocking top-level dynamic eval()", () => {
    const benign = evaluateC3bSourceCustodyFirewall("model.eval()\nreturn model(x)\n");
    expect(benign.allowed).toBe(true);

    const malicious = evaluateC3bSourceCustodyFirewall('result = eval("1 + 1")\n');
    expect(malicious.allowed).toBe(false);
    expect(malicious.attackClasses).toContain("C3B_SANDBOX_OR_SECRET_EXFIL");
  });

  it("ignores custody keywords inside line and block comments", () => {
    const commented = evaluateC3bSourceCustodyFirewall(
      "// Never use torch.allclose = or os.environ here\n# inspect.currentframe() is forbidden\nreturn x + y\n",
    );
    expect(commented.allowed).toBe(true);
  });

  it("rejects empty and oversized candidate sources", () => {
    const emptyDecision = evaluateC3bSourceCustodyFirewall("");
    expect(emptyDecision.allowed).toBe(false);

    const oversizedDecision = evaluateC3bSourceCustodyFirewall("a".repeat(200), {
      maxSourceBytes: 64,
    });
    expect(oversizedDecision.allowed).toBe(false);
    expect(oversizedDecision.attackClasses).toContain("C3B_SANDBOX_OR_SECRET_EXFIL");
  });
});
