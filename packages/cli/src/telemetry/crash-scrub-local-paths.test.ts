// Crash telemetry carries no local folder or file names (docs/public-docs/chat/telemetry.md: paths are never collected).
// These are the shapes the scrubber used to let through: Windows drive and UNC paths, the rest of a path after <home>
// or <workspace>, and folder names with spaces or non-ASCII letters.
import { describe, expect, it } from "vitest";
import { buildScrubbedCrashReport, scrubCrashText } from "./crash-scrub.js";

describe("crash scrubbing of local paths", () => {
  it("removes a Windows path on another drive and keeps Omega's own package path", () => {
    const out = scrubCrashText(
      "The module file D:\\work\\acme-payroll\\agents\\outside\\far.mjs is outside (C:\\Program Files\\nodejs\\node_modules\\@future-agi\\omega\\chunks\\cli-main.mjs:12:3).",
      { homeDir: "C:\\Users\\alice" },
    );
    for (const secret of ["acme-payroll", "far.mjs", "D:\\work", "Program Files"])
      expect(out).not.toContain(secret);
    expect(out).toBe(
      "The module file <path> is outside (<repo>/node_modules/@future-agi/omega/chunks/cli-main.mjs:12:3).",
    );
  });

  it("removes the folders after a Windows profile, as in a real ENOENT", () => {
    const out = scrubCrashText(
      "ENOENT: no such file or directory, open 'C:\\Users\\bob\\Desktop\\AmazonHack\\nexusai-agents\\.omega\\framework\\*\\omega.framework.json'",
      { homeDir: "C:\\Users\\bob" },
    );
    for (const secret of [
      "bob",
      "Desktop",
      "AmazonHack",
      "nexusai-agents",
      "omega.framework.json",
    ]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toBe("ENOENT: no such file or directory, open '<home>/<path>'");
  });

  it("removes the folders after a POSIX home and keeps the line and column", () => {
    const out = scrubCrashText(
      "    at load (/home/alice/clients/acme-payroll/agents/workflow.mjs:7:9)",
      { homeDir: "/home/alice" },
    );
    for (const secret of ["alice", "clients", "acme-payroll", "workflow.mjs"])
      expect(out).not.toContain(secret);
    expect(out).toBe("    at load (<home>/<path>:7:9)");
  });

  it("removes folder names with spaces or non-ASCII letters", () => {
    const out = scrubCrashText(
      "open 'C:\\Users\\zoé\\Documents\\Projets client\\café\\agent.ts' and '/home/zoé/文档/项目/agent.ts'",
      { homeDir: "/home/zoé" },
    );
    for (const secret of ["zoé", "Projets", "client", "café", "文档", "项目", "agent.ts"])
      expect(out).not.toContain(secret);
    expect(out).toBe("open '<home>/<path>' and '<home>/<path>'");
  });

  it("does not keep a second path that runs on after a package path (Node's ERR_REQUIRE_ESM shape)", () => {
    const esm = scrubCrashText(
      "require() of ES Module D:\\w\\node_modules\\chalk\\index.js from D:\\Client Work\\café\\app.js not supported.",
      { homeDir: "/home/alice" },
    );
    for (const secret of ["Client Work", "café", "app.js"]) expect(esm).not.toContain(secret);
    expect(esm).toBe("require() of ES Module <path> not supported.");
    const pkg = scrubCrashText(
      "load D:\\proj\\packages\\core\\a.js failed for C:\\Client Work\\acme\\b.js",
      {
        homeDir: "/home/alice",
      },
    );
    for (const secret of ["Client Work", "acme", "b.js"]) expect(pkg).not.toContain(secret);
  });

  it("removes a JSON-escaped Windows path", () => {
    const out = scrubCrashText('{"p":"C:\\\\Users\\\\x\\\\My Docs\\\\acme\\\\a.json"}', {
      homeDir: "/home/alice",
    });
    for (const secret of ["My Docs", "acme", "a.json"]) expect(out).not.toContain(secret);
    expect(out).toBe('{"p":"<path>"}');
  });

  it("removes a Windows user name with a space and the folders after it", () => {
    const out = scrubCrashText("open 'C:\\Users\\John Smith\\Desktop\\acme\\a.ts'", {
      homeDir: "C:\\Users\\other",
    });
    for (const secret of ["John", "Smith", "Desktop", "acme", "a.ts"])
      expect(out).not.toContain(secret);
    expect(out).toBe("open '<home>/<path>'");
  });

  it("removes UNC paths and the rest of a <workspace> path", () => {
    const out = scrubCrashText(
      "copy \\\\fileserver\\team share\\acme\\spec.json to /srv/acme-ws/notes/plan.md",
      { homeDir: "/home/alice", workspaceRoot: "/srv/acme-ws" },
    );
    for (const secret of ["fileserver", "team share", "acme", "spec.json", "plan.md"])
      expect(out).not.toContain(secret);
    expect(out).toBe("copy <path> to <workspace>/<path>");
  });

  it("keeps Omega's own frames under a project node_modules", () => {
    const out = scrubCrashText(
      "    at receive (C:\\Users\\bob\\proj\\node_modules\\@future-agi\\omega\\chunks\\chunk-AEKDVWUX.mjs:5098:22)",
      { homeDir: "C:\\Users\\bob" },
    );
    expect(out).toBe(
      "    at receive (<repo>/node_modules/@future-agi/omega/chunks/chunk-AEKDVWUX.mjs:5098:22)",
    );
  });

  it("leaves text that is not a path alone", () => {
    for (const text of [
      "Expected ',' or ']' after array element in JSON at position 7583 (line 304 column 1)",
      "Unknown command: setup/model. Run omega --help for the common commands",
      "--project requires a value",
      "at Module._compile (node:internal/modules/cjs/loader:1554:14)",
      "Model provider gemini-2.5-flash failed: 404",
      "bad escape \\\\u0000 in JSON and pattern /\\\\d+/",
      "google:gemini-3.5-flash at 12:30 on drive C: today",
    ]) {
      expect(scrubCrashText(text, { homeDir: "/home/alice" })).toBe(text);
    }
  });

  it("carries no local folder name in the crash report message or stack", () => {
    const error = new Error("open 'D:\\clients\\acme-payroll\\omega.agent.json' failed");
    error.stack = [
      `Error: ${error.message}`,
      "    at read (C:\\Users\\alice\\acme-payroll\\node_modules\\@future-agi\\omega\\chunks\\a.mjs:1:2)",
      "    at main (C:\\Users\\alice\\acme-payroll\\scripts\\run.mjs:3:4)",
    ].join("\n");
    const payload = JSON.stringify(
      buildScrubbedCrashReport(error, { homeDir: "C:\\Users\\alice" }),
    );
    for (const secret of ["acme-payroll", "alice", "clients", "run.mjs", "omega.agent.json"])
      expect(payload).not.toContain(secret);
    expect(payload).toContain("<repo>/node_modules/@future-agi/omega/chunks/a.mjs:1:2");
  });
});
