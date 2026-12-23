import {
  FILE_READ_MAX_BYTES,
  type JsonObject,
  type JsonValue,
  type ToolExecutionContext,
} from "@omega/core";
import { describe, expect, it } from "vitest";
import { fitDelegationAnswer } from "./delegate-society-answer.js";

/** A delegation of `count` members, each with an answer of `chars` characters on several lines. */
function delegation(count: number, chars: number, failed = 0): JsonObject {
  const text = (i: number) =>
    `Area ${i} begins.\n${`line of area ${i}\n`.repeat(Math.ceil(chars / 16)).slice(0, chars)}\nArea ${i} ends.`;
  return {
    ok: true,
    completedMemberCount: count,
    completedMemberResults: Array.from({ length: count + failed }, (_, i) => ({
      societyId: "node_c1cf0625-294c-4986-9b98-4f66979ff9f2",
      memberId: `candidate-${i}`,
      subtaskId: `area-${i}`,
      status: i < count ? "succeeded" : "failed",
      ...(i < count ? {} : { error: "timed out" }),
    })),
    criterionChecks: Array.from({ length: count }, (_, i) => ({
      subtaskId: `area-${i}`,
      successCriterion: `output contains exactly "Area ${i} ends."`,
      satisfied: i !== 3,
    })),
    mergedArtifact: Array.from({ length: count }, (_, i) => text(i)).join("\n---\n"),
    mesh: { log: { messages: Array.from({ length: count }, () => "x".repeat(200)) } },
    summary: "Delegated.",
  };
}
const laneOf = (text: string) => {
  const area = /^Area (\d+) begins/u.exec(text)?.[1];
  return area === undefined ? undefined : `area-${area}`;
};
function files() {
  const written = new Map<string, string>();
  const sandbox = {
    async writeFile(path: string, content: string) {
      written.set(path, content);
    },
    async listFiles() {
      return [];
    },
  };
  return { written, context: { sandbox } as unknown as ToolExecutionContext };
}
const sizeOf = (value: JsonValue) => JSON.stringify(value).length;

describe("the answer of a delegation, as the chat's model reads it", () => {
  it("is whole while it is short, and nothing is saved", async () => {
    const { written, context } = files();
    const result = delegation(8, 8_000);
    expect(await fitDelegationAnswer(result, context, laneOf)).toBe(result);
    expect(written.size).toBe(0);
  });

  it.each([
    [80, 8_000],
    [500, 8_000],
    [2, 400_000],
  ])("of %i members with %i characters each names every one and fits", async (count, chars) => {
    const { written, context } = files();
    const result = delegation(count, chars, 2);
    const answer = (await fitDelegationAnswer(result, context, laneOf)) as Record<
      string,
      JsonValue
    >;
    expect(sizeOf(result)).toBeGreaterThan(600_000);
    expect(sizeOf(answer)).toBeLessThan(130_000);
    const merged = answer["mergedArtifact"] as string;
    const saved = [...written].filter(([name]) => name.includes("delegate_to_society"));
    for (const [path, text] of saved) {
      expect(answer["answersNote"]).toContain(path);
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(FILE_READ_MAX_BYTES);
    }
    for (let i = 0; i < count; i += 1) {
      const section = merged.split(`## area-${i}\n`)[1]!.split("\n\n## ")[0]!;
      expect(section).toContain(`Area ${i} begins.`);
      // The rest of this answer starts on the line it says, in the file.
      const where = /more characters(?: in file (\d+))? from line (\d+)\]$/u.exec(section)!;
      const full = saved[Number(where[1] ?? 1) - 1]![1];
      const shown = section.split("\n").at(-1)!.split(" … [")[0]!;
      expect(full.split("\n")[Number(where[2]) - 1]!.startsWith(shown)).toBe(true);
      expect(full).toContain(`Area ${i} ends.`);
    }
    const members = answer["completedMemberResults"] as JsonObject[];
    expect(members).toHaveLength(count + 2);
    expect(members.at(-1)).toMatchObject({ subtaskId: `area-${count + 1}`, error: "timed out" });
    expect(answer["summary"]).toBe("Delegated.");
    if (count > 3) expect(answer["criterionChecks"]).toMatchObject([{ subtaskId: "area-3" }]);
  });

  it("gives what short answers leave to the long ones", async () => {
    const { context } = files();
    const result = {
      ok: true,
      mergedArtifact: [...Array.from({ length: 50 }, () => "short"), "y".repeat(200_000)].join(
        "\n---\n",
      ),
    };
    const answer = (await fitDelegationAnswer(result, context, () => undefined)) as JsonObject;
    expect(String(answer["mergedArtifact"]).length).toBeGreaterThan(55_000);
    expect(answer["mergedArtifact"]).toContain("## answer 50\nshort\n");
  });

  it("says so when the full texts cannot be saved", async () => {
    const answer = (await fitDelegationAnswer(
      delegation(80, 8_000),
      undefined,
      laneOf,
    )) as JsonObject;
    expect(answer["answersNote"]).toContain("could not be saved");
    expect(answer["mergedArtifact"]).toContain("Area 79 begins.");
    expect(answer["mergedArtifact"]).not.toContain("from line");
  });
});
