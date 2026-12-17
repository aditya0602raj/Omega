import { describe, expect, it } from "vitest";
import {
  stripToolMarkup,
  toolCallBlockedNotice,
  ToolMarkupFilter,
} from "./claude-code-tool-markup.js";

// The reply reported: two tool calls, then a line waiting for results that never come.
const REPORTED = [
  "I'll look at what's in the working directory first.\n\n",
  "<function_calls>\n",
  '<invoke name="bash">\n<parameter name="command">cd ~/Desktop/trust-test-new && ls -la</parameter>\n</invoke>\n',
  '<invoke name="bash">\n<parameter name="command">cat README* package.json</parameter>\n</invoke>\n',
  "</function_calls>\n",
].join("");

describe("ToolMarkupFilter", () => {
  it("removes the reported tool calls and says once, plainly, that nothing ran", () => {
    const out = stripToolMarkup(REPORTED);
    expect(out).toContain("I'll look at what's in the working directory first.");
    expect(out).not.toMatch(/<invoke|<parameter|<\/?function_calls>|ls -la/u);
    expect(out).toContain(toolCallBlockedNotice("bash"));
    expect(out).toContain("⚠ Also asked to run `bash`; nothing ran.");
  });

  it("gives the same result however the stream is cut, down to one character per chunk", () => {
    const whole = stripToolMarkup(REPORTED);
    for (const size of [1, 2, 3, 7, 16]) {
      const filter = new ToolMarkupFilter();
      let out = "";
      for (let i = 0; i < REPORTED.length; i += size)
        out += filter.push(REPORTED.slice(i, i + size));
      out += filter.flush();
      expect(out).toBe(whole);
      expect(filter.blockedCount).toBe(2);
    }
  });

  it("passes ordinary text through unchanged, including a lone < and other tags", () => {
    for (const text of ["a < b and b > c", "use <div> here", "ends with <", "<inv is not a tag"]) {
      expect(stripToolMarkup(text)).toBe(text);
    }
  });

  it("drops a made-up tool result block and a tool call left unfinished at the end of the turn", () => {
    expect(stripToolMarkup("ok <function_results>fake output</function_results> done")).toBe(
      "ok  done",
    );
    const filter = new ToolMarkupFilter();
    const out =
      filter.push('before <invoke name="file_read"><parameter name="path">a') + filter.flush();
    expect(out).toBe(`before \n${toolCallBlockedNotice("file_read")}\n`);
  });
});
