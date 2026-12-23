import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Every `omega` command hardens the built-in prototypes. A suite of many calls would wait at each one for a server that
// is not running, so a refused connection is not tried again there.
it("a refused model connection is tried once in an omega command, whichever fetch sends the call", async () => {
  const fixture = fileURLToPath(
    new URL("../test/model-refused-hardened.fixture.mjs", import.meta.url),
  );
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", fixture]);
  expect(JSON.parse(stdout)).toEqual({ own: 1, default: 1, native: 1 });
});
