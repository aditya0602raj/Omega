import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeInteractivePrompt,
  loginCommand,
  readLine,
  type AuthCommandIo,
} from "../auth-command.js";
import { RedactedSecret } from "../connect/redacted-secret.js";
import { OmegaConnectStore } from "../connect/store.js";
import { vendorForBackend } from "../connect/vendor-metadata.js";
import {
  incompleteApiKeyReason,
  misplacedApiKey,
  pastedApiKey,
  pasteHint,
} from "./pasted-api-key.js";

const KEY = "sk-test-not-real-0000000000WXYZ";

describe("pastedApiKey", () => {
  it.each([
    ["spaces and a line end", `  ${KEY} \t\r\n`],
    ["double quotes", `"${KEY}"`],
    ["single quotes", `'${KEY}'`],
    ["quotes of a word processor", `\u201C${KEY}\u201D`],
    ["a .env line", `OPENAI_API_KEY=${KEY}`],
    ["a .env line with quotes", `OPENAI_API_KEY="${KEY}"`],
    ["a cmd line", `set OPENAI_API_KEY=${KEY}`],
    ["a PowerShell line", `$env:OPENAI_API_KEY = "${KEY}"`],
    ["a shell line", `export GITHUB_TOKEN=${KEY}`],
    ["a header", `Bearer ${KEY}`],
    ["a byte order mark", `\uFEFF${KEY}\u200B`],
  ])("takes the key out of %s", (_label, raw) => {
    expect(pastedApiKey(raw)).toBe(KEY);
  });

  it("leaves a key alone that only looks unusual", () => {
    for (const key of [
      "abc=",
      "AbC+/dEf==",
      "TOKENab==",
      'a"b',
      '{"type":"service_account","private_key":"x"}',
    ])
      expect(pastedApiKey(key)).toBe(key);
  });

  it("knows a key that is not whole, but judges no path and no local server", () => {
    for (const key of ["sk-\u2026abcd", "sk-***abcd", "sk-...abcd", "sk-abc def"]) {
      expect(incompleteApiKeyReason("openai", key), key).toBeDefined();
      expect(incompleteApiKeyReason("ollama", key), key).toBeUndefined();
    }
    expect(incompleteApiKeyReason("openai", KEY)).toBeUndefined();
    expect(incompleteApiKeyReason("vertex", "C:\\Users\\someone\\my key.json")).toBeUndefined();
  });
});

describe("omega login with a pasted key", () => {
  let home: string;
  let printed: string[];
  let sent: string[];
  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), "omega-paste-"));
    printed = [];
    sent = [];
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const stored = async (): Promise<string | undefined> =>
    (await new OmegaConnectStore({ dir: home }).load()).credentials.openai?.secret.reveal();
  /** A stand-in vendor that accepts only {@link KEY}. */
  const io = (answers: string[], extra: Partial<AuthCommandIo> = {}): AuthCommandIo => ({
    stdout: { write: (text) => (printed.push(text), true) },
    env: {},
    store: new OmegaConnectStore({ dir: home }),
    isTty: true,
    keyAttempts: 3,
    prompt: async () => answers.shift() ?? "",
    fetch: (async (_url: unknown, init?: RequestInit) => {
      const key = (init?.headers as Record<string, string>).authorization!.replace("Bearer ", "");
      sent.push(key);
      return new Response(
        key === KEY ? "{}" : '{"error":{"message":"Incorrect API key provided."}}',
        { status: key === KEY ? 200 : 401 },
      );
    }) as typeof fetch,
    ...extra,
  });

  it("asks again after an empty, a shortened and a refused key", async () => {
    expect(await loginCommand(["openai"], io(["", `"${KEY}"`]))).toBe(0);
    expect(printed.join("")).toContain(pasteHint());
    expect(sent).toEqual([KEY]);
    expect(await stored()).toBe(KEY);
    expect(await loginCommand(["openai"], io(["sk-\u2026WXYZ", "sk-wrong", KEY]))).toBe(0);
    expect(sent).toEqual([KEY, "sk-wrong", KEY]);
    expect(printed.join("")).toContain("This is not the whole key");
    expect(printed.join("")).not.toContain("offline");
  });

  it("stops at Enter and after three refused keys, with exit 1 and nothing stored", async () => {
    expect(await loginCommand(["openai"], io(["sk-wrong", "", KEY]))).toBe(1);
    const answers = ["sk-wrong1", "sk-wrong2", "sk-wrong3", KEY];
    expect(await loginCommand(["openai"], io(answers))).toBe(1);
    expect(answers).toEqual([KEY]);
    expect(await stored()).toBeUndefined();
  });

  it("asks a caller's own prompt once, as before", async () => {
    const answers = ["sk-wrong", KEY];
    const { keyAttempts: _absent, ...once } = io(answers);
    expect(await loginCommand(["openai"], once)).toBe(1);
    expect(answers).toEqual([KEY]);
  });

  it.each([[["openai", KEY]], [["openai", "--api-key", KEY]], [["--openai", KEY]]])(
    "uses the key typed in %j without a question",
    async (args) => {
      const { prompt: _none, ...script } = io([], { isTty: false });
      expect(await loginCommand(args, script)).toBe(0);
      expect(await stored()).toBe(KEY);
      expect(printed.join("")).not.toContain(KEY);
    },
  );

  it.each([
    ["an address", ["openai", "https://api.mycompany.example.com/v1"]],
    ["an email", ["openai", "someone@mycompany.example.com"]],
    ["a file", ["openai", "/Users/someone/Downloads/OpenAI-key-2.txt"]],
    ["a model", ["openai", "Meta-Llama-3.1-70B-Instruct"]],
    ["the name of a variable", ["openai", "OPENAI_API_KEY_PRODUCTION"]],
    ["a word after --api-key", ["openai", "--api-key", "someone@mycompany.example.com"]],
  ])("takes %s for no key: a stored key is unchanged", async (_label, args) => {
    const { prompt: _none, ...script } = io([], { isTty: false });
    expect(await loginCommand(["openai", "--key", KEY], script)).toBe(0);
    sent.length = 0;
    expect(await loginCommand(args, script)).toBe(1);
    expect(sent).toEqual([]);
    expect(await stored()).toBe(KEY);
  });

  it.each(["azure", "copilot", "gitlab", "openai-chatgpt", "opencode", "vertex", "ollama"])(
    "takes a word typed after %s only with --api-key",
    (name) => {
      const vendor = vendorForBackend(name);
      expect(misplacedApiKey(vendor, [name, KEY], [], vendorForBackend)).toBeUndefined();
      expect(misplacedApiKey(vendor, [name, "--api-key", KEY], [], vendorForBackend)).toBe(KEY);
    },
  );

  it("keeps the ChatGPT credential when an email is typed after its name", async () => {
    const store = new OmegaConnectStore({ dir: home });
    await store.setCredential({
      vendor: "openai-chatgpt",
      authMode: "apiKey",
      secret: new RedactedSecret(KEY, "test"),
    });
    const { prompt: _none, ...script } = io([], { isTty: false });
    expect(
      await loginCommand(["openai-chatgpt", "someone@mycompany.example.com"], script),
    ).not.toBe(0);
    expect((await store.load()).credentials["openai-chatgpt"]?.secret.reveal()).toBe(KEY);
  });

  it("needs no key for a local server", async () => {
    expect(await loginCommand(["ollama"], io([""]))).toBe(0);
    expect(printed.join("")).toContain("omega chat --backend ollama");
    expect(sent).toEqual([]);
  });
});

describe("the hidden prompt", () => {
  it("reads a key that comes with a line end before it, and never shows it", async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => input });
    const shown: string[] = [];
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    const write = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((text) => (shown.push(String(text)), true));
    try {
      const first = readLine("Key: ", { masked: true });
      input.write(`\r\n${KEY}\r\n`);
      expect(await first).toBe(KEY);
      const second = readLine("Key: ", { masked: true });
      input.write(`\r${KEY}`);
      setTimeout(() => input.write("\r"), 120);
      expect(await second).toBe(KEY);
      const third = readLine("Key: ", { masked: true });
      input.write("\r");
      expect(await third).toBe("");
    } finally {
      closeInteractivePrompt();
      write.mockRestore();
      Object.defineProperty(process, "stdin", stdin);
    }
    expect(shown.join("")).toContain("Key: ");
    expect(shown.join("")).not.toContain("0123456789");
  });
});
