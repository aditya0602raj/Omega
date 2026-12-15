import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLocalDeploySecrets } from "@omega/agent-server";
import { fileTuiInputHistoryStore, tuiInputHistoryFilePath } from "./tui/input-history-store.js";
import { fileFirstTouchHintStore, firstTouchHintsFilePath } from "./first-touch-hints.js";
import { fileNotifySettingsStore, notifySettingsFilePath } from "./notify-sinks.js";
import { persistUpdateCheckState } from "../update/start-notice.js";

describe("Omega home directory permissions under Ubuntu default umask 0002", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")(
    "chat home writers create OMEGA_HOME mode 0700 so local Docker deploy accepts it immediately",
    () => {
      const prevUmask = process.umask(0o002);
      try {
        const cases: Array<[string, (env: NodeJS.ProcessEnv) => void]> = [
          [
            "first-touch-hints",
            (env) => {
              fileFirstTouchHintStore(firstTouchHintsFilePath(env)).markFired("file-edited");
            },
          ],
          [
            "input-history",
            (env) => {
              fileTuiInputHistoryStore(tuiInputHistoryFilePath(env)).append("hello");
            },
          ],
          [
            "notify-sinks",
            (env) => {
              fileNotifySettingsStore(notifySettingsFilePath(env)).save({ events: {} });
            },
          ],
          [
            "start-notice",
            (env) => {
              persistUpdateCheckState(
                { lastCheck: 1765584000000, latestVersion: "1.0.1", updateAvailable: false },
                env,
              );
            },
          ],
        ];
        for (const [label, run] of cases) {
          const root = mkdtempSync(path.join(tmpdir(), `omega-umask-${label}-`));
          dirs.push(root);
          const omegaHome = path.join(root, ".omega");
          const projectRoot = path.join(root, "project");
          mkdirSync(projectRoot, { recursive: true });
          const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, OMEGA_HOME: omegaHome };
          run(env);
          const mode = statSync(omegaHome).mode & 0o777;
          expect(mode, `${label} should create OMEGA_HOME 0700 under umask 0002`).toBe(0o700);
          expect(() =>
            readLocalDeploySecrets({ projectRoot, prefix: "omega-deploy", name: "demo", env }),
          ).not.toThrow();
        }
      } finally {
        process.umask(prevUmask);
      }
    },
  );
});
