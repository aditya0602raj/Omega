/** Streams that should end quietly when their reader disappears. */
export interface ErrorEventStream {
  on(event: "error", listener: (error: NodeJS.ErrnoException) => void): unknown;
  readonly isTTY?: boolean;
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
 * The exit code of a program that a closed terminal ended: 128 + SIGHUP. A closed pipe had what it wanted, and that is
 * a success; a terminal that is gone cut the command off, so a script does not go on. The command may have set 0 by
 * then, because a failed write is reported on a later tick.
 */
const HANG_UP_EXIT_CODE = 129;

/**
 * Avoid turning a closed terminal or pipe into an uncaught exception. Other stream errors are
 * deliberately re-thrown so they keep their normal crash and telemetry path.
 */
export function installBrokenPipeHandlers(
  streams: readonly ErrorEventStream[],
  exit: (code: number) => void = (code) => process.exit(code),
): void {
  const handleError = (stream: ErrorEventStream, error: NodeJS.ErrnoException): void => {
    // A shutdown that is under way must not get a second hang-up from its own failed write.
    if (shutdownExits && isReaderGone(error)) return;
    if (endsAsHangup(error)) return;
    if (!isReaderGone(error)) {
      throw error;
    }
    const own = typeof process.exitCode === "number" ? process.exitCode : 0;
    exit(own === 0 && stream.isTTY === true && error.code === "EIO" ? HANG_UP_EXIT_CODE : own);
  };

  for (const stream of streams) {
    stream.on("error", (error) => handleError(stream, error));
  }
}
