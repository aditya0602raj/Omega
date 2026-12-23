import { statSync } from "node:fs";
import { loadSavedWorkflows } from "./saved-workflows.js";
import { liveSkills, loadSkillPacks, resolveSkillsStorePath, skillCommandName } from "./skills-registry.js";
import { SLASH_NAMES_AFTER_1_9_0 } from "./tui/slash-newer-commands.js";

/** A skill or a saved workflow whose name is also that of a built-in newer than 1.9.0. */
export interface OwnSlashCommand {
  readonly name: string;
  readonly summary: string;
  readonly kind: "skill" | "workflow";
}

/**
 * Reads those commands, in the order the chat runs them. Saved workflows load once, as they do for the chat; the
 * skills are read again when their file has changed.
 */
export function ownSlashCommandReader(workspaceRoot: string, env: NodeJS.ProcessEnv): () => readonly OwnSlashCommand[] {
  const workflows = loadSavedWorkflows(workspaceRoot, (token) => !SLASH_NAMES_AFTER_1_9_0.has(token), { env })
    .accepted.map(({ command, summary }): OwnSlashCommand => ({ name: command, summary, kind: "workflow" }));
  const taken = new Set(workflows.map(({ name }) => name));
  let stamp: string | undefined;
  let commands: readonly OwnSlashCommand[] = workflows;
  return () => {
    const file = statSync(resolveSkillsStorePath(workspaceRoot), { throwIfNoEntry: false });
    const now = file === undefined ? "none" : `${file.mtimeMs} ${file.size} ${file.ino}`;
    if (now === stamp) return commands;
    stamp = now;
    const skills = file === undefined ? [] : liveSkills(loadSkillPacks(workspaceRoot, env)).flatMap(({ skill }): OwnSlashCommand[] => {
      const name = skillCommandName(skill);
      return name !== undefined && SLASH_NAMES_AFTER_1_9_0.has(name) && !taken.has(name)
        ? [{ name, summary: `skill: ${skill.description}`, kind: "skill" }]
        : [];
    });
    commands = [...workflows, ...skills];
    return commands;
  };
}
