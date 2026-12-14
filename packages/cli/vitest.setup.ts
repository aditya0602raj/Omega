import { vi } from "vitest";

// No in-process cli test asks this machine's pnpm for its version: `omega init`'s probe answers the pinned version everywhere,
// including tests that reach init through main, where no io can carry pnpmVersion. init-pnpm-probe.test.ts unmocks it
// and hands the real probe a fake spawn. This mock is in-process only: a child process that runs the built CLI's human
// init asks the pnpm on its PATH, so WDB-008 puts a stub pnpm that prints the pin first on its child's PATH.
vi.mock("./src/init-wording.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./src/init-wording.js")>()),
  probePnpmVersion: () => "10.12.1"
}));

// OME-1579: an unconfined chat shell (no Linux mount namespace) makes every command ask. Pin a host whose namespace
// holds so the suite does not depend on whether this machine allows user namespaces;
// src/chat/approval-gate-unconfined-shell.test.ts covers the unconfined host against the real helper.
vi.mock("./src/chat/shell-confinement-posture.js", () => ({ chatShellUnconfined: () => false, confinementReportUnconfined: () => false }));
