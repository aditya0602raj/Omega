/**
 * The answer of a `delegate_to_society` call as the chat's model reads it. A team can have any number of members, and
 * their answers together can be longer than the model's context: a turn that got them whole ended there, and nothing the
 * members found was shown. An answer over the limit below is saved whole in a file, as a long command output is, and
 * the model gets the beginning of each member's answer, with the line of the file where the rest starts.
 */
import {
  FILE_READ_MAX_BYTES,
  spillCommandOutput,
  type JsonObject,
  type JsonValue,
  type ToolExecutionContext,
} from "@omega/core";

/** An answer up to this many characters (about 25,000 tokens) goes to the model as it is. */
const WHOLE_ANSWER_CHARS = 100_000;
/** What the members' texts share in a longer one. */
const SHOWN_CHARS = 60_000;
/** The most any other field of a longer one keeps. */
const FIELD_CHARS = 8_000;
/** Between the members' answers in `mergedArtifact` (core's roll-up). */
const SEPARATOR = "\n---\n";

const sizeOf = (value: JsonValue | undefined): number => JSON.stringify(value ?? null).length;

/**
 * `result` when it is short enough, else its shorter form. `laneOf` names the part of the plan whose member gave a text,
 * when it is known.
 */
export async function fitDelegationAnswer(
  result: JsonValue,
  context: ToolExecutionContext | undefined,
  laneOf: (text: string) => string | undefined,
): Promise<JsonValue> {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return result;
  if (sizeOf(result) <= WHOLE_ANSWER_CHARS) return result;
  const answer = { ...(result as JsonObject) } as Record<string, JsonValue>;
  const merged = answer["mergedArtifact"];
  if (typeof merged === "string")
    Object.assign(answer, await shortAnswers(merged, context, laneOf));
  if (Array.isArray(answer["completedMemberResults"]))
    answer["completedMemberResults"] = answer["completedMemberResults"].map(shortMember);
  if (Array.isArray(answer["criterionChecks"]))
    answer["criterionChecks"] = answer["criterionChecks"].filter(
      (check) => (check as JsonObject | null)?.["satisfied"] !== true,
    );
  for (const [key, value] of Object.entries(answer)) {
    if (KEPT.has(key) || sizeOf(value) <= FIELD_CHARS) continue;
    const kept = Array.isArray(value) ? firstOf(value) : [];
    answer[key] = Array.isArray(value)
      ? [...kept, `… ${value.length - kept.length} more left out`]
      : "left out: too long";
  }
  return answer;
}

/** What says who worked, how it ended and what to tell the user: never cut. */
const KEPT: ReadonlySet<string> = new Set([
  "mergedArtifact",
  "answersNote",
  "completedMemberResults",
  "criterionChecks",
  "admission",
  "roleFormation",
  "message",
  "summary",
]);

/** A member that did its part needs only its name; one that did not keeps its reason. */
function shortMember(member: JsonValue): JsonValue {
  const { subtaskId, memberId, status, ...rest } = Object.assign(
    Object.create(null) as Record<string, JsonValue>,
    member as JsonObject,
  );
  return status === "succeeded"
    ? { subtaskId: subtaskId ?? null, status }
    : {
        subtaskId: subtaskId ?? null,
        memberId: memberId ?? null,
        status: status ?? null,
        ...Object.fromEntries(
          Object.entries(rest)
            .filter(([key]) => key !== "societyId")
            .map(([key, value]) => [
              key,
              typeof value === "string" ? value.slice(0, 500) : (value ?? null),
            ]),
        ),
      };
}

function firstOf(values: readonly JsonValue[]): JsonValue[] {
  const kept: JsonValue[] = [];
  let size = 0;
  for (const value of values) {
    size += sizeOf(value);
    if (size > FIELD_CHARS) break;
    kept.push(value);
  }
  return kept;
}

/** The beginning of each answer, and where the rest is. */
async function shortAnswers(
  merged: string,
  context: ToolExecutionContext | undefined,
  laneOf: (text: string) => string | undefined,
): Promise<{ readonly mergedArtifact: string; readonly answersNote: string }> {
  const answers = merged.split(SEPARATOR);
  const share = Math.max(80, Math.floor(shareFor(answers)));
  // As many files as it takes for `file_read` to open each of them.
  const files = [{ text: "", bytes: 0, line: 1 }];
  const sections = answers.map((text, index) => {
    const heading = `## ${laneOf(text) ?? `answer ${index + 1}`}\n`;
    const section = `${heading}${text}\n\n`;
    const bytes = Buffer.byteLength(section, "utf8");
    if (files.at(-1)!.bytes > 0 && files.at(-1)!.bytes + bytes > FILE_READ_MAX_BYTES)
      files.push({ text: "", bytes: 0, line: 1 });
    const file = files.at(-1)!;
    const head = text.slice(0, share);
    const at = file.line + head.split("\n").length; // the line the cut is on, after the heading
    file.text += section;
    file.bytes += bytes;
    file.line += section.split("\n").length - 1;
    return { heading, head, rest: text.length - head.length, file: files.length - 1, at };
  });
  const paths: (string | undefined)[] = [];
  for (const file of files) paths.push(await saved(file.text, context));
  const mergedArtifact = sections
    .map(({ heading, head, rest, file, at }) => {
      const where =
        paths[file] === undefined
          ? ""
          : `${files.length > 1 ? ` in file ${file + 1}` : ""} from line ${at}`;
      return `${heading}${head}${rest === 0 ? "" : ` … [${rest} more characters${where}]`}`;
    })
    .join("\n\n");
  const known = paths.flatMap((path, i) =>
    path === undefined ? [] : [files.length > 1 ? `${path} (file ${i + 1})` : path],
  );
  const first = paths.find((path) => path !== undefined);
  return {
    mergedArtifact,
    answersNote:
      first === undefined
        ? "The members' answers are too long to give whole, and the full texts could not be saved. Say so, and delegate fewer parts at a time for the details you need."
        : `The members' answers are too long to give whole. mergedArtifact has the beginning of each; the full texts are in ${known.join(", ")}. Read what you need with file_read {"path": ${JSON.stringify(first)}, "offset": <line>}.`,
  };
}

/** How many characters each answer may show, so that all of them fill `SHOWN_CHARS`: short ones leave theirs to the rest. */
function shareFor(answers: readonly string[]): number {
  let left = SHOWN_CHARS;
  let share = left / answers.length;
  const lengths = answers.map((text) => text.length).sort((a, b) => a - b);
  for (const [index, length] of lengths.entries()) {
    share = left / (lengths.length - index);
    if (length > share) break;
    left -= length;
  }
  return share;
}

async function saved(
  text: string,
  context: ToolExecutionContext | undefined,
): Promise<string | undefined> {
  if (context?.sandbox === undefined) return undefined;
  const { savedTo } = await spillCommandOutput(context.sandbox, text, {
    tool: "delegate_to_society",
    stream: "stdout",
    budget: 1_000,
    readToolName: "file_read",
    readLimitBytes: FILE_READ_MAX_BYTES,
    redactSecrets: context.redactToolResultSecrets === true,
  });
  return savedTo;
}
