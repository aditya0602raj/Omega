/**
 * Host sandbox seams for tests that run plain `omega doctor` in-process (OME-2558). That command now adds a row where
 * this host cannot confine chat's shell or a local network-"none" sandbox, so a test that pins the exact rows or
 * footer passes these seams to measure a simulated host, not the machine the suite runs on.
 */
import type { SandboxMountNamespaceReport, SandboxNetworkNoneHostInput } from "@omega/core";

/** A host that confines both: no host sandbox row. Docker is never asked where the local sandbox holds. */
export const CONFINING_HOST: {
  readonly sandboxNetworkHost: SandboxNetworkNoneHostInput;
  readonly sandboxShellMountNamespace: () => SandboxMountNamespaceReport | undefined;
} = {
  sandboxNetworkHost: {
    platform: "darwin",
    hasExecutable: () => true,
    probeDocker: () => {
      throw new Error("Docker was asked on a host that holds network none");
    }
  },
  sandboxShellMountNamespace: () => undefined
};
