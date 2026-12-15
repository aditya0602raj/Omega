import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { OmegaDiffProvider } from "./diffProvider.js";
import type { VsCodeApi } from "./vscode-types.js";

export interface IdeBridgeServerHandle {
  readonly port: number;
  readonly token: string;
  readonly descriptorPath: string;
  dispose(): void;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        resolve(
          parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Loopback-only HTTP bridge started by the Omega VS Code extension so `omega ide` in the terminal
 * can read the active file, selection, and open inline diffs via OmegaDiffProvider.
 */
export async function startIdeBridgeServer(options: {
  readonly vscode: VsCodeApi;
  readonly workspaceRoot: string;
  readonly diffProvider: OmegaDiffProvider;
  readonly editor?: string;
}): Promise<IdeBridgeServerHandle> {
  const token = randomBytes(32).toString("base64url");
  const editorName = options.editor ?? "vscode";
  const server: Server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, editor: editorName, workspaceRoot: options.workspaceRoot });
      return;
    }
    if (req.method === "GET" && url.pathname === "/context") {
      const editor = options.vscode.window.activeTextEditor;
      const activeFile = editor?.document?.uri?.fsPath ?? null;
      const sel = editor?.selection;
      const selection =
        editor && sel && !sel.isEmpty
          ? {
              text: editor.document.getText(sel),
              startLine: sel.start.line + 1,
              endLine: sel.end.line + 1,
            }
          : null;
      sendJson(res, 200, {
        editor: editorName,
        workspaceRoot: options.workspaceRoot,
        activeFile,
        selection,
        diagnostics: [],
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/diff") {
      try {
        const body = await readJsonBody(req);
        const filePath = typeof body.filePath === "string" ? body.filePath : "";
        const originalContent =
          typeof body.originalContent === "string" ? body.originalContent : "";
        const proposedContent =
          typeof body.proposedContent === "string" ? body.proposedContent : "";
        const title =
          typeof body.title === "string" ? body.title : `Omega Diff: ${path.basename(filePath)}`;
        if (!filePath) {
          sendJson(res, 400, { ok: false, error: "filePath is required" });
          return;
        }
        await options.diffProvider.previewDiff({
          id: `ide-${randomUUID()}`,
          filePath,
          originalContent,
          proposedContent,
          title,
        });
        sendJson(res, 200, { ok: true, status: "opened", filePath });
      } catch {
        sendJson(res, 500, { ok: false, error: "failed to open diff preview" });
      }
      return;
    }
    sendJson(res, 404, { error: "not_found" });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) reject(new Error("failed to bind loopback bridge"));
      else resolve(addr.port);
    });
  });

  const descriptorPath = path.join(options.workspaceRoot, ".omega", "ide-bridge.json");
  mkdirSync(path.dirname(descriptorPath), { recursive: true });
  writeFileSync(
    descriptorPath,
    `${JSON.stringify(
      {
        protocol: "omega-ide-bridge/v1",
        editor: editorName,
        port,
        token,
        workspaceRoot: options.workspaceRoot,
        pid: process.pid,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  return {
    port,
    token,
    descriptorPath,
    dispose() {
      server.close();
      try {
        rmSync(descriptorPath, { force: true });
      } catch {
        /* ignore */
      }
    },
  };
}
