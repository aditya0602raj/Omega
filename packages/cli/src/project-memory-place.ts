/**
 * Where a file in a project's `.omega/` really lies. A folder that came from elsewhere can bring `.omega/`, or a file in it, as a link to any place of
 * this computer.
 *
 * No `@omega/core` import: the chat fast start loads this before anything else.
 */
import { lstatSync, readlinkSync } from "node:fs";
import path from "node:path";

/** As many as Linux follows. */
const MOST_LINKS = 40;

export interface PlaceOfFile {
  /** The path without links; what is not there yet keeps its name. */
  readonly place: string;
  /** When the newest of the links that led there was made or changed (ms); undefined when there was none. */
  readonly linkedAt?: number;
}

/** Follows the names in `rest`, one after the other, from the folder `from`, which has no link in it. Undefined when that does not end, or cannot be read. */
export function placeOf(from: string, rest: string): PlaceOfFile | undefined {
  const names = rest.split(path.sep);
  let at = from;
  let linkedAt: number | undefined;
  let links = 0;
  try {
    for (let name = names.shift(); name !== undefined; name = names.shift()) {
      if (name === "" || name === ".") continue;
      if (name === "..") {
        at = path.dirname(at);
        continue;
      }
      const next = path.join(at, name);
      const info = lstatSync(next, { throwIfNoEntry: false });
      if (info === undefined || !info.isSymbolicLink()) {
        at = next;
        continue;
      }
      links += 1;
      if (links > MOST_LINKS) return undefined;
      // On Windows a copied link keeps its change time.
      const changed =
        process.platform === "win32" ? Math.max(info.ctimeMs, info.birthtimeMs) : info.ctimeMs;
      linkedAt = Math.max(linkedAt ?? 0, changed);
      const written = readlinkSync(next);
      // Windows shortens `x\..` by name; elsewhere it is the folder above the one that `x` really leads to.
      const target = process.platform === "win32" ? path.normalize(written) : written;
      const { root } = path.parse(target);
      if (path.isAbsolute(target)) at = root;
      names.unshift(...target.slice(path.isAbsolute(target) ? root.length : 0).split(path.sep));
    }
  } catch {
    return undefined;
  }
  return linkedAt === undefined ? { place: at } : { place: at, linkedAt };
}
