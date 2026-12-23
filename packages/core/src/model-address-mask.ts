/**
 * Keeps the name and password of a model address out of the error fetch raises for it.
 *
 * Node's fetch refuses an address that holds a name and password (`https://name:password@host/v1`) and quotes the
 * whole address in the message, and in the cause's `input` when the address does not parse. That message reaches the
 * terminal, `--json`, the trace and the saved session, so it is changed here, where the exact address is known: a
 * password can hold an `@` or a `/`, which a rule that reads free text stops at.
 */

/** The most causes read below an error; a cycle also stops the walk. */
const MAX_CAUSES = 8;

/** `send()`, with the name and password of `input` replaced in the error it fails with. Any other error is passed on as it is. */
export async function withAddressMasked(
  input: string | URL | Request,
  send: () => Promise<Response>,
): Promise<Response> {
  try {
    return await send();
  } catch (error) {
    maskAddressInError(
      error,
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    throw error;
  }
}

/** Changes the text of `error` and of its causes in place, so its class, code and identity stay. */
function maskAddressInError(error: unknown, address: string): void {
  const shown = maskedAddress(address);
  if (shown === undefined) return;
  let current = error;
  for (let depth = 0; depth < MAX_CAUSES && current instanceof Error; depth += 1) {
    for (const field of ["message", "stack", "input"] as const) {
      const text: unknown = Reflect.get(current, field);
      if (typeof text === "string" && text.includes(address))
        Reflect.set(current, field, text.split(address).join(shown));
    }
    current = current.cause;
  }
}

/** `address` with everything between its scheme and its last `@` replaced; undefined when it holds no name or password. */
function maskedAddress(address: string): string | undefined {
  const at = address.lastIndexOf("@");
  if (at < 0) return undefined;
  if (URL.canParse(address)) {
    const url = new URL(address);
    if (url.username === "" && url.password === "") return undefined; // an "@" in the path
  }
  const colon = address.indexOf(":");
  const scheme = /^https?$/i.test(address.slice(0, colon)) ? `${address.slice(0, colon)}://` : "";
  return `${scheme}[redacted]${address.slice(at)}`;
}
