import type { LocalSandbox } from "@omega/core";
import { startCache } from "../compile-cache-folder.js";
import { sandboxCanWrite } from "./omega-folder.js";

/** One question per chat of this process; each answers whether that chat's commands can write Omega's home. */
const chats: (() => boolean)[] = [];

/**
 * Keeps the compile cache (compile-cache-folder.ts) only for chats whose commands cannot write it. The returned function
 * belongs after each command: it deletes the cache if the command could write it. When the process ends, the cache is
 * deleted if the commands of one of its chats could, and otherwise the folder is made, which the next start fills.
 *
 * A chat's sandbox does not change, so the question is asked once: after the first command, or at the end. It can take a
 * tenth of a second, which would delay the first screen.
 */
export function guardCompileCache(commandsCanWrite: (omegaHome: string) => boolean): () => void {
  const cache = startCache();
  if (cache === undefined) return () => {};
  let answer: boolean | undefined;
  const canWrite = (): boolean => {
    try {
      answer ??= commandsCanWrite(cache.home);
    } catch {
      answer = true;
    }
    return answer;
  };
  if (chats.push(canWrite) === 1) {
    process.once("exit", () => (chats.some((ask) => ask()) ? cache.remove() : cache.make()));
  }
  return () => {
    if (canWrite()) cache.remove();
  };
}

/**
 * The same for a second sandbox with rules of its own, which not every chat uses. Its commands count from the first one on:
 * a chat that runs none in it keeps the cache.
 */
export function guardCompileCacheFrom<T extends LocalSandbox>(sandbox: T): T {
  const run = sandbox.run.bind(sandbox);
  let check: (() => void) | undefined;
  sandbox.run = async (command) => {
    try {
      return await run(command);
    } finally {
      check ??= guardCompileCache((omegaHome) => sandboxCanWrite(sandbox, [omegaHome]));
      check();
    }
  };
  return sandbox;
}
