/** What the terminal does to its lines on a resize. The rule is in the patched Ink, which counts rows with it. */
export { terminalOnResize } from "ink";

/** Columns the welcome banner needs for its full, bordered form. */
const FULL_BANNER_COLUMNS = 64;

/**
 * Whether a resize should start a new screen so the banner prints in full: it was printed too narrow (`printed`
 * columns), or the terminal is known to have cut it (`cuts`) while it was narrow. A terminal that re-wraps shows a
 * banner printed wide as it was.
 */
export function bannerNeedsReprint(
  size: { readonly printed: number; readonly previous: number; readonly next: number },
  cuts: boolean,
): boolean {
  if (size.next < FULL_BANNER_COLUMNS) return false;
  return (
    size.printed < FULL_BANNER_COLUMNS ||
    (cuts && size.previous > 0 && size.previous < FULL_BANNER_COLUMNS)
  );
}
