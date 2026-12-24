import { describe, expect, it } from "vitest";
import { checkedRunSpec } from "../run-spec-file.js";
import {
  declaredExitReason,
  exitNoteOf,
  noteExitError,
  noteExitReason,
  takeExitNote,
  withExitReason,
} from "./exit-reason.js";
import { isExpectedCliUserError } from "./schema.js";

const PRIVATE_WORDS = "zebrawords";

function coded(code: string, cause?: unknown): Error {
  return Object.assign(
    new Error(`${PRIVATE_WORDS} ${code}`, cause === undefined ? {} : { cause }),
    { code },
  );
}

describe("why a command failed", () => {
  it("reads the status, the code or the class of the error, or of what caused it", () => {
    const wrapped = new TypeError("fetch failed", { cause: coded("ECONNREFUSED") });
    const cases: ReadonlyArray<readonly [unknown, string, number?]> = [
      [Object.assign(new Error("x"), { status: 401 }), "refused_by_vendor", 401],
      [Object.assign(new Error("x"), { status: 429 }), "rate_limit", 429],
      [Object.assign(new Error("x"), { statusCode: 503 }), "vendor_error", 503],
      [Object.assign(new Error("x"), { status: 504 }), "timeout", 504],
      [
        new Error("x", { cause: Object.assign(new Error("y"), { status: 403 }) }),
        "refused_by_vendor",
        403,
      ],
      [wrapped, "network"],
      [coded("ENOENT"), "file_not_found"],
      [coded("ENOSPC"), "store_not_writable"],
      [coded("EADDRINUSE"), "port_in_use"],
      [new DOMException("stop", "AbortError"), "cancelled"],
      [new DOMException("late", "TimeoutError"), "timeout"],
      [new Error("Usage: omega subagent replay <sessionId>"), "usage"],
      [new Error("Unknown command: chta"), "usage"],
      [new TypeError("undefined is not a function"), "other"],
      ["text only", "other"],
      [undefined, "other"],
    ];
    for (const [error, reason, httpStatus] of cases) {
      const note = exitNoteOf(error);
      expect([note.reason, note.httpStatus]).toEqual([reason, httpStatus]);
    }
  });

  it("does not guess from words in the message, such as the name of a file", () => {
    for (const name of [
      "timeout-agent.json",
      "cancelled.json",
      "401.json",
      "network rate limit.json",
    ]) {
      expect(exitNoteOf(new Error(`could not use ${name}`)).reason).toBe("other");
    }
  });

  it("ends on errors that cause each other", () => {
    const first = new Error("first");
    const second = new Error("second", { cause: first });
    first.cause = second;
    expect(exitNoteOf(first).reason).toBe("other");
  });

  it("keeps the error as it is, and a refusal with a stated reason is not a crash", () => {
    const refusal = withExitReason(new Error("Unknown subagent session: subagent_0"), "usage");
    expect(refusal.message).toBe("Unknown subagent session: subagent_0");
    expect(refusal.name).toBe("Error");
    expect(Object.keys(refusal)).toEqual([]);
    expect(isExpectedCliUserError(refusal)).toBe(true);
    // Core says the same when the record of a running session is gone. That stays a crash.
    expect(isExpectedCliUserError(new Error("Unknown subagent session: subagent_0"))).toBe(false);
  });

  it("takes a refused agent spec for a refusal, and a fault in the check for a crash", () => {
    const thrown = (value: unknown): unknown => {
      try {
        return checkedRunSpec(value);
      } catch (error) {
        return error;
      }
    };
    expect(declaredExitReason(thrown({}))).toBe("invalid_spec");
    const fail = (): never => {
      throw new TypeError("fault");
    };
    const broken = new Proxy({}, { get: fail, has: fail, getOwnPropertyDescriptor: fail });
    expect(thrown(broken)).toBeInstanceOf(TypeError);
    expect(declaredExitReason(thrown(broken))).toBeUndefined();
  });

  it("gives each note once", () => {
    expect(takeExitNote()).toBeUndefined();
    noteExitReason("no_key");
    expect(takeExitNote()?.reason).toBe("no_key");
    expect(takeExitNote()).toBeUndefined();
    noteExitError(coded("ENOENT"));
    expect(takeExitNote()?.reason).toBe("file_not_found");
  });
});
