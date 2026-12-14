import type { LocalSandbox } from "@omega/core";
/**
 * Whether the sandbox reports that chat's shell runs WITHOUT its Linux mount namespace (user namespaces unavailable,
 * tools missing, or the plan failed), so home credential stores stay readable to a command. Off Linux, or with mount
 * confinement off, there is no report and this is false. A report that cannot be read counts as unconfined (fail closed).
 */
export function chatShellUnconfined(sandbox: LocalSandbox): boolean {
  const describe = (sandbox as { describeConfinement?: unknown }).describeConfinement;
  if (typeof describe !== "function") return false;
  try {
    const mount = (describe.call(sandbox) as ReturnType<LocalSandbox["describeConfinement"]>).shell.mountNamespace;
    return mount !== undefined && !mount.enforced;
  } catch {
    return true;
  }
}
