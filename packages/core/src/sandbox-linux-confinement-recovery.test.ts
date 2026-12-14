import { describe, expect, it } from "vitest";
import { LINUX_MOUNT_HOME_SECRET_PATHS } from "./sandbox-linux-mount-confinement.js";
import {
  SANDBOX_DEFAULT_HOME_SECRET_PATHS,
  sandboxShellConfinementUnavailableError
} from "./sandbox-shell-confinement.js";

describe("Linux shell confinement parity and required-mode recovery", () => {
  it("keeps Linux hidden home credential stores identical to the shared credential list", () => {
    expect(LINUX_MOUNT_HOME_SECRET_PATHS).toEqual(SANDBOX_DEFAULT_HOME_SECRET_PATHS);
    expect(LINUX_MOUNT_HOME_SECRET_PATHS.length).toBeGreaterThanOrEqual(17);
    expect(LINUX_MOUNT_HOME_SECRET_PATHS).toContain(".omega");
    expect(LINUX_MOUNT_HOME_SECRET_PATHS).toContain(".config/gh");
  });

  it("includes an actionable recovery step in sandboxShellConfinementUnavailableError", () => {
    const err = sandboxShellConfinementUnavailableError({
      requested: "required",
      active: false,
      mechanism: "none",
      writableRoots: [],
      inactiveReason: "unprivileged user namespaces are restricted."
    });
    expect(err.message).toContain("Recovery:");
    expect(err.message).toContain("OMEGA_SHELL_CONFINEMENT=auto");
  });
});
