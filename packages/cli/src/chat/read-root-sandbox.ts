import os from "node:os";
import path from "node:path";
import {
  LocalSandbox,
  type SandboxBoundedDirectoryListing,
  type SandboxBoundedListEntriesOptions,
  type SandboxCommandInspection,
  type SandboxCommandResult,
  type SandboxDeleteDirectoryOptions,
  type SandboxDirectoryEntry,
  type SandboxListEntriesOptions,
  type SandboxMoveOptions,
  type SandboxRunCommand
} from "@omega/core";
import { chatSandboxPolicy, type ChatSandboxPolicyOptions } from "./sandbox-policy.js";

export interface ReadRootSandboxOptions {
  readonly primaryRoot: string;
  readonly getExtraReadDirs?: () => readonly string[];
  readonly containerFullAccess?: boolean;
  readonly policyOptions?: ChatSandboxPolicyOptions;
}

export class ReadRootSandbox extends LocalSandbox {
  private readonly primaryRoot: string;
  private readonly containerFullAccess: boolean;
  private readonly policyOptions: ChatSandboxPolicyOptions;
  private readonly getExtraReadDirs: () => readonly string[];
  private containerFsSandbox: LocalSandbox | undefined;

  constructor(options: ReadRootSandboxOptions) {
    const primaryRoot = path.resolve(options.primaryRoot);
    const policyOptions = options.policyOptions ?? {};
    super(chatSandboxPolicy(primaryRoot, {
      ...policyOptions,
      ...(options.containerFullAccess === true ? { containerFullAccess: true } : {})
    }));
    this.primaryRoot = primaryRoot;
    this.containerFullAccess = options.containerFullAccess === true;
    this.policyOptions = policyOptions;
    this.getExtraReadDirs = options.getExtraReadDirs ?? (() => []);
  }

  /**
   * This subclass widens READS to the operator-added dirs, so the published confinement report must
   * widen with it — otherwise `/sandbox` would understate what the file tools actually reach.
   */
  protected override fileToolReadRoots(): readonly string[] {
    return [this.primaryRoot, ...this.extraReadRoots()];
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    await this.containerFsSandbox?.dispose();
  }

  override async run(command: SandboxRunCommand): Promise<SandboxCommandResult> {
    if (this.containerFullAccess && command.cwd !== undefined) {
      const resolvedCwd = this.resolveContainerPath(command.cwd);
      if (!isPathInsideRoot(this.primaryRoot, resolvedCwd)) {
        return this.getContainerFsSandbox().run({ ...command, cwd: resolvedCwd });
      }
    }
    return super.run(command);
  }

  override async inspectCommand(command: SandboxRunCommand): Promise<SandboxCommandInspection> {
    if (this.containerFullAccess && command.cwd !== undefined) {
      const resolvedCwd = this.resolveContainerPath(command.cwd);
      if (!isPathInsideRoot(this.primaryRoot, resolvedCwd)) {
        return this.getContainerFsSandbox().inspectCommand({ ...command, cwd: resolvedCwd });
      }
    }
    return super.inspectCommand(command);
  }

  override async readFile(filePath: string): Promise<string> {
    let primaryError: unknown;
    try {
      return await super.readFile(filePath);
    } catch (error) {
      primaryError = error;
    }
    if (this.containerFullAccess && isEscapesRootError(primaryError)) {
      return this.getContainerFsSandbox().readFile(this.resolveContainerPath(filePath));
    }
    return this.withExtraReadRoot(filePath, primaryError, (sandbox, routedPath) => sandbox.readFile(routedPath));
  }

  // The file-ops floor (dca0ef79) made file_read/file_list PREFER readFileBytes/listEntries when the
  // sandbox offers them; LocalSandbox does, so without these overrides the preferred methods bypass
  // the extra-read-root fallback entirely and `/sandbox-add-read-dir` silently stops working.
  override async readFileBytes(filePath: string, maxBytes?: number): Promise<Uint8Array> {
    let primaryError: unknown;
    try {
      return await super.readFileBytes(filePath, maxBytes);
    } catch (error) {
      primaryError = error;
    }
    if (this.containerFullAccess && isEscapesRootError(primaryError)) {
      return this.getContainerFsSandbox().readFileBytes(this.resolveContainerPath(filePath), maxBytes);
    }
    return this.withExtraReadRoot(
      filePath,
      primaryError,
      (sandbox, routedPath) => sandbox.readFileBytes(routedPath, maxBytes)
    );
  }

  override async writeFile(filePath: string, content: string): Promise<void> {
    try {
      await super.writeFile(filePath, content);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().writeFile(this.resolveContainerPath(filePath), content);
        return;
      }
      throw error;
    }
  }

  override async writeFileBytes(filePath: string, content: Uint8Array): Promise<void> {
    try {
      await super.writeFileBytes(filePath, content);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().writeFileBytes(this.resolveContainerPath(filePath), content);
        return;
      }
      throw error;
    }
  }

  override async deleteFile(filePath: string): Promise<void> {
    try {
      await super.deleteFile(filePath);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().deleteFile(this.resolveContainerPath(filePath));
        return;
      }
      throw error;
    }
  }

  override async deleteDirectory(dirPath: string, options?: SandboxDeleteDirectoryOptions): Promise<void> {
    try {
      await super.deleteDirectory(dirPath, options);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().deleteDirectory(this.resolveContainerPath(dirPath), options);
        return;
      }
      throw error;
    }
  }

  override async moveFile(from: string, to: string, options?: SandboxMoveOptions): Promise<void> {
    try {
      await super.moveFile(from, to, options);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().moveFile(
          this.resolveContainerPath(from),
          this.resolveContainerPath(to),
          options
        );
        return;
      }
      throw error;
    }
  }

  override async copyFile(from: string, to: string, options?: SandboxMoveOptions): Promise<void> {
    try {
      await super.copyFile(from, to, options);
      return;
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        await this.getContainerFsSandbox().copyFile(
          this.resolveContainerPath(from),
          this.resolveContainerPath(to),
          options
        );
        return;
      }
      throw error;
    }
  }

  override async realPath(filePath: string): Promise<string> {
    try {
      return await super.realPath(filePath);
    } catch (error) {
      if (this.containerFullAccess && isEscapesRootError(error)) {
        return this.getContainerFsSandbox().realPath(this.resolveContainerPath(filePath));
      }
      throw error;
    }
  }

  override async listFiles(dirPath: string): Promise<string[]> {
    let primaryError: unknown;
    try {
      return await super.listFiles(dirPath);
    } catch (error) {
      primaryError = error;
    }
    if (this.containerFullAccess && isEscapesRootError(primaryError)) {
      return this.getContainerFsSandbox().listFiles(this.resolveContainerPath(dirPath));
    }
    return this.withExtraReadRoot(dirPath, primaryError, (sandbox, routedPath) => sandbox.listFiles(routedPath));
  }

  override async listEntries(
    dirPath: string,
    options?: SandboxListEntriesOptions
  ): Promise<readonly SandboxDirectoryEntry[]> {
    let primaryError: unknown;
    try {
      return await super.listEntries(dirPath, options);
    } catch (error) {
      primaryError = error;
    }
    if (this.containerFullAccess && isEscapesRootError(primaryError)) {
      return this.getContainerFsSandbox().listEntries(this.resolveContainerPath(dirPath), options);
    }
    return this.withExtraReadRoot(
      dirPath,
      primaryError,
      (sandbox, routedPath) => sandbox.listEntries(routedPath, options)
    );
  }

  override async listEntriesBounded(
    dirPath: string,
    options: SandboxBoundedListEntriesOptions
  ): Promise<SandboxBoundedDirectoryListing> {
    let primaryError: unknown;
    try {
      return await super.listEntriesBounded(dirPath, options);
    } catch (error) {
      primaryError = error;
    }
    if (this.containerFullAccess && isEscapesRootError(primaryError)) {
      return this.getContainerFsSandbox().listEntriesBounded(this.resolveContainerPath(dirPath), options);
    }
    return this.withExtraReadRoot(
      dirPath,
      primaryError,
      (sandbox, routedPath) => sandbox.listEntriesBounded(routedPath, options)
    );
  }

  private resolveContainerPath(requestedPath: string): string {
    return path.isAbsolute(requestedPath)
      ? path.resolve(requestedPath)
      : path.resolve(this.primaryRoot, requestedPath);
  }

  private getContainerFsSandbox(): LocalSandbox {
    if (this.containerFsSandbox === undefined) {
      const containerRoot = path.parse(this.primaryRoot).root;
      const basePolicy = chatSandboxPolicy(containerRoot, {
        ...this.policyOptions,
        containerFullAccess: true
      });
      const workspaceOmega = path.join(this.primaryRoot, ".omega");
      const existingForbidden = basePolicy.antiLeak?.forbiddenPaths ?? [];
      const forbiddenPaths = existingForbidden.includes(workspaceOmega)
        ? existingForbidden
        : [...existingForbidden, workspaceOmega];
      this.containerFsSandbox = new LocalSandbox({
        ...basePolicy,
        antiLeak: {
          ...(basePolicy.antiLeak ?? {}),
          forbiddenPaths
        }
      });
    }
    return this.containerFsSandbox;
  }

  private async withExtraReadRoot<T>(
    requestedPath: string,
    primaryError: unknown,
    operation: (sandbox: LocalSandbox, routedPath: string) => Promise<T>
  ): Promise<T> {
    if (!isEscapesRootError(primaryError)) {
      throw primaryError;
    }
    let lastExtraError: unknown;
    for (const root of this.extraReadRoots()) {
      const routedPath = routePathInsideRoot(this.primaryRoot, root, requestedPath);
      if (routedPath === undefined) {
        continue;
      }
      try {
        return await operation(
          new LocalSandbox(chatSandboxPolicy(root, this.containerFullAccess ? { ...this.policyOptions, containerFullAccess: true } : this.policyOptions)),
          routedPath
        );
      } catch (error) {
        lastExtraError = error;
      }
    }
    throw lastExtraError ?? primaryError;
  }

  protected extraReadRoots(): readonly string[] {
    const roots: string[] = [];
    const seen = new Set<string>();
    const candidates: string[] = [...this.getExtraReadDirs()];
    if (this.containerFullAccess) {
      candidates.push(os.tmpdir(), "/tmp");
    }
    for (const entry of candidates) {
      if (entry.trim().length === 0) {
        continue;
      }
      const root = path.resolve(this.primaryRoot, entry);
      if (root === this.primaryRoot || seen.has(root)) {
        continue;
      }
      seen.add(root);
      roots.push(root);
    }
    return roots;
  }
}

export function createReadRootSandbox(options: ReadRootSandboxOptions): ReadRootSandbox {
  return new ReadRootSandbox(options);
}

function isEscapesRootError(error: unknown): boolean {
  return error instanceof Error && /Sandbox path escapes root/u.test(error.message);
}

function routePathInsideRoot(primaryRoot: string, root: string, requestedPath: string): string | undefined {
  const resolved = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(primaryRoot, requestedPath);
  return isPathInsideRoot(root, resolved) ? resolved : undefined;
}

function isPathInsideRoot(root: string, resolved: string): boolean {
  return root === path.parse(root).root
    ? resolved.startsWith(root)
    : resolved === root || resolved.startsWith(`${root}${path.sep}`);
}
