// With a rollbackStore the compensator finds the pre-write bundle and restores it, which removes the
// step's record and the one written after it; without one, compensation throws and both records stay.
import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "./rollback.ts";

test("rollbackStore decides whether a memory write can be undone", async () => {
  const result = await main();
  assert.deepEqual(result.withStore, { written: 2, undo: "compensated 1", left: 1 },
    "record-scoped rollback removes only the step's record and preserves later writes");
  assert.equal(result.withoutStore.written, 2);
  assert.match(result.withoutStore.undo, /^Durable memory_write rollback bundle memb_\w+ was not available for step remember\.$/);
  assert.equal(result.withoutStore.left, 2, "nothing was restored");
});
