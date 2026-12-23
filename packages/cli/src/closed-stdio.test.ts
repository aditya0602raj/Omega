import { afterEach, describe, expect, it, vi } from "vitest";
import { handleStderrError, handleStdoutError, onStdoutClosed } from "./closed-stdio.js";

const failed = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });

/** Runs `check` with stdout and stderr reported as a terminal, or as a file. */
function withTerminal(isTTY: boolean, check: () => void): void {
  const streams = [process.stdout, process.stderr].map((stream) => ({
    stream,
    saved: Object.getOwnPropertyDescriptor(stream, "isTTY"),
  }));
  for (const { stream } of streams)
    Object.defineProperty(stream, "isTTY", { value: isTTY, configurable: true });
  try {
    check();
  } finally {
    for (const { stream, saved } of streams) {
      if (saved === undefined) Reflect.deleteProperty(stream, "isTTY");
      else Object.defineProperty(stream, "isTTY", saved);
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a closed stdout or stderr", () => {
  it.each(["EPIPE", "EIO"])(
    "ends a command quietly when its terminal is gone (%s), unless something took it over",
    (code) => {
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      withTerminal(true, () => {
        let taken = 0;
        const release = onStdoutClosed(() => {
          taken += 1;
        });
        handleStdoutError(failed(code));
        expect(taken).toBe(1);
        expect(exit).not.toHaveBeenCalled();
        release();
        handleStdoutError(failed(code));
        expect(taken).toBe(1);
        expect(exit).toHaveBeenCalledTimes(1);
        expect(() => handleStderrError(failed(code))).not.toThrow();
        expect(exit).toHaveBeenCalledTimes(1);
      });
    },
  );

  it.each([
    { stream: "a closed pipe", isTTY: false, code: "EPIPE", ends: 0 },
    { stream: "a terminal that is gone", isTTY: true, code: "EIO", ends: 129 },
  ])(
    "ends a command cut off by $stream with $ends, or with the failure code it had set",
    (closed) => {
      const saved = process.exitCode;
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
      try {
        withTerminal(closed.isTTY, () => {
          process.exitCode = undefined;
          handleStdoutError(failed(closed.code));
          process.exitCode = 0; // it finished its work, but its last output failed
          handleStdoutError(failed(closed.code));
          process.exitCode = 2;
          handleStdoutError(failed(closed.code));
        });
      } finally {
        process.exitCode = saved;
      }
      expect(exit.mock.calls).toEqual([[closed.ends], [closed.ends], [2]]);
    },
  );

  it("still reports a disk error of a redirected stream, and any other error", () => {
    withTerminal(false, () => {
      expect(() => handleStdoutError(failed("EIO"))).toThrow("EIO");
      expect(() => handleStderrError(failed("EIO"))).toThrow("EIO");
      expect(() => handleStdoutError(failed("ENOSPC"))).toThrow("ENOSPC");
    });
    withTerminal(true, () => {
      expect(() => handleStderrError(failed("ENOSPC"))).toThrow("ENOSPC");
    });
  });
});
