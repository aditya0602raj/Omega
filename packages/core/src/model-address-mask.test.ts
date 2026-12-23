import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { withAddressMasked } from "./model-address-mask.js";
import { globalModelFetch } from "./model-http-fetch.js";

async function failure(send: Promise<unknown>): Promise<Error & { cause?: unknown }> {
  try {
    await send;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a failure");
}

/** Every text an error carries, its stack, causes and own fields included. */
function allText(error: unknown): string {
  const parts: string[] = [];
  for (let current = error; current instanceof Error; current = current.cause) {
    parts.push(
      current.message,
      current.stack ?? "",
      JSON.stringify(current),
      ...Object.values(current).map(String),
    );
  }
  return parts.join("\n");
}

describe("the address in a failed model request", () => {
  it.each([
    ["name:hidden-word", "Request cannot be constructed from a URL that includes credentials: "],
    ["name:at@hidden-word", "Request cannot be constructed from a URL that includes credentials: "],
    [
      "name:comma,hidden-word",
      "Request cannot be constructed from a URL that includes credentials: ",
    ],
    [":hidden-word", "Request cannot be constructed from a URL that includes credentials: "],
    ["hidden-word", "Request cannot be constructed from a URL that includes credentials: "],
    ["name:slash/hidden-word", "Failed to parse URL from "],
    ["name:hash#hidden-word", "Failed to parse URL from "],
  ])("shows no name or password for %s", async (userinfo, words) => {
    const error = await failure(
      globalModelFetch()(`http://${userinfo}@127.0.0.1:9/v1/chat/completions`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe(`${words}http://[redacted]@127.0.0.1:9/v1/chat/completions`);
    expect(allText(error)).not.toContain("hidden-word");
  });

  it("leaves a refused connection exactly `fetch failed`", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const error = await failure(
      globalModelFetch()(`http://127.0.0.1:${port}/v1`, { method: "POST", body: "{}" }),
    );
    expect(error.message).toBe("fetch failed");
    expect((error.cause as { code?: string }).code).toBe("ECONNREFUSED");
  });

  it("passes the same error on, and keeps an address whose only `@` is in its path", async () => {
    const address = "http://host.example/v1/models/m@001";
    const thrown = new Error(`no answer from ${address}`);
    expect(await failure(withAddressMasked(address, () => Promise.reject(thrown)))).toBe(thrown);
    expect(thrown.message).toBe(`no answer from ${address}`);
  });
});
