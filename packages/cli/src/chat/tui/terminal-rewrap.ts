/**
 * Whether the terminal re-wraps the lines already on screen when its width changes. tmux and current terminals do;
 * xterm, the Linux console and GNU screen cut them instead. The patched Ink (patches/ink@6.8.0.patch, `resized`)
 * applies the same rule to count the rows the live region takes after a resize.
 */
export function terminalRewraps(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TMUX !== undefined) return true;
  return (
    env.XTERM_VERSION === undefined &&
    env.TERM !== "linux" &&
    !(env.TERM ?? "").startsWith("screen")
  );
}

/** Columns the welcome banner needs for its full, bordered form. */
const FULL_BANNER_COLUMNS = 64;

/**
 * Whether a resize should start a new screen so the banner prints in full: it was printed too narrow (`printed`
 * columns), or the terminal cut it while it was narrow. A terminal that re-wraps shows a banner printed wide as it was.
 */
export function bannerNeedsReprint(
  size: { readonly printed: number; readonly previous: number; readonly next: number },
  rewraps: boolean,
): boolean {
  if (size.next < FULL_BANNER_COLUMNS) return false;
  return (
    size.printed < FULL_BANNER_COLUMNS ||
    (!rewraps && size.previous > 0 && size.previous < FULL_BANNER_COLUMNS)
  );
}
