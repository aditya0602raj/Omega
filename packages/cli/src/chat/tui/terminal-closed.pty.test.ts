/**
 * Closing the terminal while a turn runs saves that turn. The real `omega chat` from this source tree (tsx) runs in a
 * pseudo-terminal (scripts/tui-e2e/pty_bridge.py) that the test closes, as closing a window does: the chat gets its
 * hang-up signal and every later write to the terminal fails. The model is an Ollama stand-in on 127.0.0.1.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ENTRY = path.join(CLI_ROOT, "src", "index.ts");
const BRIDGE = path.join(CLI_ROOT, "scripts", "tui-e2e", "pty_bridge.py");
const TSX_LOADER = createRequire(path.join(CLI_ROOT, "package.json")).resolve("tsx");
const MODEL = "stub-model:latest";
const QUESTION = "count the harbour lights";
const CUT_OFF = "[cut off: the chat closed before this turn finished]";
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let server: Server;
let root = "";
/** Whether the stand-in has received the question of the test that runs now. */
let asked = false;

function chunk(delta: object, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: "c1", model: MODEL, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

/** Streams a reply that takes a minute; a message that says `with a command` gets a slow shell call first. */
async function answer(response: ServerResponse, raw: string): Promise<void> {
  const body = JSON.parse(raw) as {
    readonly stream?: boolean;
    readonly messages?: readonly { readonly role?: string; readonly content?: unknown }[];
  };
  if (body.stream !== true) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "c1",
        model: MODEL,
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
      }),
    );
    return;
  }
  asked ||= raw.includes(QUESTION);
  response.writeHead(200, { "content-type": "text/event-stream" });
  if (raw.includes("with a command") && !body.messages!.some((m) => m.role === "tool")) {
    const call = {
      name: "shell",
      arguments: JSON.stringify({ command: "touch started; sleep 60" }),
    };
    response.write(chunk({ role: "assistant", content: "Lamp 0. " }));
    response.write(
      chunk({ tool_calls: [{ index: 0, id: "t1", type: "function", function: call }] }),
    );
    response.end(`${chunk({}, "tool_calls")}data: [DONE]\n\n`);
    return;
  }
  for (let i = 0; i < 120 && !response.destroyed; i += 1) {
    response.write(chunk({ role: "assistant", content: `Lamp ${i}. ` }));
    await sleep(500);
  }
  response.end(`${chunk({}, "stop")}data: [DONE]\n\n`);
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "omega-terminal-closed-"));
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (part: Buffer) => {
      raw += part.toString("utf8");
    });
    request.on("end", () => {
      if (request.method === "POST") {
        void answer(response, raw);
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ models: [{ name: MODEL, model: MODEL }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

function startChat(flags: readonly string[]): {
  readonly bridge: ChildProcessWithoutNullStreams;
  readonly work: string;
  readonly until: (done: () => boolean, what: string, timeoutMs?: number) => Promise<void>;
  readonly output: () => string;
  readonly exited: Promise<string>;
} {
  const base = mkdtempSync(path.join(root, "machine-"));
  const work = path.join(base, "work");
  for (const dir of ["home", "work", "brain", "tmp"]) mkdirSync(path.join(base, dir));
  const argv = [process.execPath, "--no-warnings", "--import", pathToFileURL(TSX_LOADER).href];
  const chat = ["chat", "--backend", "ollama", "--model", MODEL, "--no-onboarding"];
  const bridge = spawn(
    "python3",
    [
      ...["-I", BRIDGE, "100", "30", "--", ...argv, ENTRY, ...chat],
      ...["--trust-directory", "trusted", ...flags],
    ],
    {
      cwd: work,
      env: {
        PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
        HOME: path.join(base, "home"),
        OMEGA_HOME: path.join(base, "home", ".omega"),
        OMEGA_BRAIN_DIR: path.join(base, "brain"),
        TMPDIR: `${path.join(base, "tmp")}/`,
        TERM: "xterm-256color",
        LANG: "en_US.UTF-8",
        TSX_TSCONFIG_PATH: path.join(CLI_ROOT, "tsconfig.json"),
        OLLAMA_HOST: `127.0.0.1:${(server.address() as AddressInfo).port}`,
        OMEGA_TELEMETRY: "0",
        OMEGA_MODELS_DEV_REFRESH: "0",
        OMEGA_NO_UPDATE_CHECK: "1",
        FUTURE_AGI_LICENSE_URL: "http://127.0.0.1:9",
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "127.0.0.1",
      },
    },
  );
  let output = "";
  bridge.stdout.on("data", (part: Buffer) => {
    output += part.toString("utf8");
  });
  let status = "";
  bridge.stderr.on("data", (part: Buffer) => {
    status += part.toString("utf8");
  });
  return {
    bridge,
    work,
    output: () => output,
    exited: new Promise((resolve) => bridge.on("close", () => resolve(status.trim()))),
    until: async (done, what, timeoutMs = 30_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!done()) {
        if (Date.now() > deadline)
          throw new Error(`timed out waiting for ${what}; the output:\n${output.slice(-3_000)}`);
        await sleep(50);
      }
    },
  };
}

function savedSessions(work: string): string {
  const records = path.join(work, ".omega", "chat-sessions.v2", "records");
  if (!existsSync(records)) return "";
  return readdirSync(records)
    .map((name) => readFileSync(path.join(records, name), "utf8"))
    .join("\n");
}

describe.skipIf(process.platform === "win32")("closing the terminal while a turn runs", () => {
  it.each([
    { when: "while the reply streams", flags: [], message: QUESTION, command: false },
    {
      when: "in full screen while the reply streams",
      flags: ["--fullscreen"],
      message: QUESTION,
      command: false,
    },
    {
      when: "during a shell command",
      flags: ["--yolo"],
      message: `${QUESTION} with a command`,
      command: true,
    },
  ])(
    "$when saves the question and the reply so far",
    async ({ flags, message, command }) => {
      const chat = startChat(flags);
      try {
        await chat.until(() => chat.output().includes("type a task"), "the message box", 240_000);
        // On a busy machine the keys typed while the chat still starts can go missing: type until the question arrives.
        asked = false;
        for (let attempt = 0; attempt < 5 && !asked; attempt += 1) {
          await sleep(1_500);
          for (const ch of message) chat.bridge.stdin.write(ch);
          await sleep(500);
          chat.bridge.stdin.write("\r");
          for (let waited = 0; waited < 20_000 && !asked; waited += 100) await sleep(100);
        }
        await chat.until(
          () =>
            command
              ? existsSync(path.join(chat.work, "started"))
              : chat.output().includes("Lamp 2."),
          command ? "the shell command" : "a part of the reply",
          60_000,
        );
        chat.bridge.kill("SIGHUP"); // the bridge closes the terminal
        expect(await chat.exited).toBe(`EXIT ${129 << 8}`);
        const saved = savedSessions(chat.work);
        expect(saved).toContain(QUESTION);
        expect(saved).toContain("Lamp 0.");
        expect(saved).toContain(CUT_OFF);
      } finally {
        chat.bridge.stdin.end();
        await Promise.race([chat.exited, sleep(10_000)]);
      }
    },
    360_000,
  );
});
