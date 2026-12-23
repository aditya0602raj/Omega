import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyMcpFailure } from "./chat/mcp-failure-hints.js";
import { formatMcpTestReport } from "./chat/mcp-probe.js";
import { mcpCommand } from "./mcp-command.js";
import { shownMcpCommand, shownMcpServer, shownMcpUrl } from "./mcp-shown-server.js";
import { detectMigrationSources } from "./migrate/detect.js";
import { buildMigrationPlan } from "./migrate/plan.js";

const stdio = (line: string): string => {
  const [command, ...args] = line.split(" ");
  return shownMcpServer({ command: command!, args });
};

/** The row of the migration preview for a `.mcp.json` with this one server. */
function previewed(server: object): string {
  const workspace = mkdtempSync(path.join(tmpdir(), "omega-shown-server-"));
  try {
    writeFileSync(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { s: server } }));
    const env = { HOME: path.join(workspace, "home") };
    const plan = buildMigrationPlan(detectMigrationSources({ workspaceRoot: workspace, env }));
    return plan.rows.map((row) => row.detail).join("\n");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

describe("how an MCP server's command is shown", () => {
  it.each([
    "npx -y @modelcontextprotocol/server-filesystem@2026.8.31 /Users/me/Documents /tmp",
    "/usr/local/bin/node ./dist/server.mjs --stdio --port 8080 --log-level debug",
    "uvx --from some-package some-server --transport stdio",
    "uv run --directory /home/me/project server.py",
    "python3 -m some_server --timeout 30s",
    "docker run -i --rm -e GITHUB_TOKEN ghcr.io/acme/some-server:1.2 stdio",
    "cmd /c npx -y some-server",
    "some-server --url https://mcp.example.test:8443/v1/mcp",
    "npx some-server --token ${SOME_TOKEN} --verbose",
  ])("shows a program, its options and plain settings: %s", (line) => {
    expect(stdio(line)).toBe(line);
  });

  it.each([
    ["fetcher -su admin:pwFAKE https://a.test/x", "fetcher -su [hidden] https://a.test/[hidden]"],
    ["fetcher -sSu admin:pwFAKE https://a.test/mcp", "fetcher -sSu [hidden] https://a.test/mcp"],
    ["fetcher -uadmin:pwFAKE https://a.test/mcp", "fetcher -u[hidden] https://a.test/mcp"],
    ["redis-cli -h db -a pwFAKE", "redis-cli -h [hidden] -a [hidden]"],
    ["sqlcmd -S db -U sa -P pwFAKE", "sqlcmd -S [hidden] -U [hidden] -P [hidden]"],
    ["ldapsearch -D cn=admin -w pwFAKE", "ldapsearch -D [hidden] -w [hidden]"],
    ["mysql -uroot -ppwFAKE", "mysql -u[hidden] -p[hidden]"],
    ["mysql -ppwfake", "mysql -p[hidden]"],
    ["srv --pw pwFAKE", "srv --pw [hidden]"],
    ["srv --pw=pwFAKE", "srv --pw=[hidden]"],
    ["srv --db-pass:pwFAKE", "srv --db-pass:[hidden]"],
    ["srv --pin 123456", "srv --pin [hidden]"],
    ["srv --port pwFAKE", "srv --port [hidden]"],
    ["srv --password-file pwFAKE", "srv --password-file [hidden]"],
    ["srv --password --pwFAKE", "srv --password [hidden]"],
    ["srv -p -pwFAKE", "srv -p [hidden]"],
    ["srv -p https://pwFAKE", "srv -p [hidden]"],
    ["srv -k /pwFAKE/x", "srv -k [hidden]"],
    ["srv -p $pwFAKE", "srv -p [hidden]"],
    ["srv admin pwFAKE", "srv [hidden] [hidden]"],
    ["srv FAKE_PW_1", "srv [hidden]"],
    ["srv --pin -FAKE", "srv --pin [hidden]"],
    ["srv --db postgres://u:pwFAKE#x@db.test/x", "srv --db postgres://[hidden]"],
    ["srv --db postgres://u:pw@a.test/FAKE/@db.test/x", "srv --db postgres://[hidden]"],
    ["srv --db postgres://u:pwFAKE/@db.test/x", "srv --db postgres://[hidden]"],
    ["srv --db postgres://u:pwFAKE@db.test/x", "srv --db postgres://[hidden]@db.test/[hidden]"],
    ["env API_TOKEN=pwFAKE srv", "env API_TOKEN=[hidden] srv"],
    ["docker run -e DB=pwFAKE img", "docker run -e DB=[hidden] img"],
    ["docker run -eDB=pwFAKE img", "docker run -e[hidden] img"],
  ])("hides every other value: %s", (line, shown) => {
    expect(stdio(line)).toBe(shown);
  });

  it.each([
    ["sh", "-c"],
    ["/bin/bash", "-lc"],
    ["bash", "-ec"],
    ["cmd", "/c"],
    ["powershell", "-Command"],
  ])("says that a shell runs a script, and shows none of it: %s %s", (command, flag) => {
    const shown = `${command} ${flag} [a script, not shown]`;
    const script = "fetcher -su admin:pwFAKE https://a.test/x | srv";
    expect(shownMcpServer({ command, args: [flag, script, "pwFAKE"] })).toBe(shown);
    expect(shownMcpServer({ command: "env", args: ["A=pwFAKE", command, flag, script] })).toBe(
      `env A=[hidden] ${shown}`,
    );
  });

  it("shows of a command that is more than a program only the program", () => {
    expect(shownMcpCommand("API_TOKEN=pwFAKE srv")).toBe("API_TOKEN=[hidden]");
    expect(shownMcpCommand("srv --token pwFAKE")).toBe("srv [hidden]");
    expect(shownMcpCommand("/x/srv?token=pwFAKE")).toBe("[hidden]");
    expect(shownMcpCommand("srv\u001b[2K")).toBe("[hidden]");
    expect(shownMcpCommand("C:\\Program Files\\nodejs\\npx.cmd")).toBe(
      "C:\\Program Files\\nodejs\\npx.cmd",
    );
  });

  it.each([
    [
      "https://mcp.example.test/v1/mcp?team=pwFAKE",
      "https://mcp.example.test/v1/mcp?team=[hidden]",
    ],
    ["https://mcp.example.test/s/pwFAKE/mcp", "https://mcp.example.test/[hidden]/[hidden]/mcp"],
    ["http://localhost:3000/sse#pwFAKE", "http://localhost:3000/sse#[hidden]"],
    ["https://u:pwFAKE@mcp.example.test/sse", "https://[hidden]@mcp.example.test/sse"],
    ["https://u:pw?FAKE@mcp.example.test/sse", "https://[hidden]"],
    ["https://u:pw.x@FAKE/@mcp.example.test/sse", "https://[hidden]"],
    ["https://pw.x/FAKE@mcp.example.test/sse", "https://[hidden]"],
    ["https://pwFAKE", "https://[hidden]"],
    ["//u:pwFAKE@mcp.example.test", "[hidden]"],
  ])("shows of an address the host and the known parts of its path: %s", (url, shown) => {
    expect(shownMcpUrl(url)).toBe(shown);
  });

  it("is what the migration preview shows", () => {
    expect(previewed({ command: "redis-cli", args: ["-a", "pwFAKE"] })).toContain(
      "stdio: redis-cli -a [hidden] (",
    );
    expect(
      previewed({ command: "sh", args: ["-c", "fetcher -su a:pwFAKE https://a.test"] }),
    ).toContain("stdio: sh -c [a script, not shown]");
    expect(previewed({ url: "https://mcp.example.test/pwFAKE/mcp" })).toContain(
      "http: https://mcp.example.test/[hidden]/mcp (",
    );
    // The names to replace by hand are names, and not a value that starts with "$" or a default.
    const both = previewed({ command: "srv", args: ["-p", "$pwFAKE", "${TEAM:-pwFAKE}"] });
    expect(both).toContain("replace by hand: ${TEAM} (");
    expect(both).not.toContain("pwFAKE");
  });
});

describe("the messages that show an MCP server", () => {
  it("omega mcp add, connect and list show no value of an option or an address; list --json keeps its fields", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "omega-shown-list-"));
    const mcp = async (...args: string[]): Promise<string> => {
      let text = "";
      const stdout = (chunk: string): void => {
        text += chunk;
      };
      expect(await mcpCommand(args, { env: { OMEGA_HOME: home }, stdout })).toBe(0);
      return text;
    };
    try {
      const url = "https://u:pwFAKE@mcp.example.test/mcp?token=pwFAKE";
      const shown = "https://[hidden]@mcp.example.test/mcp?token=[hidden]";
      const args = ["-h", "db", "-a", "pwFAKE"];
      await mcp("add", "db", "redis-cli", "--", ...args);
      expect(await mcp("add", "a", "--url", url)).toContain(
        `Added remote MCP server 'a' → ${shown} (http,`,
      );
      expect(await mcp("connect", "--name", "b", "--url", url)).toContain(
        `Connected remote MCP server 'b' → ${shown} (http,`,
      );
      const list = await mcp("list");
      expect(list).toContain("• db  →  redis-cli -h [hidden] -a [hidden]   [gated]");
      expect(list).toContain(`• a  →  ${shown} (http)   [gated]`);
      expect(list).not.toContain("pwFAKE");
      expect(JSON.parse(await mcp("list", "--json")).servers).toMatchObject([
        { command: "redis-cli", args },
        { url },
        { url },
      ]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("omega mcp test and a failure in chat show none either", () => {
    const probe = {
      transport: "stdio",
      connected: true,
      latencyMs: 1,
      toolCount: 0,
      toolNames: [],
    } as const;
    const server = { name: "db", command: "redis-cli", args: ["-a", "pwFAKE"] };
    expect(formatMcpTestReport(server, probe, "user", {})).toContain(
      "transport: stdio · redis-cli -a [hidden]\n",
    );
    const missing = classifyMcpFailure(
      { name: "s", placeholderEnvKeys: [], command: "TOKEN=pwFAKE srv" },
      "spawn x ENOENT",
      {},
    );
    expect(missing.headline).toContain('command "TOKEN=[hidden]" not found on PATH');
    const page = { name: "s", placeholderEnvKeys: [], url: "https://mcp.example.test/pwFAKE" };
    expect(
      classifyMcpFailure(page, "Unexpected token '<', \"<!doctype\" is not valid JSON", {})
        .headline,
    ).toContain("https://mcp.example.test/[hidden] answered, but not with MCP");
  });
});
