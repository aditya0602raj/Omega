import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensurePrivateOmegaHome, omegaHomeBase } from "./private-omega-home.js";

let base: string;
let previousUmask: number;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "omega-private-home-"));
  // Ubuntu's default: group-writable files and folders unless a mode says otherwise (OME-2601).
  previousUmask = process.umask(0o002);
});

afterEach(() => {
  process.umask(previousUmask);
  rmSync(base, { recursive: true, force: true });
});

const mode = (target: string): number => statSync(target).mode & 0o777;

describe.skipIf(process.platform === "win32")("ensurePrivateOmegaHome", () => {
  it("creates ~/.omega as 0700 under umask 0002, so a later writer cannot leave it 0775", () => {
    const home = path.join(base, "user");
    mkdirSync(home);
    ensurePrivateOmegaHome({}, home);
    const omegaHome = path.join(home, ".omega");
    expect(mode(omegaHome)).toBe(0o700);
    // What chat's own writers do next: folders with no mode, under the same umask.
    mkdirSync(path.join(omegaHome, "sessions"), { recursive: true });
    expect(mode(omegaHome)).toBe(0o700);
  });

  it("creates a custom OMEGA_HOME, and its missing parents, privately", () => {
    const custom = path.join(base, "state", "omega");
    ensurePrivateOmegaHome({ OMEGA_HOME: custom }, path.join(base, "unused"));
    expect(mode(custom)).toBe(0o700);
    expect(mode(path.dirname(custom))).toBe(0o700);
  });

  it("leaves an existing home as it is", () => {
    const omegaHome = path.join(base, ".omega");
    mkdirSync(omegaHome);
    chmodSync(omegaHome, 0o755);
    ensurePrivateOmegaHome({}, base);
    expect(mode(omegaHome)).toBe(0o755);
  });

  it("resolves OMEGA_HOME, ignoring a blank value", () => {
    expect(omegaHomeBase({ OMEGA_HOME: "  " }, "/home/u")).toBe(path.join("/home/u", ".omega"));
    expect(omegaHomeBase({ OMEGA_HOME: "/srv/omega" }, "/home/u")).toBe(path.resolve("/srv/omega"));
  });
});
