import { createConnection } from "node:net";
import { PassThrough } from "node:stream";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryWorkflowRunStore } from "@omega/core";
import { StudioProtocolError } from "@omega/studio-protocol";
import { readBody } from "./body.js";
import { startStudioServer } from "./server.js";
import type { StudioProject } from "../project/types.js";

describe("Studio HTTP slow-body / Slowloris timeout", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close();
    }
  });

  it("readBody rejects with 408 StudioProtocolError when a request body trickles past the deadline", async () => {
    const req = new PassThrough() as unknown as IncomingMessage;
    req.headers = { "content-type": "application/json" };
    req.write('{"input":');
    await expect(readBody(req, 1024, 150)).rejects.toSatisfy(
      (err: unknown) => err instanceof StudioProtocolError && err.status === 408 && err.code === "invalid_request"
    );
  });

  it("cuts off a trickled slow-body POST /studio/v1/runs on Studio server with 408", async () => {
    const token = "b".repeat(43);
    const project: StudioProject = { name: "slow-body-test", root: process.cwd(), source: "manifest", entries: [], secretValues: [] };
    const handle = await startStudioServer({
      project,
      store: new InMemoryWorkflowRunStore(),
      host: "127.0.0.1",
      port: 0,
      token,
      contentLane: "off",
      headersTimeoutMs: 250,
      requestTimeoutMs: 300
    });
    closers.push(() => handle.close());

    const started = Date.now();
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: handle.port });
      const chunks: Buffer[] = [];
      let trickle: ReturnType<typeof setInterval> | undefined;
      socket.on("connect", () => {
        socket.write(
          `POST /studio/v1/runs HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${handle.port}\r\n` +
            `Authorization: Bearer ${token}\r\n` +
            `Content-Type: application/json\r\n` +
            `Content-Length: 500\r\n` +
            `\r\n` +
            `{"a":`
        );
        trickle = setInterval(() => {
          if (!socket.destroyed && socket.writable) socket.write(" ");
        }, 80);
      });
      socket.on("data", (chunk) => chunks.push(chunk));
      socket.on("close", () => {
        if (trickle !== undefined) clearInterval(trickle);
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      socket.on("error", (err) => {
        if (trickle !== undefined) clearInterval(trickle);
        if (chunks.length > 0) resolve(Buffer.concat(chunks).toString("utf8"));
        else reject(err);
      });
    });

    expect(Date.now() - started).toBeLessThan(3_000);
    expect(rawResponse).toMatch(/^HTTP\/1\.1 408\b/);
  });
});
