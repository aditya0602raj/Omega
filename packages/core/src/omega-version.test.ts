import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OMEGA_VERSION_FALLBACK, omegaVersion } from "./omega-version.js";

const corePackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

describe("omegaVersion", () => {
  it("reports the release from Omega's own package.json, not a stale placeholder", () => {
    expect(omegaVersion()).toBe(corePackage.version);
    expect(omegaVersion()).not.toBe(OMEGA_VERSION_FALLBACK);
    expect(["0.0.1", "0.1.0"]).not.toContain(omegaVersion());
  });
});
