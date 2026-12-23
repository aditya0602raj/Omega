import { describe, expect, it } from "vitest";
import { modelProviderHttpError } from "./model-provider-http-error.js";
import { createCapabilityScorerProvider } from "./society-default-bidder.js";
import type { SocietyWorkerExecutorContext } from "./society-runtime.js";
import { runSocietyTree, type Charter, type SocietyTreeResult } from "./society-tree.js";
import type { ModelProvider } from "./types.js";

/** A run that ends with parts open is gone on with: the finished parts are kept, and only the others are given out. */

const candidates = [
  { id: "a", name: "A", capabilities: "research explore" },
  { id: "b", name: "B", capabilities: "implement" },
  { id: "c", name: "C", capabilities: "package review" },
];
const part = (id: string, dependsOn: readonly string[] = []) => ({
  id,
  objective: dependsOn.length > 0 ? `join the answers (${id})` : `explain topic ${id}`,
  role: dependsOn.length > 0 ? "package" : "explore",
  dependsOn,
  successCriterion: `covers ${id}`,
});
const ids = Array.from({ length: 10 }, (_, index) => `t${index + 1}`);
const flat = ids.map((id) => part(id));
const joined = [...flat, part("end", ids)];
const answer = (id: string): string => `The answer to ${id}.`;

interface Ran {
  readonly result: SocietyTreeResult;
  /** Every part a member worked on, in order. */
  readonly runs: readonly string[];
  /** Every planning request. */
  readonly plans: readonly string[];
  /** The answers the joining part was given each time it ran. */
  readonly joins: readonly (readonly string[])[];
}

/** One tree run. `member` gives a part's answer; it gets how often the part ran before. */
async function run(
  plan: readonly ReturnType<typeof part>[],
  member: (id: string, before: number) => string,
  { again = [], depth = 2 }: { again?: readonly ReturnType<typeof part>[]; depth?: number } = {},
): Promise<Ran> {
  const runs: string[] = [];
  const plans: string[] = [];
  const joins: (readonly string[])[] = [];
  const decompositionProvider: ModelProvider = {
    id: "planner",
    supports: ["text"],
    generate: async (request) => {
      const text = request.messages.map((message) => String(message.content)).join("\n");
      if (!text.includes("planner for a society")) return { content: "analyst, writer, checker" };
      plans.push(text);
      const subtasks = plans.length === 1 ? plan : again;
      return { content: JSON.stringify({ mode: "society", rationale: "parts", subtasks }) };
    },
  };
  const workerExecutor = async (input: {
    subtaskId: string;
    context: SocietyWorkerExecutorContext;
  }): Promise<string> => {
    const before = runs.filter((id) => id === input.subtaskId).length;
    runs.push(input.subtaskId);
    if (input.context.dependencyHandoffs.length > 0)
      joins.push(input.context.dependencyHandoffs.map((handoff) => handoff.artifact ?? ""));
    return member(input.subtaskId, before);
  };
  const charter: Charter = {
    goal: "Compare the topics",
    successCriteria: ["done"],
    budget: { steps: 100, depthRemaining: depth },
    authorityScope: ["inspect"],
  };
  const result = await runSocietyTree(
    charter,
    candidates,
    {},
    {
      runtimeOptions: {
        decompositionProvider,
        workerExecutor,
        emergenceProvider: createCapabilityScorerProvider(),
      },
    },
  );
  return { result, runs, plans, joins };
}

const failing =
  (bad: readonly string[], times: number) =>
  (id: string, before: number): string => {
    if (bad.includes(id) && before < times) throw new Error("fetch failed");
    return answer(id);
  };
const timesIn = (text: string, piece: string): number => text.split(piece).length - 1;

describe("a society run that ends with parts open", () => {
  it("runs only the failed parts again, without a second plan, and keeps each answer once", async () => {
    const { result, runs, plans } = await run(flat, failing(["t2", "t7"], 1));
    expect(plans).toHaveLength(1);
    expect(runs).toHaveLength(12);
    expect(runs.slice(10).sort()).toEqual(["t2", "t7"]);
    expect(result.rootResult.succeeded).toBe(true);
    for (const id of ids) expect(timesIn(result.rootResult.mergedArtifact, answer(id))).toBe(1);
    const [helper] = [...result.rootResult.subResults.values()];
    expect(helper!.runResult.continues).toEqual({
      societyId: result.rootResult.runResult.societyId,
      subtaskIds: ids.filter((id) => id !== "t2" && id !== "t7"),
    });
    expect(
      result.events.find((event) => event.metadata?.trigger === "grow-on-struggle")?.metadata,
    ).toMatchObject({
      partsOpen: 2,
      partsKept: 8,
    });
  });

  it("gives the part that joins them the answers of both runs", async () => {
    const { result, runs, plans, joins } = await run(joined, failing(["t2", "t7"], 1));
    expect(plans).toHaveLength(1);
    expect(runs).toHaveLength(13);
    expect(joins).toEqual([ids.map(answer)]);
    expect(result.rootResult.succeeded).toBe(true);
    expect(timesIn(result.rootResult.mergedArtifact, answer("t1"))).toBe(1);
  });

  it("names what is still open when a part fails again, and carries the answers of every run on", async () => {
    const { result, runs, plans } = await run(joined, failing(["t2"], 9), { again: [part("t2")] });
    expect(plans).toHaveLength(1);
    expect(runs).toHaveLength(11); // the plan's ten, then t2 again; the joining part waits for it
    expect(result.rootResult.succeeded).toBe(false);
    const [helper] = [...result.rootResult.subResults.values()];
    expect(helper!.runResult.unfinishedSubtasks?.map(({ subtaskId }) => subtaskId).sort()).toEqual([
      "end",
      "t2",
    ]);
    expect(timesIn(result.rootResult.mergedArtifact, answer("t1"))).toBe(1);
  });

  it("plans a part again that failed as written twice, that part alone, and joins it with the rest", async () => {
    const { result, runs, plans, joins } = await run(
      joined,
      (id, before) => {
        if ((id === "t2" && before < 9) || (id === "t7" && before === 0))
          throw new Error("fetch failed");
        return answer(id);
      },
      { again: [part("first half"), part("second half")], depth: 4 },
    );
    expect(plans).toHaveLength(2);
    expect(plans[1]).toContain("explain topic t2");
    for (const id of ids.filter((id) => id !== "t2"))
      expect(plans[1]).not.toMatch(new RegExp(`topic ${id}\\b`));
    expect(runs.slice(10)).toEqual(
      expect.arrayContaining(["t2", "t7", "again-first half", "again-second half", "end"]),
    );
    expect(runs).toHaveLength(15);
    expect(joins).toHaveLength(1);
    expect([...joins[0]!].sort()).toEqual(
      [...ids.filter((id) => id !== "t2"), "again-first half", "again-second half"]
        .map(answer)
        .sort(),
    );
    expect(result.rootResult.succeeded).toBe(true);
  });

  const refusal = (status: number) =>
    modelProviderHttpError("gateway", new Response('{"error":"not this one"}', { status }));
  it.each([
    ["gave no answer", undefined],
    ["the model refused with a 400", refusal(400)],
    ["the model refused with a 413", refusal(413)],
    ["the model refused with a 422", refusal(422)],
    ["is too long for the model", new Error("prompt is too long: 215402 tokens > 200000 maximum")],
  ])("plans a part again at once that %s", async (_name, failure) => {
    const error = await failure;
    const member = (id: string): string => {
      if (id !== "t3") return answer(id);
      if (error !== undefined) throw error;
      return "";
    };
    const { result, runs, plans } = await run(flat, member, {
      again: [part("smaller"), part("other")],
    });
    expect(plans).toHaveLength(2);
    expect(runs.slice(10).sort()).toEqual(["again-other", "again-smaller"]);
    expect(result.rootResult.succeeded).toBe(true);
    expect(result.rootResult.mergedArtifact).toContain(answer("again-smaller"));
  });

  it.each([403, 500])("runs a part again as written after a %i from the model", async (status) => {
    const error = await refusal(status);
    const { result, runs, plans } = await run(flat, (id, before) => {
      if (id === "t3" && before === 0) throw error;
      return answer(id);
    });
    expect(plans).toHaveLength(1);
    expect(runs.slice(10)).toEqual(["t3"]);
    expect(result.rootResult.succeeded).toBe(true);
  });

  it("runs a joining part again that was given an answer which was not accepted", async () => {
    const { runs, joins } = await run(
      joined,
      (id, before) => (id === "t3" && before === 0 ? "" : answer(id)),
      {
        again: [part("x"), part("y")],
      },
    );
    expect(runs.filter((id) => id === "end")).toHaveLength(2);
    expect(joins.at(-1)).toContain(answer("again-x"));
  });
});
