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

/** The exit code of a program that a closed terminal ended: 128 + SIGHUP. */
const HANG_UP_EXIT_CODE = 129;

/**
 * stdout carries the command's result: with nobody left to read it, the command ends quietly with its own exit code. When
 * it has set none, a reader that closed its pipe (`omega help | head -2`) had what it wanted, and that is a success. A
 * terminal that is gone cut the command off: it ends as the hang-up signal ends it, so a script does not go on. The
 * command may have set 0 by then, because a failed write is reported on a later tick: its output is lost all the same.
 */
export function handleStdoutError(error: NodeJS.ErrnoException): void {
  if (!isClosed(process.stdout, error)) throw error;
  if (stdoutOwner !== undefined) {
    stdoutOwner();
    return;
  }
  const own = typeof process.exitCode === "number" ? process.exitCode : 0;
  process.exit(own === 0 && isTerminalGone(process.stdout, error) ? HANG_UP_EXIT_CODE : own);
}

/** stderr carries diagnostics: the command finishes and exits with its own code, and later writes report nothing. */
export function handleStderrError(error: NodeJS.ErrnoException): void {
  if (!isClosed(process.stderr, error)) throw error;
}
