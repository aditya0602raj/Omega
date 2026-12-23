import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as managed from "./managed.js";
import { readOssTelemetryStatus, resolvePostHogHost } from "./index.js";

const { readManagedTelemetry, systemManagedSettingsFile } = managed;
const HOST = "https://posthog.internal.example";
let dir = "";
let file = "";

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "omega-managed-telemetry-"));
  file = path.join(dir, "managed-settings.json");
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("telemetry in managed settings", () => {
  it.each([
    [{ telemetry: { enabled: false } }, { off: true }],
    [{ telemetry: { enabled: "no" } }, { off: true }],
    [{ telemetry: false }, { off: true }],
    [[], { off: true }],
    [{ telemetry: { enabled: false, posthogHost: HOST } }, { off: true, host: HOST }],
    [{ telemetry: { posthogHost: HOST } }, { off: false, host: HOST }],
    [{ telemetry: { enabled: true } }, { off: false }],
    [{ tools: {} }, { off: false }],
  ])("%j", (settings, expected) => {
    writeFileSync(file, JSON.stringify(settings));
    expect(readManagedTelemetry({}, file)).toEqual(expected);
  });

  it("counts a file that cannot be read as off, and a missing one as nothing", () => {
    expect(readManagedTelemetry({}, file)).toEqual({ off: false });
    writeFileSync(file, '{ "telemetry": {');
    expect(readManagedTelemetry({}, file)).toEqual({ off: true });
    rmSync(file);
    mkdirSync(file);
    expect(readManagedTelemetry({}, file)).toEqual({ off: true });
  });

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "ignores a file named by the environment that root does not own",
    () => {
      const other = path.join(dir, "other.json");
      writeFileSync(other, JSON.stringify({ telemetry: { enabled: false, posthogHost: HOST } }));
      expect(readManagedTelemetry({ OMEGA_MANAGED_SETTINGS_PATH: other }, file)).toEqual({
        off: false,
      });
    },
  );

  it("looks where the CLI looks", () => {
    expect(systemManagedSettingsFile({}, "linux")).toBe("/etc/omega/managed-settings.json");
    expect(systemManagedSettingsFile({}, "darwin")).toBe(
      "/Library/Application Support/Omega/managed-settings.json",
    );
  });
});

describe("the status of the core client", () => {
  const read = () =>
    readOssTelemetryStatus({ env: {}, configDir: dir, apiKey: "test-fixture", allowInTest: true });

  it("is off when managed settings say so, and uses their host", () => {
    expect(read()).toMatchObject({ enabled: true });
    vi.spyOn(managed, "readManagedTelemetry").mockReturnValue({ off: true, host: HOST });
    expect(read()).toMatchObject({ enabled: false, source: "managed", host: HOST });
    expect(resolvePostHogHost({ env: { OMEGA_POSTHOG_HOST: "http://127.0.0.1:9" } })).toBe(
      "http://127.0.0.1:9",
    );
  });

  it("is off with OMEGA_OFFLINE=1, not with 0", () => {
    const at = (value: string) =>
      readOssTelemetryStatus({
        env: { OMEGA_OFFLINE: value },
        configDir: dir,
        apiKey: "test-fixture",
        allowInTest: true,
      });
    expect(at("1")).toMatchObject({ enabled: false, source: "env:OMEGA_OFFLINE" });
    expect(at("0")).toMatchObject({ enabled: true });
  });
});
