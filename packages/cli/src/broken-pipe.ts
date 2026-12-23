/** Streams that should end quietly when their reader disappears. */
export interface ErrorEventStream {
  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): unknown;
}

/** A closed pipe (EPIPE) or a gone terminal (EIO): the reader went away; nothing is wrong with the command. */
export function isReaderGone(error: NodeJS.ErrnoException): boolean {
  return error.code === "EPIPE" || error.code === "EIO";
}

let shutdownExits = false;

/** The chat's shutdown has a time limit and exits by itself: a gone reader must not cut it short. */
export function leaveExitToShutdown(): void {
  shutdownExits = true;
}

/**
 * A closed terminal can fail a write (EIO) before its SIGHUP arrives. A command that handles SIGHUP, such as the
 * full-screen chat, then ends as on that signal, after it has saved. False when nothing handles it.
 */
export function endsAsHangup(error: NodeJS.ErrnoException): boolean {
  return error.code === "EIO" && process.emit("SIGHUP", "SIGHUP");
}

/**
 * Avoid turning a closed terminal or pipe into an uncaught exception. Other stream errors are
 * deliberately re-thrown so they keep their normal crash and telemetry path.
 */
export function installBrokenPipeHandlers(
  streams: readonly ErrorEventStream[],
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const handleError = (error: NodeJS.ErrnoException): void => {
    // A shutdown that is under way must not get a second hang-up from its own failed write.
    if (shutdownExits && isReaderGone(error)) return;
    if (endsAsHangup(error)) return;
    if (!isReaderGone(error)) {
      throw error;
    }
    exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  };

  for (const stream of streams) {
    stream.on("error", handleError);
  }
}

/**
 * Node sets the terminal back to its normal mode when a readline question ends. On a terminal that is already gone the
 * interface reports that as `setRawMode EIO`, which nothing handled. The interface still closes, so its question ends
 * as at the end of the input. Any other error still throws.
 */
export function endWithClosedTerminal(readline: ErrorEventStream): void {
  readline.on("error", (error) => {
    if (!isReaderGone(error)) {
      throw error;
    }
  });
}
