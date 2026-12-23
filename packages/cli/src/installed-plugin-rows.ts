/** The installed plugins as `omega plugins list` and the chat's `/plugins` show them, so the two cannot disagree. */
import {
  describeOmegaPluginAvailability,
  resolveOmegaPluginAvailability,
  type InstalledOmegaPlugin,
  type OmegaPluginAvailability,
} from "@omega/core";
import { sanitizeExternalTerminalText } from "./chat/terminal-text-sanitizer.js";
import { sandboxAdviser, withoutLimitsNote } from "./plugin-outlook.js";
import { omegaCliVersion, pluginIntegrityCheck, readPluginRegistry } from "./plugin-store.js";

export interface InstalledPluginRow {
  readonly id: string;
  readonly version: string;
  readonly name: string;
  readonly root: string;
  readonly enabled: boolean;
  /** As the runtime would decide it now: the files are digested again, so a changed plugin reads as drifted. */
  readonly availability: OmegaPluginAvailability;
  readonly servers: readonly string[];
  /** The prompt commands it adds to the chat, as they are typed. */
  readonly commands: readonly string[];
  readonly unsupportedContributions: readonly string[];
}
export interface ListedPluginRow extends InstalledPluginRow {
  readonly compatibility?: NonNullable<InstalledOmegaPlugin["manifest"]["compatibility"]>;
  /** Said when its servers run without limits and nobody was asked. */
  readonly withoutSandbox?: string;
}

export function installedPluginRows(
  env: NodeJS.ProcessEnv,
  options: {
    readonly plugins?: readonly InstalledOmegaPlugin[];
    readonly integrityOf?: typeof pluginIntegrityCheck;
  } = {},
): readonly InstalledPluginRow[] {
  return (options.plugins ?? readPluginRegistry(env).plugins).map((plugin) => ({
    id: plugin.id,
    version: plugin.version,
    name: plugin.manifest.name,
    root: plugin.root,
    enabled: plugin.enabled,
    availability: resolveOmegaPluginAvailability(plugin, {
      env: env as Record<string, string | undefined>,
      omegaVersion: omegaCliVersion(),
      integrityOf: options.integrityOf ?? pluginIntegrityCheck,
    }),
    servers: plugin.manifest.contributes.mcpServers.map((server) => `${plugin.id}.${server.name}`),
    commands: plugin.manifest.contributes.commands.map(
      (command) => `/plugin:${plugin.id}:${command.name}`,
    ),
    unsupportedContributions: plugin.manifest.unsupportedContributions,
  }));
}

/** The rows with what they say about limits, which a trial start may have to find out. */
export async function listedPluginRows(
  env: NodeJS.ProcessEnv,
  options: Parameters<typeof installedPluginRows>[1] = {},
): Promise<readonly ListedPluginRow[]> {
  const plugins = options.plugins ?? readPluginRegistry(env).plugins;
  const advice = sandboxAdviser();
  return await Promise.all(
    installedPluginRows(env, { ...options, plugins }).map(async (row, index) => {
      const plugin = plugins[index]!;
      const { compatibility } = plugin.manifest;
      const withoutSandbox = await withoutLimitsNote(plugin, env, advice);
      return {
        ...row,
        ...(compatibility === undefined ? {} : { compatibility }),
        ...(withoutSandbox === undefined ? {} : { withoutSandbox }),
      };
    }),
  );
}
/** The rows of the chat's `/plugins`. The manifest is third-party text, so control characters are removed. */
function formatInstalledPluginRows(rows: readonly ListedPluginRow[]): readonly string[] {
  if (rows.length === 0)
    return ["no plugins installed · install one with: omega plugins add <dir>"];
  return rows
    .flatMap((row) => [
      `${row.id}@${row.version} · ${describeOmegaPluginAvailability(row.availability)}`,
      `  ${row.name}${row.servers.length > 0 ? ` · servers: ${row.servers.join(", ")}` : ""}`,
      ...(row.withoutSandbox !== undefined &&
      (row.availability.status === "available" || row.availability.status === "needs-config")
        ? [`  ${row.withoutSandbox}`]
        : []),
      ...(row.commands.length > 0 ? [`  commands: ${row.commands.join(", ")}`] : []),
      ...(row.unsupportedContributions.length > 0
        ? [`  declared, NOT loaded: ${row.unsupportedContributions.join(", ")}`]
        : []),
    ])
    .map((line) => sanitizeExternalTerminalText(line).replace(/\s*[\r\n]+\s*/gu, " "));
}

/** What `/plugins` in chat reports: the rows for --json and their printed lines. */
export async function installedPluginStatus(env: NodeJS.ProcessEnv): Promise<{
  readonly rows: readonly ListedPluginRow[];
  readonly lines: readonly string[];
}> {
  const rows = await listedPluginRows(env);
  return { rows, lines: formatInstalledPluginRows(rows) };
}
