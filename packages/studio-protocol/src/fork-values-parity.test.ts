import { describe, expect, it } from "vitest";
import { parseStudioThreadStateUpdate } from "./fork.js";

describe("parseStudioThreadStateUpdate non-object entrypoint values", () => {
  it("accepts scalar and array JSON values for Functional API entrypoints", () => {
    expect(parseStudioThreadStateUpdate({ values: "hello", asNode: "entry" })).toEqual({
      values: "hello",
      asNode: "entry",
    });
    expect(parseStudioThreadStateUpdate({ values: 42, asNode: "entry" })).toEqual({
      values: 42,
      asNode: "entry",
    });
    expect(parseStudioThreadStateUpdate({ values: [1, "two"], asNode: "entry" })).toEqual({
      values: [1, "two"],
      asNode: "entry",
    });
  });

  it("still rejects empty object values and null values", () => {
    expect(() => parseStudioThreadStateUpdate({ values: {} })).toThrow();
    expect(() => parseStudioThreadStateUpdate({ values: null })).toThrow();
  });
});
