import { describe, expect, it } from "vitest";
import { hasPipedCodeReadingInterpreter } from "./sandbox-command-risk.js";
import { scanShellInvocation } from "./shell-line-wrappers.js";

/** What the words after `powershell` or `pwsh` are: the text of a command, a script file, input, or nothing to run. */
function kind(...words: readonly (string | undefined)[]): string {
  const kinds = ["powershell", "pwsh", "PowerShell.exe", "/opt/ps/pwsh", "pwsh-7.4"].map((program) => {
    const scan = scanShellInvocation([program, ...words], 1);
    if (scan.uncertain) return "unknown";
    if (scan.command !== undefined) return `text ${words[scan.command - 1]}`;
    if (scan.script !== undefined) return `script ${words[scan.script - 1]}`;
    return scan.stdin ? (scan.idle === true ? "idle" : "input") : "nothing";
  });
  expect(new Set(kinds).size).toBe(1);
  return kinds[0]!;
}

describe("the words PowerShell is given", () => {
  it.each([
    [["-Command", "Get-Date"], "Get-Date"],
    [["-c", "Get-Date"], "Get-Date"],
    [["-com", "Get-Date"], "Get-Date"],
    [["--command", "Get-Date"], "Get-Date"],
    [["-EncodedCommand", "RwBlAHQA"], "RwBlAHQA"],
    [["-e", "RwBlAHQA"], "RwBlAHQA"],
    [["-enc", "RwBlAHQA"], "RwBlAHQA"],
    [["-ec", "RwBlAHQA"], "RwBlAHQA"],
    [["Get-Date"], "Get-Date"],
    [["Get-ChildItem src"], "Get-ChildItem src"],
    [["-NoProfile", "Get-Date"], "Get-Date"],
    [["-nop", "-noni", "-nol", "Get-Date"], "Get-Date"],
    [["-ExecutionPolicy", "Bypass", "Get-Date"], "Get-Date"],
    [["-ep", "Bypass", "-w", "Hidden", "Get-Date"], "Get-Date"],
    [["-Version", "5.1", "Get-Date"], "Get-Date"],
    [["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "Get-Date"], "Get-Date"],
    [["\u2013nop", "\u2013c", "Get-Date"], "Get-Date"],
    [["-other", "Get-Date"], "-other"],
    [["-wd", "x; Get-Date"], "x; Get-Date"],
    [["build.ps1", ";", "Get-Date"], "build.ps1"],
    [["build.ps1; Get-Date"], "build.ps1; Get-Date"],
    [["& ./build.ps1"], "& ./build.ps1"],
    [["my scripts/build.ps1"], "my scripts/build.ps1"]
  ])("reads %j as the text of a command", (words, text) => {
    expect(kind(...words)).toBe(`text ${text}`);
  });

  it.each([
    [["-File", "build.ps1"], "build.ps1"],
    [["-f", "build.ps1", "-Config", "Release"], "build.ps1"],
    [["-NoProfile", "-File", "build.ps1"], "build.ps1"],
    [["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "./tools/build.ps1"], "./tools/build.ps1"],
    [["build.ps1"], "build.ps1"],
    [[".\\tools\\build.ps1"], ".\\tools\\build.ps1"],
    [["/srv/app/build.ps1"], "/srv/app/build.ps1"],
    [["-nop", "build.ps1", "-Config", "Release"], "build.ps1"]
  ])("reads %j as a script file", (words, script) => {
    expect(kind(...words)).toBe(`script ${script}`);
  });

  it("finds nothing to run where it only informs or is given no command", () => {
    for (const words of [["-Help"], ["-h", "Get-Date"], ["-?"], ["/?"], ["-File"]]) expect(kind(...words)).toBe("nothing");
    for (const words of [[], ["-Version"], ["-v"], ["-NoProfile"], ["-ep", "Bypass"]]) expect(kind(...words)).toBe("idle");
  });

  it("reads commands from its input for `-`, and does not guess a word that is not known", () => {
    for (const words of [["-"], ["-nop", "-"], ["-File", "-"]]) expect(kind(...words)).toBe("input");
    expect(kind(undefined)).toBe("unknown");
    expect(kind("-nop", undefined)).toBe("unknown");
    expect(kind("-Command")).toBe("unknown");
  });

  it("reads what is piped to it as commands, unless it was given a command or a script", () => {
    for (const line of ["cat a | powershell", "cat a | pwsh -nop", "cat a | pwsh -ExecutionPolicy Bypass", "cat a | powershell -ep Bypass -"]) expect(hasPipedCodeReadingInterpreter(line)).toBe(true);
    for (const line of ["cat a | pwsh -File build.ps1", "cat a | pwsh -nop -File build.ps1", "cat a | pwsh build.ps1"]) expect(hasPipedCodeReadingInterpreter(line)).toBe(false);
  });

  it("leaves other shells as they are", () => {
    expect(scanShellInvocation(["bash", "-o", "pipefail", "-c", "ls"], 1)).toEqual({ command: 4, stdin: false, uncertain: false });
    expect(scanShellInvocation(["bash"], 1)).toEqual({ stdin: true, uncertain: false });
  });
});
