import { beforeEach, describe, expect, it, vi } from "vitest";

// Every namespace probe fails (unshare refused), as on a host that restricts unprivileged user namespaces.
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawnSync: () => ({
    status: 1,
    stdout: "",
    stderr: "unshare: write failed /proc/self/uid_map: Operation not permitted",
  }),
}));

// Landlock ABI 6 is available: before the fix this made network none/egress report "enforced" by TCP-only rules.
const probeLinuxLandlock = vi.fn(() => ({
  ok: true as const,
  abi: 6,
  pythonPath: "/usr/bin/python3",
}));
vi.mock("./sandbox-linux-landlock.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sandbox-linux-landlock.js")>()),
  probeLinuxLandlock: () => probeLinuxLandlock(),
}));

const {
  resolveSandboxNetworkConfinement,
  resetSandboxNetworkNamespaceProbeForTests,
  setSandboxEgressNamespaceProbeForTests,
} = await import("./sandbox-network-confinement.js");

beforeEach(() => {
  probeLinuxLandlock.mockClear();
  resetSandboxNetworkNamespaceProbeForTests();
  setSandboxEgressNamespaceProbeForTests(undefined);
});

describe("Linux network confinement without a network namespace", () => {
  it("refuses network 'none' rather than reporting Landlock (TCP only, UDP open) as enforced", () => {
    const plan = resolveSandboxNetworkConfinement({ network: "none", platform: "linux" });
    expect(plan.mechanism).toBe("none");
    expect(plan.enforcement).toBe("refused");
    expect(plan.reason).toBeTruthy();
    expect(probeLinuxLandlock).not.toHaveBeenCalled();
  });

  it("refuses network 'egress' rather than a Landlock port rule that allows the proxy port on any host", () => {
    const plan = resolveSandboxNetworkConfinement({
      network: "egress",
      egressAllowlist: ["example.com"],
      platform: "linux",
    });
    expect(plan.mechanism).toBe("none");
    expect(plan.enforcement).toBe("refused");
    expect(plan.egressAllowlist).toEqual(["example.com"]);
    expect(probeLinuxLandlock).not.toHaveBeenCalled();
  });
});
