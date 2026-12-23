import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBaselineBashTools, LocalSandbox, type JsonObject } from "./index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const FILES = [".env", ".env.local", "api/.env", "api/.env.local", "web/.env", "keys/.ssh/id"];
function project(): string {
  const root = mkdtempSync(path.join(tmpdir(), "omega-allowed-reads-"));
  dirs.push(root);
  for (const file of FILES) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), `MARK=${file}\n`);
  }
  return root;
}
const sandboxOf = (root: string, allowedReads?: readonly string[], hint?: string): LocalSandbox =>
  new LocalSandbox({
    mode: "local",
    root,
    antiLeak: {
      forbiddenPaths: [".env"],
      forbiddenNames: [".env", ".env.*", ".ssh"],
      ...(allowedReads !== undefined ? { allowedReads } : {}),
      ...(hint !== undefined ? { readRefusalHint: (file) => `${hint} ${file}` } : {}),
    },
  });
const sh = (line: string) => ({ command: "bash", args: ["-c", line] });
const tools = createBaselineBashTools({ loginShell: false });
const found = async (sandbox: LocalSandbox, input: JsonObject): Promise<string[]> => {
  const grep = tools.find((tool) => tool.name === "grep")!;
  const result = (await grep.execute(
    { pattern: "MARK", includeHidden: true, includeIgnored: true, ...input },
    { sandbox } as never,
  )) as Record<string, unknown>;
  return [...String(result["matches"]).matchAll(/MARK=(\S+)/gu)].map((match) => match[1]!).sort();
};
const readable = async (sandbox: LocalSandbox): Promise<string[]> => {
  const files: string[] = [];
  for (const file of FILES) {
    const read = await sandbox.readFile(file).then(
      () => true,
      () => false,
    );
    const shown = await sandbox.run(sh(`cat ${file}`)).then(
      (r) => r.stdout.includes("MARK"),
      () => false,
    );
    expect(shown, `the shell and ${file}`).toBe(read);
    if (read) files.push(file);
  }
  return files;
};

describe("antiLeak.allowedReads", () => {
  it("opens what it lists for file reads, searches and commands alike", {
    timeout: 60_000,
  }, async () => {
    const root = project();
    for (const [allowed, expected] of [
      [[], []],
      [[".env.local"], [".env.local", "api/.env.local"]],
      [[".env.*"], [".env.local", "api/.env.local"]],
      [[".env"], ["api/.env", "web/.env"]],
      [["api/.env"], ["api/.env"]],
      [["./.env"], [".env"]],
      [["keys/.ssh"], ["keys/.ssh/id"]],
      [[path.join(root, "web/.env")], ["web/.env"]],
    ] as const) {
      const sandbox = sandboxOf(root, allowed);
      expect(await readable(sandbox), String(allowed)).toEqual(expected);
      expect(await found(sandbox, {}), `grep with ${String(allowed)}`).toEqual(
        [...expected].sort(),
      );
    }
  });

  it("follows the rule of readOnlyNames for commands", { timeout: 60_000 }, async () => {
    const root = project();
    const sandbox = sandboxOf(root, [".env.local"]);
    const file = "api/.env.local";
    writeFileSync(path.join(root, "show.js"), 'console.log("MARK=" + process.env.MARK);');
    await expect(sandbox.writeFile(file, "new")).rejects.toThrow("protected path");
    for (const line of [
      `cat ${file}`,
      `grep M ${file} | head -1`,
      `cat < ${file}`,
      "cat api/.env.l* > copy.txt; cat copy.txt",
      `node --env-file=${file} show.js`,
      `node --env-file ${file} show.js && cat ${file}`,
    ]) {
      expect((await sandbox.inspectCommand(sh(line))).unresolved, line).toEqual([]);
      expect((await sandbox.run(sh(line))).stdout, line).toContain(`MARK=${file}`);
    }
    for (const line of [
      `rm ${file}`,
      `cat ${file}; rm ${file}`,
      `mv ${file} other`,
      `sed -i s/M/N/ ${file}`,
      `truncate -s0 ${file}`,
      "find api -name .env.local -delete",
      `echo ${file} | xargs rm`,
      `while read -r f; do rm "$f"; done <<< ${file}`,
      `echo | awk '{print > "${file}"}'`,
      `exec 3<>${file}; echo new >&3`,
      `cat ${file} .env`,
    ])
      await expect(sandbox.run(sh(line)), line).rejects.toThrow("protected path");
    // It may do either, or only creates and writes the file: for the caller to ask about.
    for (const line of [
      `node --env-file=${file} -e 1`,
      `node --env-file=${file} show.js ${file}`,
      `python3 -c "print(open('${file}').read())"`,
      `node -e 'require("fs").rmSync("${file}")'`,
      `sort -o ${file} web/.env.example`,
      `rm $(echo ${file})`,
      `echo new > ${file}`,
      `echo new | tee ${file}`,
    ]) {
      const { refusal, unresolved } = await sandbox.inspectCommand(sh(line));
      expect([refusal, unresolved.some((entry) => entry.path === file)], line).toEqual([
        undefined,
        true,
      ]);
    }
    // `source` asks for a reason of its own: the shell runs the file.
    const sourced = await sandbox.inspectCommand(sh(`set -a; . ./${file}; set +a`));
    expect([sourced.refusal, sourced.unresolved.length > 0]).toEqual([undefined, true]);
    expect(await sandbox.readFile(file)).toBe(`MARK=${file}\n`);
  });

  it("judges a link by where it leads", async () => {
    const root = project();
    mkdirSync(path.join(root, "links"));
    symlinkSync("../.env", path.join(root, "links", ".env.local"));
    symlinkSync("../api/.env.local", path.join(root, "links", "plain"));
    const sandbox = sandboxOf(root, [".env.local"]);
    await expect(sandbox.readFile("links/.env.local")).rejects.toThrow("protected path");
    await expect(sandbox.run(sh("cat links/.env.local"))).rejects.toThrow("protected path");
    expect(await found(sandbox, { path: "links" })).not.toContain(".env");
    expect(await sandbox.readFile("links/plain")).toBe("MARK=api/.env.local\n");
    await expect(
      sandboxOf(root, ["links/.env.local"]).readFile("links/.env.local"),
    ).rejects.toThrow("protected path");
  });

  it("adds readRefusalHint to a refused read, and to no refused write", async () => {
    const sandbox = sandboxOf(project(), undefined, "Allow");
    await expect(sandbox.readFile("api/.env")).rejects.toThrow(
      /protected path: api\/\.env\. Allow api\/\.env$/u,
    );
    await expect(sandbox.run(sh("cat api/.env"))).rejects.toThrow("Allow api/.env");
    await expect(sandbox.writeFile("api/.env", "x")).rejects.toThrow(
      /protected path: api\/\.env$/u,
    );
    const listed = sandboxOf(project(), ["api/.env"], "Allow");
    const refused = await listed.run(sh("mv api/.env x")).catch((error: Error) => error.message);
    expect(refused).toContain("It may be read and not changed");
    expect(refused).not.toContain("Allow");
  });

  it("counts for nothing when it holds an entry of another kind", async () => {
    const root = project();
    for (const entry of ["", "*", "/", ".", "./", "..", "../x"])
      expect(
        await readable(sandboxOf(root, [entry])).catch((error: Error) => error.message),
        entry,
      ).not.toContain(".env");
  });
});
