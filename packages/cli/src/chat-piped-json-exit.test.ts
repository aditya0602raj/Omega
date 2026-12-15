import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatCommand } from "./chat-command.js";
import { RedactedSecret } from "./connect/redacted-secret.js";
import { OmegaConnectStore } from "./connect/store.js";

function capture(): {
  stdout: { write(v: string): boolean };
  stderr: { write(v: string): boolean };
  out: () => string;
  err: () => string;
} {
  const outBuf: string[] = [];
  const errBuf: string[] = [];
  return {
    stdout: { write: (v: string) => (outBuf.push(v), true) },
    stderr: { write: (v: string) => (errBuf.push(v), true) },
    out: () => outBuf.join(""),
    err: () => errBuf.join(""),
  };
}

describe("piped and one-shot omega chat --json exit codes on 401 failures", () => {
  let workspace: string;
  let home: string;
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    workspace = mkdtempSync(path.join(tmpdir(), "omega-chat-piped-ws-"));
    home = mkdtempSync(path.join(tmpdir(), "omega-chat-piped-home-"));
    const store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor: "openrouter",
      authMode: "apiKey",
      secret: new RedactedSecret("sk-or-invalid-fixture-key", "openrouter-apiKey"),
      source: "manual",
    });
    server = createServer((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "User not found.", code: 401 } }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("failed to bind 401 fixture server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("exits 1 when a piped --json turn fails with HTTP 401 and keeps running later piped turns", async () => {
    const io = capture();
    const code = await chatCommand(["--backend", "openrouter", "--json", "--max-retries", "0"], {
      stdin: Readable.from(["say hi\n", "second turn\n"]),
      stdout: io.stdout,
      isTty: false,
      workspace,
      env: {
        OMEGA_HOME: home,
        OPENROUTER_BASE_URL: baseUrl,
        OMEGA_NO_UPDATE_CHECK: "1",
      } as NodeJS.ProcessEnv,
    });
    expect(code).toBe(1);
    const records = io
      .out()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(
        (line) =>
          JSON.parse(line) as { turn: number; error?: string; recovery?: { status?: string } },
      );
    expect(records.length).toBe(2);
    expect(records[0]?.error).toMatch(/401/);
    expect(records[0]?.recovery?.status).toBe("failed");
    expect(records[1]?.error).toMatch(/401/);
    expect(records[1]?.recovery?.status).toBe("failed");
  });

  it("exits 1 for one-shot omega chat --json on the same HTTP 401 fixture", async () => {
    const io = capture();
    const code = await chatCommand(
      ["--backend", "openrouter", "--json", "--max-retries", "0", "say hi"],
      {
        stdin: Readable.from([]),
        stdout: io.stdout,
        isTty: false,
        workspace,
        env: {
          OMEGA_HOME: home,
          OPENROUTER_BASE_URL: baseUrl,
          OMEGA_NO_UPDATE_CHECK: "1",
        } as NodeJS.ProcessEnv,
      },
    );
    expect(code).toBe(1);
    const records = io
      .out()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { error?: string; recovery?: { status?: string } });
    expect(records.length).toBe(1);
    expect(records[0]?.error).toMatch(/401/);
    expect(records[0]?.recovery?.status).toBe("failed");
  });

  it("still exits 0 when every piped --json turn succeeds", async () => {
    const io = capture();
    const code = await chatCommand(["--backend", "echo", "--json"], {
      stdin: Readable.from(["hello one\n", "hello two\n"]),
      stdout: io.stdout,
      isTty: false,
      workspace,
      env: { OMEGA_HOME: home, OMEGA_NO_UPDATE_CHECK: "1" } as NodeJS.ProcessEnv,
    });
    expect(code).toBe(0);
    const records = io
      .out()
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { content?: string; error?: string });
    expect(records.length).toBe(2);
    expect(records[0]?.content).toContain("hello one");
    expect(records[1]?.content).toContain("hello two");
    expect(records.every((r) => r.error === undefined)).toBe(true);
  });
});
