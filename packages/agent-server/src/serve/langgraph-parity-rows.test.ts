import { describe, expect, it } from "vitest";
import { fromLangGraphStateUpdate, fromLangGraphRunBody } from "./mounts/langgraph/translate.js";
import { serveMemoryStore } from "./memory-store.js";
import { StudioDevStore } from "@omega/studio";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ServeMountContext } from "./mounts/types.js";
import type { ServeResourceContext } from "./auth/actions.js";

describe("LangGraph parity rows F3, F5, and F6", () => {
  it("F3: memory-store authorizes once, before the body is read, so the call carries no body-derived resourceContext", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "store-auth-ctx-"));
    const devStore = await StudioDevStore.open({ location: path.join(root, "studio.sqlite") });
    try {
      const mount = serveMemoryStore(devStore);
      const seen: Array<{ action: string; resourceContext?: ServeResourceContext }> = [];
      const bodyStr = JSON.stringify({
        namespace: ["org", "u1"],
        key: "prefs",
        value: { theme: "dark" },
      });
      const req = Readable.from([Buffer.from(bodyStr)]) as unknown as IncomingMessage;
      req.url = "/store/items";
      req.headers = { "content-type": "application/json" };
      let status = 0;
      let payload: unknown;
      const ctx = {
        method: "PUT",
        pathname: "/store/items",
        studioPage: false,
        req,
        res: { headersSent: false, destroyed: false } as unknown as ServerResponse,
        cors: {},
        tokenAccepted: true,
        upstream: { url: "", token: "" } as never,
        authorize: async () => undefined,
        authorizeAction: async (r: { action: string; resourceContext?: ServeResourceContext }) => {
          seen.push({ action: r.action, resourceContext: r.resourceContext });
          return undefined;
        },
        draining: () => false,
        health: () => ({ status: 200, body: {} as never }),
        sendJson: (s: number, v: unknown) => {
          status = s;
          payload = v;
        },
        sendError: (s: number, code: string, msg: string) => {
          status = s;
          payload = { code, msg };
        },
      } as unknown as ServeMountContext;
      await mount.handle(ctx);
      expect(status).toBe(200);
      // Coarse store authorization must answer before any body arrives (store-policy S2), so the namespace and key
      // in the body cannot reach authorizeAction; namespace scoping is the storePolicy payload phase.
      expect(seen).toEqual([{ action: "update", resourceContext: undefined }]);
      expect(payload).toMatchObject({ namespace: ["org", "u1"], key: "prefs" });
    } finally {
      devStore.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("F5: fromLangGraphStateUpdate accepts scalar and array values for Functional API entrypoints", () => {
    expect(
      fromLangGraphStateUpdate({ values: "draft-ok", as_node: "entry" }, "thread-1"),
    ).toMatchObject({ values: "draft-ok", asNode: "entry" });
    expect(
      fromLangGraphStateUpdate({ values: [1, 2, 3], as_node: "entry" }, "thread-1"),
    ).toMatchObject({ values: [1, 2, 3], asNode: "entry" });
    expect(() => fromLangGraphStateUpdate({ values: {} }, "thread-1")).toThrow();
    expect(() => fromLangGraphStateUpdate({ values: null }, "thread-1")).toThrow();
  });

  it("F6: accepts Send goto, [key, value] update pairs, and subgraph checkpoint_ns", () => {
    const run = fromLangGraphRunBody(
      {
        assistant_id: "graph",
        command: {
          update: [["count", 2]],
          goto: [{ node: "worker", input: { id: 1 } }],
        },
      },
      false,
      "thread-1",
    );
    expect(run.command).toMatchObject({
      update: [["count", 2]],
      goto: [{ node: "worker", input: { id: 1 } }],
    });
    const update = fromLangGraphStateUpdate(
      {
        values: { count: 3 },
        checkpoint: { checkpoint_id: "cp-1", checkpoint_ns: "review:t1" },
      },
      "thread-1",
    );
    expect(update).toMatchObject({ checkpointId: "cp-1", checkpointNs: "review:t1" });
  });
});
