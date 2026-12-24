import { connect } from "@fixture/alpha";
export { connect, Kind } from "@fixture/alpha";
import { carrier } from "./carrier.js";

/** Beta's own thing, built on {@link connect}. */
export function betaConnect(): string {
  return connect("beta");
}

/** Returns a shape whose `boxed` type has no name here, so the checker prints it as an `import("…")` type. */
export function exposeBoxed() {
  return { extra: 1, ...carrier() };
}
