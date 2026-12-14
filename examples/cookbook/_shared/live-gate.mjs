/**
 * Inspect stdout/stderr of a live cookbook run that exited 0 and catch silent failures:
 * failed societies/trees, call-budget refusals, or missing gated write tool calls.
 */
export function liveOutputFailure(out, err = "") {
  const combined = `${out}\n${err}`;
  if (/^status:\s*failed$/m.test(combined)) return "live output reported status: failed";
  if (/\bexecutionSucceeded=false\b/.test(combined)) return "live output reported executionSucceeded=false";
  if (/\bsucceeded=false\b/.test(combined)) return "live output reported succeeded=false";
  if (/\baccepted=false\b/.test(combined)) return "live output reported accepted=false";
  if (/\bverified=false\b/.test(combined)) return "live output reported verified=false";
  if (/Live call budget: .*refusing call/i.test(combined)) return "live run hit model call budget limit";
  if (/^WARNING: no (?:gated )?(?:write )?tool call\b/m.test(combined)) return "live run never attempted the gated tool call";
  return null;
}
