import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioRunView } from "@omega/studio-protocol";
import {
  cardSigningKey,
  cardSigningPublicJwks,
  resetCardSigningKeyForTests,
  signCard,
  verifyCard,
  warnIfEphemeralCardSigningKey,
} from "./a2a-card.js";
import { FilePushConfigStore, MemoryPushConfigStore } from "./a2a-push.js";
import { createPushDispatcher } from "./a2a-push-delivery.js";
import { pushJwks, signPushRequest, verifyPushRequest } from "./a2a-push-signing.js";
import { createTaskStream } from "./a2a-task-stream.js";

afterEach(() => {
  delete process.env.OMEGA_A2A_SIGNING_KEY_PEM;
  delete process.env.OMEGA_A2A_SIGNING_KEY_ID;
  delete process.env.OMEGA_A2A_SIGNING_KEYRING;
  delete process.env.OMEGA_A2A_SIGNING_PREVIOUS_JWKS;
  resetCardSigningKeyForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("A2A task stream change-feed, backoff, and auth TTL", () => {
  it("causes zero idle reads when change-feed is attached and wakes immediately on change notice", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let status: StudioRunView["status"] = "running";
    let triggerNotice!: () => void;
    const initial = { id: "r1", entryId: "e1", status: "running", threadId: "t1" } as StudioRunView;
    const stream = createTaskStream(
      initial,
      async () => {
        reads += 1;
        return { ...initial, status };
      },
      (prev, next) => ({
        v1: prev.status !== next.status ? [{ statusUpdate: { state: next.status } }] : [],
        legacy: [],
        contextId: "t1",
        final: next.status === "succeeded",
        interrupted: false,
      }),
      () => {},
      {
        subscribeChanges: (onNotice) => {
          triggerNotice = onNotice;
          return () => {};
        },
        changeFeedReconcileMs: 60_000,
        authCacheTtlMs: 5_000,
      },
    );
    const ac = new AbortController();
    const sub = stream.subscribe(
      async () => {},
      ac.signal,
      () => {},
    );
    sub.start();
    // 20 seconds idle with change-feed attached => 0 reads!
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reads).toBe(0);
    // Change notice arrives => delivers immediately (< 100ms).
    status = "succeeded";
    triggerNotice();
    const batch = await sub.next();
    expect(reads).toBe(1);
    expect(batch?.final).toBe(true);
    sub.close();
  });

  it("backs off idle polling past 5s and bounds authorize calls via authCacheTtlMs", async () => {
    vi.useFakeTimers();
    let reads = 0;
    let authChecks = 0;
    const initial = { id: "r2", entryId: "e1", status: "running", threadId: "t2" } as StudioRunView;
    const stream = createTaskStream(
      initial,
      async () => {
        reads += 1;
        return initial;
      },
      () => ({ v1: [], legacy: [], contextId: "t2", final: false, interrupted: false }),
      () => {},
      { initialPollMs: 1_000, maxPollMs: 8_000, authCacheTtlMs: 5_000 },
    );
    const ac = new AbortController();
    const sub = stream.subscribe(
      async () => {
        authChecks += 1;
      },
      ac.signal,
      () => {},
    );
    sub.start();
    // 1s + 2s + 4s + 8s = 15s => only 4 reads (instead of 15) and <= 3 auth checks!
    await vi.advanceTimersByTimeAsync(15_500);
    expect(reads).toBeLessThanOrEqual(4);
    expect(authChecks).toBeLessThanOrEqual(3);
    sub.close();
  });
});

describe("A2A signing key configuration, multi-replica parity, rotation, and warning", () => {
  it("produces identical keys across replicas and verifies cards and pushes across replicas", () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const env1: NodeJS.ProcessEnv = {
      OMEGA_A2A_SIGNING_KEY_PEM: pem,
      OMEGA_A2A_SIGNING_KEY_ID: "shared-k1",
    };
    const env2: NodeJS.ProcessEnv = {
      OMEGA_A2A_SIGNING_KEY_PEM: pem,
      OMEGA_A2A_SIGNING_KEY_ID: "shared-k1",
    };
    const env3: NodeJS.ProcessEnv = {
      OMEGA_A2A_SIGNING_KEY_PEM: pem,
      OMEGA_A2A_SIGNING_KEY_ID: "shared-k1",
    };

    const k1 = cardSigningKey(env1);
    const k2 = cardSigningKey(env2);
    const k3 = cardSigningKey(env3);
    expect(k1.kid).toBe("shared-k1");
    expect(k2.kid).toBe("shared-k1");
    expect(k3.kid).toBe("shared-k1");

    const jwks2 = { keys: cardSigningPublicJwks(env2) };
    const jwks3 = { keys: cardSigningPublicJwks(env3) };
    const nowMs = Date.now();
    const body = JSON.stringify({ taskId: "t1", state: "TASK_STATE_COMPLETED" });
    const jwt = signPushRequest(body, nowMs, k1);
    expect(verifyPushRequest(jwt, body, jwks2, nowMs)).toEqual({ ok: true });
    expect(verifyPushRequest(jwt, body, jwks3, nowMs)).toEqual({ ok: true });

    const card = signCard({ name: "Replica 1", url: "https://a2a.example/rpc" }, k1);
    expect(verifyCard(card, createPublicKey({ key: jwks2.keys[0] as any, format: "jwk" }))).toBe(
      true,
    );
    expect(verifyCard(card, createPublicKey({ key: jwks3.keys[0] as any, format: "jwk" }))).toBe(
      true,
    );
  });

  it("verifies both old and new key signatures during a keyring rotation overlap window", () => {
    const oldPair = generateKeyPairSync("ed25519");
    const newPair = generateKeyPairSync("ed25519");
    const oldPem = oldPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const newPem = newPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    process.env.OMEGA_A2A_SIGNING_KEYRING = JSON.stringify({
      activeKid: "key-v2",
      keys: [
        { kid: "key-v1", privateKeyPem: oldPem },
        { kid: "key-v2", privateKeyPem: newPem },
      ],
    });
    const active = cardSigningKey();
    expect(active.kid).toBe("key-v2");
    const jwks = pushJwks();
    expect(jwks.keys).toHaveLength(2);

    const nowMs = Date.now();
    const body = JSON.stringify({ taskId: "rot-1" });
    const oldJwt = signPushRequest(body, nowMs, { privateKey: oldPair.privateKey, kid: "key-v1" });
    const newJwt = signPushRequest(body, nowMs, active);
    expect(verifyPushRequest(oldJwt, body, jwks, nowMs)).toEqual({ ok: true });
    expect(verifyPushRequest(newJwt, body, jwks, nowMs)).toEqual({ ok: true });
  });

  it("publishes only public members of configured JWKs and never echoes key material in parse errors", () => {
    const active = generateKeyPairSync("ed25519");
    const pasted = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }) as Record<
      string,
      unknown
    >;
    const previous = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" }) as Record<
      string,
      unknown
    >;
    expect(typeof pasted.d).toBe("string");
    const env: NodeJS.ProcessEnv = {
      OMEGA_A2A_SIGNING_KEYRING: JSON.stringify({
        activeKid: "active",
        keys: [
          {
            kid: "active",
            privateKeyPem: active.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
          },
          { kid: "pasted", jwk: { ...pasted, p: "x", q: "y" } },
          { kid: "rsa", jwk: { kty: "RSA", n: "abc", e: "AQAB", d: "secret" } },
        ],
      }),
      OMEGA_A2A_SIGNING_PREVIOUS_JWKS: JSON.stringify({ keys: [{ ...previous, kid: "previous" }] }),
    };
    const jwks = cardSigningPublicJwks(env);
    expect(jwks.map((key) => key.kid)).toEqual(["active", "pasted", "previous"]);
    for (const key of jwks)
      expect(Object.keys(key).sort()).toEqual(["alg", "crv", "kid", "kty", "use", "x"]);
    expect(JSON.stringify(jwks)).not.toContain(String(pasted.d));
    expect(JSON.stringify(jwks)).not.toContain(String(previous.d));
    const secretish = "MC4CAQAwBQYDK2VwBCIEI-not-json";
    for (const name of ["OMEGA_A2A_SIGNING_KEYRING", "OMEGA_A2A_SIGNING_PREVIOUS_JWKS"]) {
      let message = "";
      try {
        cardSigningPublicJwks({ [name]: `{"keys": [${secretish}` });
      } catch (error) {
        message = String((error as Error).message);
      }
      expect(message).toBe(`${name} is not valid JSON`);
    }
  });

  it("emits OMEGA_A2A_EPHEMERAL_SIGNING_KEY warning when fallback key is used with push enabled", () => {
    const warnSpy = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    const warned = warnIfEphemeralCardSigningKey("push notifications enabled");
    expect(warned).toBe(true);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("ephemeral per-process Ed25519 signing key"),
      expect.objectContaining({ code: "OMEGA_A2A_EPHEMERAL_SIGNING_KEY" }),
    );
  });
});

describe("A2A push config durability and terminal task pruning", () => {
  it("persists configs, contextId, and checkpoints across FilePushConfigStore restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-a2a-push-"));
    try {
      const file = join(dir, "scope.json");
      const store1 = new FilePushConfigStore(file);
      const saved = store1.set("task-1", {
        id: "cfg-1",
        url: "https://receiver.example/hook",
        token: "tok-1",
      });
      store1.setTaskState("task-1", { contextId: "ctx-1", checkpoint: "cp-42" });
      expect(saved.id).toBe("cfg-1");
      // A new context binding is written at once, with the checkpoint that came with it.
      expect(new FilePushConfigStore(file).getTaskState("task-1")).toEqual({
        contextId: "ctx-1",
        checkpoint: "cp-42",
      });

      // Simulate restart with a new store instance reading the same file.
      const store2 = new FilePushConfigStore(file);
      expect(store2.list("task-1")).toEqual([
        { id: "cfg-1", taskId: "task-1", url: "https://receiver.example/hook", token: "tok-1" },
      ]);
      expect(store2.getTaskState("task-1")).toEqual({ contextId: "ctx-1", checkpoint: "cp-42" });
      expect(store2.allTaskIds()).toEqual(["task-1"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("batches checkpoint updates from separate notifies into one write per window", async () => {
    const dir = mkdtempSync(join(tmpdir(), "omega-a2a-push-"));
    try {
      const file = join(dir, "scope.json");
      const store = new FilePushConfigStore(file);
      store.set("task-1", { id: "cfg-1", url: "https://receiver.example/hook" });
      const onDisk = () => new FilePushConfigStore(file).getTaskState("task-1");
      // Each notify follows an awaited read, so the updates arrive on separate turns, as in production.
      for (let i = 0; i < 20; i++) {
        store.setTaskState("task-1", { checkpoint: `cp-${i}` });
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      // No synchronous whole-file write per notify: the file still holds only the config.
      expect(onDisk()).toEqual({});
      await vi.waitFor(() => expect(onDisk()).toEqual({ checkpoint: "cp-19" }), {
        timeout: 1000,
        interval: 20,
      });
      store.setTaskState("task-1", { checkpoint: "cp-20" });
      store.flush();
      expect(onDisk()).toEqual({ checkpoint: "cp-20" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prunes configs and dispatcher generations back to zero after 10,000 terminal pushed tasks", async () => {
    const store = new MemoryPushConfigStore();
    const dispatcher = createPushDispatcher({
      store,
      now: () => 1_700_000_000_000,
      sleep: async () => {},
      lookup: async () => [{ address: "93.184.216.34", family: 4 }],
      post: async () => ({ status: 200 }),
    });
    for (let i = 0; i < 10_000; i++) {
      const taskId = `t-${i}`;
      store.set(taskId, { id: "c1", url: "https://receiver.example/hook" });
      await dispatcher.notify(taskId, { taskId, status: "TASK_STATE_COMPLETED" });
      store.pruneTask(taskId);
      dispatcher.prune(taskId);
    }
    expect(store.taskCount()).toBe(0);
    expect(dispatcher.generationCount()).toBe(0);
  });
});
