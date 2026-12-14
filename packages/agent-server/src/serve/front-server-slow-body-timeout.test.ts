import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startFrontServer } from "./front-server.js";
import { ServeOriginPolicy } from "./origin-policy.js";

describe("omega serve front-server slow-body / Slowloris timeout", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close();
    }
  });

  it("cuts off a trickled slow-body POST request with 408", async () => {
    const token = "c".repeat(48);
    const tokenDigest = `sha256:${createHash("sha256").update(token).digest("hex")}`;
    const front = await startFrontServer({
      host: "127.0.0.1",
      port: 0,
      headersTimeoutMs: 250,
      requestTimeoutMs: 300,
      tokenDigest,
      upstream: { host: "127.0.0.1", port: 9, token },
      origins: new ServeOriginPolicy([]),
      studioPage: false,
      health: () => ({ status: 200, body: { ok: true, status: "ready", draining: false } }),
      draining: () => false
    });
    closers.push(() => front.close(500));

    const started = Date.now();
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: front.port });
      const chunks: Buffer[] = [];
      let trickle: ReturnType<typeof setInterval> | undefined;
      socket.on("connect", () => {
        socket.write(
          `POST /mcp HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${front.port}\r\n` +
            `Authorization: Bearer ${token}\r\n` +
            `Content-Type: application/json\r\n` +
            `Content-Length: 500\r\n` +
            `\r\n` +
            `{"jsonrpc":`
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
