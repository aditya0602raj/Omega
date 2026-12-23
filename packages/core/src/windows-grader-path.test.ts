// Whether a verifier's command or path reaches the grader's folder, with the Windows path rules. There is no Windows disk
// here, so every answer comes from the words alone.
import { afterAll, describe, expect, it, vi } from "vitest";

const realPlatform = vi.hoisted(() => {
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  return platform;
});
vi.mock("node:path", async (original) => {
  const { win32 } = await original<typeof import("node:path")>();
  return { ...win32, default: win32 };
});

import { touchesGraderPath } from "./contract-verifier.js";

afterAll(() => Object.defineProperty(process, "platform", { value: realPlatform }));

const ROOT = "C:\\work\\proj";
const touches = (text: string, grader = `${ROOT}\\tests`) =>
  touchesGraderPath(text, [grader], ROOT);

const INSIDE = [
  "tests",
  "tests\\check.py",
  "tests/check.py",
  "Tests\\Check.py",
  "src\\..\\tests\\check.py",
  "tests.\\check.py",
  "C:\\work\\proj\\tests\\check.py",
  "c:/WORK/proj/Tests/check.py",
  "\\\\?\\C:\\work\\proj\\tests\\check.py",
  "cat C:\\work\\proj\\tests\\check.py",
  'cat "c:\\work\\proj\\tests\\check.py"',
  "cat C:\\\\work\\\\proj\\\\tests\\\\check.py",
  "type c:/work/proj/tests/check.py",
  "cat /c/work/proj/tests/check.py",
  "type C:\\work\\proj\\tests.\\check.py",
  "dir C:\\work\\proj\\tests",
];
const OUTSIDE = [
  "src\\a.txt",
  "testsuite\\a.py",
  "C:\\work\\proj\\testsuite\\a.py",
  "cat C:\\work\\proj\\testsuite\\a.py",
  "cat src\\a.txt",
  "D:\\work\\proj\\tests\\a.py",
  ".",
];

describe("the grader's folder on Windows", () => {
  it.each(INSIDE)("%s reaches it", (text) => expect(touches(text)).toBe(true));
  it.each(OUTSIDE)("%s does not", (text) => expect(touches(text)).toBe(false));
  it("covers a grader folder on another drive or a share", () => {
    expect(touches("type d:\\graders\\check.py", "D:\\graders")).toBe(true);
    expect(touches("type \\\\server\\share\\graders\\check.py", "\\\\server\\share\\graders")).toBe(
      true,
    );
    expect(touches("\\\\SERVER\\share\\graders\\check.py", "\\\\server\\share\\graders")).toBe(
      true,
    );
  });
});
