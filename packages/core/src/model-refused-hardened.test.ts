import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Every `omega` command hardens the built-in prototypes, which turns the `name` of an error into an accessor.
it("a model server that is away for a moment is asked again once the prototypes are hardened, whichever fetch sends the call", async () => {
  const fixture = fileURLToPath(
    new URL("../test/model-refused-hardened.fixture.mjs", import.meta.url),
  );
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", fixture]);
  const each = {
    startsAgain: { text: "back", calls: 2, waits: 1, received: 1 },
    reset: { text: "back", calls: 2, waits: 1, received: 2 },
    staysDown: { text: "ECONNREFUSED", calls: 4, waits: 3, received: 0 },
    noRetries: { text: "ECONNREFUSED", calls: 1, waits: 0, received: 0 },
  };
  expect(JSON.parse(stdout)).toEqual({ own: each, default: each, native: each });
});
