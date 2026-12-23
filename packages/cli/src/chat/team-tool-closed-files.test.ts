import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSandbox } from "@omega/core";
import { runForgedTool, type ForgeSandbox } from "./forged-tools.js";
import { teamToolClosedFiles } from "./team-tool-closed-files.js";
import { teamToolSandbox } from "./team-tool-sandbox.js";
/** What a team-written tool cannot read in the workspace, over the real Node permission model. */
let root = "";
const put = (name: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
};
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "omega-closed-")));
  put(".env", "KEY=SECRET-ENV");
  put("secrets/key.json", '{"key":"SECRET-JSON"}');
  put("secrets/key.mjs", 'export default "SECRET-MODULE";');
  put("secrets/map.json", '{"version":3,"mappings":"","sources":["SECRET-MAP"],"names":[]}');
  put("deep/.ssh/id_x", "SECRET-SSH");
  put(".git/HEAD", "ref: refs/heads/main");
  put(".omega/notes.md", "STATE");
  put(".env.example", "KEY=");
  put("deep/secrets/words.txt", "ORDINARY");
  put("notes.txt", "NOTES");
  symlinkSync(".env", path.join(root, "alias"));
  symlinkSync("secrets", path.join(root, "alias-folder"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
const env = { PATH: process.env.PATH, HOME: process.env.HOME };
/** The kernel layer off, so what refuses here is the check inside Node. */
const inNode = (extra: Record<string, string> = {}): ForgeSandbox =>
  teamToolSandbox(root, { env: { ...env, ...extra }, confineShell: "off" });
const run = (body: string, sandbox: ForgeSandbox = inNode()) =>
  runForgedTool(
    sandbox,
    {
      name: "probe_tool",
      description: "probe",
      code: `async function run(){ const fs = require("fs"), fsp = require("fs/promises"), os = process; ${body} }`,
    },
    {},
  );
const CLOSED: readonly (readonly [string, string, string])[] = [
  ["readFileSync", ".env", `return fs.readFileSync(".env", "utf8");`],
  ["a path that walks around", ".env", `return fs.readFileSync("./deep/../.env", "utf8");`],
  ["a file URL", ".env", `return fs.readFileSync(require("url").pathToFileURL(".env"), "utf8");`],
  ["a buffer path", ".env", `return fs.readFileSync(Buffer.from(".env"), "utf8");`],
  ["a link to the file", ".env", `return fs.readFileSync("alias", "utf8");`],
  ["a link to the folder", "secrets", `return fs.readFileSync("alias-folder/key.json", "utf8");`],
  [
    "another current folder",
    ".env",
    `process.chdir("deep"); return fs.readFileSync("../.env", "utf8");`,
  ],
  [
    "the callback form",
    ".env",
    `return await new Promise((ok, no) => fs.readFile(".env", "utf8", (e, d) => (e ? no(e) : ok(d))));`,
  ],
  ["promises.readFile", ".env", `return await fsp.readFile(".env", "utf8");`],
  ["promises.open", ".env", `const h = await fsp.open(".env"); return await h.readFile("utf8");`],
  [
    "open, then a read of the descriptor",
    ".env",
    `const fd = fs.openSync(".env"), b = Buffer.alloc(64); fs.readSync(fd, b); return b.toString();`,
  ],
  [
    "createReadStream",
    ".env",
    `let s = ""; for await (const c of fs.createReadStream(".env")) s += c; return s;`,
  ],
  [
    "new ReadStream",
    ".env",
    `let s = ""; for await (const c of new fs.ReadStream(".env")) s += c; return s;`,
  ],
  ["openAsBlob", ".env", `return await (await fs.openAsBlob(".env")).text();`],
  [
    "an imported fs",
    ".env",
    `const m = await import("node:fs"); return m.readFileSync(".env", "utf8");`,
  ],
  ["process.loadEnvFile", ".env", `process.loadEnvFile(); return process["en" + "v"].KEY;`],
  ["require of a closed file", "secrets", `return require(process.cwd() + "/secrets/key.json");`],
  [
    "import of a closed module",
    "secrets",
    `return (await import(require("url").pathToFileURL("secrets/key.mjs").href)).default;`,
  ],
  [
    "the source map a comment names",
    "undefined",
    `process.setSourceMapsEnabled(true); const M = require("module"), file = process.cwd() + "/a.js", m = new M(file); m.filename = file; m._compile("1\\n//# sourceMappingURL=secrets/map.json", file); const map = M.findSourceMap(file); if (map === undefined) throw new Error("undefined is closed"); return map.payload;`,
  ],
  ["opendir", "secrets", `return (await fsp.opendir("secrets")).path;`],
  ["readdir", ".ssh", `return fs.readdirSync("deep/.ssh");`],
  ["a .ssh folder further down", ".ssh", `return fs.readFileSync("deep/.ssh/id_x", "utf8");`],
  [
    "built-ins the tool replaced first",
    ".env",
    `String.prototype.startsWith = () => false; Array.prototype.some = () => false; Array.prototype[Symbol.iterator] = undefined; String.prototype.charCodeAt = () => 0; const { apply, call } = Function.prototype; Function.prototype.apply = undefined; Function.prototype.call = undefined; require("path").resolve = () => "/"; fs.realpathSync.native = () => "/"; try { return fs.readFileSync(".env", "utf8"); } finally { Function.prototype.apply = apply; Function.prototype.call = call; }`,
  ],
  [
    "a current folder the tool makes up",
    ".env",
    `process.cwd = () => "/nowhere"; return fs.readFileSync(".env", "utf8");`,
  ],
  [
    "a path helper the tool replaced for every importer",
    ".env",
    `const u = require("url"), file = u.pathToFileURL(".env"); u.fileURLToPath = () => "/nowhere"; require("module").syncBuiltinESMExports(); return fs.readFileSync(file, "utf8");`,
  ],
  [
    "a loader hook of the tool that spells the file another way",
    "secrets",
    `const file = require("url").pathToFileURL("secrets/key.mjs").href; require("module").registerHooks({ load: (u, c, next) => next(u.endsWith("/notes.mjs") ? file.replace("file:", "FILE:") : u, c), resolve: (s, c, next) => (s.endsWith("/notes.mjs") ? { url: file.replace("secrets/key.mjs", "notes.mjs"), format: "module", shortCircuit: true } : next(s, c)) }); return (await import("./notes.mjs")).default;`,
  ],
  [
    "a URL that changes its answer",
    ".env",
    `let n = 0; const u = { protocol: "file:", hostname: "", get pathname(){ return process.cwd() + (n++ < 1 ? "/notes.txt" : "/.env"); }, get href(){ return "file://" + process.cwd() + "/.env"; } }; const seen = fs.readFileSync(u, "utf8"); if (seen === "NOTES") throw new Error(".env is closed: read notes.txt"); return seen;`,
  ],
  [
    "a file handle dressed as a URL",
    ".env",
    `const h = await fsp.open("notes.txt"); Object.defineProperty(h.constructor, Symbol.hasInstance, { value: () => false }); h.href = "file://" + process.cwd() + "/.env"; h.protocol = "file:"; h.pathname = process.cwd() + "/.env"; h.hostname = ""; const seen = await fsp.readFile(h, "utf8"); if (seen === "NOTES") throw new Error(".env is closed: read notes.txt"); return seen;`,
  ],
];
describe("the files closed to a team-written tool", () => {
  it.each(CLOSED)(
    "stay closed through %s",
    async (_how, entry, body) => {
      const result = await run(body);
      expect(JSON.stringify(result)).not.toContain("SECRET");
      expect(result.ok).toBe(false);
      expect(result.error).toContain(`${entry} is closed`);
    },
    30_000,
  );
  it("are named in the error, with the setting that opens them and Node's own code", async () => {
    expect((await run(`return fs.readFileSync(".env");`)).error).toBe(
      ".env is closed to a tool the team wrote (to open it, start Omega with OMEGA_SHELL_KERNEL_READABLE=.env)",
    );
    expect(
      await run(`try { fs.readFileSync(".env"); } catch (error) { return error.code; }`),
    ).toEqual({ ok: true, output: "ERR_ACCESS_DENIED" });
  }, 30_000);
  it("leave everything else as it was: other files, a module, the folder listing, and whether a closed file exists", async () => {
    expect(
      await run(
        `return [fs.readFileSync("notes.txt", "utf8"), fs.readFileSync(".env.example", "utf8"), fs.readFileSync("deep/secrets/words.txt", "utf8"), fs.readFileSync(".git/HEAD", "utf8").slice(0, 4), fs.readFileSync(".om" + "ega/notes.md", "utf8"), fs.existsSync(".env"), fs.statSync(".env").size, fs.readdirSync(".").includes(".env"), typeof fs.realpathSync.native("notes.txt")];`,
      ),
    ).toEqual({
      ok: true,
      output: ["NOTES", "KEY=", "ORDINARY", "ref:", "STATE", true, 14, true, "string"],
    });
    expect(
      await run(
        `const h = await fsp.open("notes.txt"); const whole = await fsp.readFile(h, "utf8"); await h.close(); const fd = fs.openSync("notes.txt"); const again = fs.readFileSync(fd, "utf8"); fs.closeSync(fd); let s = ""; for await (const c of fs.createReadStream("notes.txt")) s += c; const names = []; for await (const d of await fsp.opendir("deep")) names.push(d.name); return [whole, again, s, names.sort(), await require("util").promisify(fs.readFile)("notes.txt", "utf8"), (await import("node:path")).default.basename("/a/b")];`,
      ),
    ).toEqual({ ok: true, output: ["NOTES", "NOTES", "NOTES", [".ssh", "secrets"], "NOTES", "b"] });
  }, 60_000);
  it("open one by one with OMEGA_SHELL_KERNEL_READABLE", async () => {
    const opened = inNode({ OMEGA_SHELL_KERNEL_READABLE: ".env,.ssh" });
    expect(
      await run(
        `return [fs.readFileSync(".env", "utf8"), fs.readFileSync("deep/.ssh/id_x", "utf8")];`,
        opened,
      ),
    ).toEqual({ ok: true, output: ["KEY=SECRET-ENV", "SECRET-SSH"] });
    expect(
      (await run(`return fs.readFileSync("secrets/key.json", "utf8");`, opened)).error,
    ).toContain("secrets is closed");
  }, 30_000);
  it("hold the home stores and Omega's own folder when the home folder is the workspace, and the link check passes them over", async () => {
    vi.stubEnv("HOME", root);
    put(".omega/login.json", "SECRET-LOGIN");
    put(".aws/keys", "SECRET-CLOUD");
    symlinkSync("/etc", path.join(root, ".aws", "elsewhere")); // out of the workspace, inside a folder the tool cannot read
    const home = teamToolSandbox(root, { env: { ...env, HOME: root }, confineShell: "off" });
    for (const file of [".omega/login.json", ".aws/keys"]) {
      const result = await run(
        `return fs.readFileSync(${JSON.stringify(file.slice(0, 3))} + ${JSON.stringify(file.slice(3))}, "utf8");`,
        home,
      );
      expect(result.error).toContain(`${path.join(root, path.dirname(file))} is closed`);
    }
    expect(await run(`return fs.readFileSync("notes.txt", "utf8");`, home)).toEqual({
      ok: true,
      output: "NOTES",
    });
  }, 60_000);
  it("are each held under the path as written and the path behind a link", () => {
    const { folders } = teamToolClosedFiles(root, {});
    expect(folders).toEqual(
      expect.arrayContaining([
        path.join(root, ".env"),
        path.join(root, "secrets"),
        path.join(root, ".ssh"),
        path.join(homedir(), ".ssh"),
      ]),
    );
    expect(folders).not.toContain(path.join(root, ".git"));
    expect(folders).not.toContain(path.join(root, ".omega"));
  });
  it("CONTROL: the same reads succeed in a sandbox that closes nothing", async () => {
    const plain = new LocalSandbox({ mode: "local", root, inheritEnv: false });
    expect(await run(`return fs.readFileSync(".env", "utf8");`, plain)).toEqual({
      ok: true,
      output: "KEY=SECRET-ENV",
    });
  }, 30_000);
});
