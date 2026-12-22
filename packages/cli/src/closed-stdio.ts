/**
 * What a write to a closed stdout or stderr does under the `omega` command. The reader of a pipe went away (`EPIPE`),
 * or the terminal is gone (`EIO`: its window or tab closed, the ssh connection dropped, tmux ended). Any other error
 * still throws. Registered by the entry point (`index.ts`) and by the fast commands (`cli-fast-dispatch.ts`).
 */
let stdoutOwner: (() => void) | undefined;

function isClosed(stream: NodeJS.WriteStream, error: NodeJS.ErrnoException): boolean {
  return error.code === "EPIPE" || isTerminalGone(stream, error);
}

/** A read or a write failed because the terminal behind `stream` no longer exists. On a file, `EIO` is a disk error. */
export function isTerminalGone(
  stream: { readonly isTTY?: boolean },
  error: NodeJS.ErrnoException,
): boolean {
  return stream.isTTY === true && error.code === "EIO";
}

/**
 * Takes over what a closed stdout does: the chat saves its running turn before it ends the process, where every other
 * command ends at once. Called for each failed write until the returned function gives it back.
 */
export function onStdoutClosed(listener: () => void): () => void {
  stdoutOwner = listener;
  return () => {
    if (stdoutOwner === listener) stdoutOwner = undefined;
  };
}

/** stdout carries the command's result: with nobody left to read it, the command ends quietly with its own exit code. */
export function handleStdoutError(error: NodeJS.ErrnoException): void {
  if (!isClosed(process.stdout, error)) throw error;
  if (stdoutOwner !== undefined) {
    stdoutOwner();
    return;
  }
  process.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
}

/** stderr carries diagnostics: the command finishes and exits with its own code, and later writes report nothing. */
export function handleStderrError(error: NodeJS.ErrnoException): void {
  if (!isClosed(process.stderr, error)) throw error;
}
