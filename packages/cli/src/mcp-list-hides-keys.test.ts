import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mcpCommand } from "./mcp-command.js";

const PASSWORD = "not-real-pass7";
const PATH_KEY = "zq41notreal77ab";
const SERVERS = [
  {
    name: "db",
    command: "npx",
    args: ["-y", "server-postgres", `postgresql://app:${PASSWORD}@db.example.com/app`],
  },
  {
    name: "flag",
    command: "npx",
    args: ["thing", "--password", PASSWORD, `--api-key=${PASSWORD}`, "--port", "8080"],
    enabled: false,
  },
  { name: "zap", url: `https://mcp.example.com/s/${PATH_KEY}/mcp`, transport: "auto" },
  { name: "query", url: `https://mcp.example.com/mcp?token=${PASSWORD}`, trusted: true },
  {
    name: "plain",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/my docs"],
  },
  { name: "docs", url: "https://mcp.example.com/v1/mcp" },
  { name: "line", command: `npx thing --token=${PASSWORD}` },
];

describe("omega mcp list, get and test show no key", () => {
  let home: string;
  let file: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "omega-mcp-list-"));
    file = path.join(home, ".omega", "config.json");
    mkdirSync(path.dirname(file), { mode: 0o700 });
    writeFileSync(file, JSON.stringify({ mcpServers: SERVERS }), { mode: 0o600 });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  async function run(...args: string[]): Promise<string> {
    let text = "";
    const before = readFileSync(file, "utf8");
    await mcpCommand(args, {
      stdout: (part) => (text += part),
      env: { HOME: home, OMEGA_HOME: path.join(home, ".omega") },
      mcpClientFactory: () => {
        throw new Error("not reachable");
      },
    });
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(PATH_KEY);
    return text;
  }

  it("hides the key and keeps everything else in the text", async () => {
    const text = await run("list");
    expect(text).toContain(
      "db  →  npx -y server-postgres postgresql://[hidden]@db.example.com/[hidden]",
    );
    expect(text).toContain(
      "flag  →  npx thing --password [hidden] --api-key=[hidden] --port 8080",
    );
    expect(text).toContain("zap  →  https://mcp.example.com/[hidden]/[hidden]/mcp (auto)");
    expect(text).toContain(
      "plain  →  npx -y @modelcontextprotocol/server-filesystem [hidden]",
    );
    expect(text).toContain("docs  →  https://mcp.example.com/v1/mcp (http)");
  });

  it("keeps the fields, the names and the state in --json", async () => {
    const { servers } = JSON.parse(await run("list", "--json")) as {
      servers: Record<string, unknown>[];
    };
    expect(servers.map((item) => item.name)).toEqual(SERVERS.map((item) => item.name));
    expect(servers.map((item) => item.enabled)).toEqual([
      true,
      false,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(servers.map((item) => item.trusted)).toEqual([
      false,
      false,
      false,
      true,
      false,
      false,
      false,
    ]);
    expect(servers.map((item) => item.transport)).toEqual([
      "stdio",
      "stdio",
      "auto",
      "http",
      "stdio",
      "http",
      "stdio",
    ]);
    expect(servers.map((item) => (item.args as string[] | undefined)?.length)).toEqual([
      3,
      6,
      undefined,
      undefined,
      3,
      undefined,
      undefined,
    ]);
    expect(servers[4]).toMatchObject({ command: "npx", args: SERVERS[4]!.args });
    expect(servers[5]).toMatchObject({ url: "https://mcp.example.com/v1/mcp" });
  });

  it("hides it in get and test too", async () => {
    for (const { name } of SERVERS) {
      await run("get", name);
      await run("get", name, "--json");
      await run("test", name);
      await run("test", name, "--json");
    }
  });
  it("shows an entry with a number and null among its arguments, and masks a password that is a number", async () => {
    const args = ["-y", "srv", 5, null, "--port", 8080, "--password", 40404];
    const hand = [
      { name: "hand", command: "npx", args },
      { name: "cache", command: "redis-cli", args: ["-h", "db", "-a", 50505, 7] },
      { name: "one", command: "npx", args: "srv" },
      { name: "after", command: "npx", args: ["-y", "last-server"] },
    ];
    writeFileSync(file, JSON.stringify({ mcpServers: hand }));
    const masked = [
      [...args.slice(0, -1), "[redacted]"],
      ["-h", "db", "-a", "[redacted]", 7],
      "srv",
      ["-y", "last-server"],
    ];
    const list = await run("list");
    expect(list).toContain("hand  →  npx -y srv [hidden] [hidden] --port 8080 --password [hidden]");
    expect(list).toContain("cache  →  redis-cli -h [hidden] -a [hidden] [hidden]");
    expect(list).toContain("one  →  npx srv");
    expect(list).toContain("after  →  npx -y last-server");
    const { servers } = JSON.parse(await run("list", "--json")) as { servers: { args: unknown }[] };
    expect(servers.map((item) => item.args)).toEqual(masked);
    for (const [index, { name, command }] of hand.entries()) {
      const text = await run("get", name);
      expect(JSON.parse(text)).toMatchObject({ name, args: masked[index] });
      expect(JSON.parse(await run("get", name, "--json"))).toMatchObject({
        server: { name, args: masked[index] },
        safety: { secretValuesPrinted: false },
      });
      expect(await run("test", name)).toContain(`MCP probe "${name}"`);
      expect(await run("test", name, "--json")).not.toMatch(/40404|50505/u);
      let edited = "";
      const env = { HOME: home, OMEGA_HOME: path.join(home, ".omega") };
      const set = ["edit", name, "--set", `command=${command}`, "--json"];
      expect(await mcpCommand(set, { stdout: (part) => (edited += part), env })).toBe(0);
      expect(JSON.parse(edited)).toMatchObject({ server: { name, args: masked[index] } });
    }
  });
});
