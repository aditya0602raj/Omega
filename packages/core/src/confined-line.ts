/**
 * confined-line.ts — whether the command line being rated runs in a kernel sandbox. A variable that makes a known name start a
 * file of the project (`PATH=./bin:$PATH git status`) gives nothing there that the project's own code does not have already.
 */
let isConfined = false;

/** Whether the line being rated now runs in a kernel sandbox. Internal. */
export function ratesConfinedLine(): boolean {
  return isConfined;
}

/**
 * Rates a command line as one that runs in a kernel sandbox: `rateConfinedLine(() => classifyHardenedCommandRisk({ command }))`.
 * A variable that decides what a name starts (`PATH`, `HOME`) does not raise its risk there. `rate` must be synchronous.
 */
export function rateConfinedLine<T>(rate: () => T): T {
  const before = isConfined;
  isConfined = true;
  try {
    return rate();
  } finally {
    isConfined = before;
  }
}
