import type { MemoryRecord, MemoryStore } from "@omega/core";
import { describe, expect, it } from "vitest";
import { ChatSlashRegistry } from "../chat-slash-registry.js";
import {
  catalogModelIdsForVendor,
  foldModelsDevApi,
  resetModelsDevRefreshCache,
} from "../connect/models-dev.js";
import { filterPickerModels } from "./tui/components/ModelPicker.js";
import { selectAutoModel, type AutoModelSelectionResult } from "./auto-model-selector.js";
import { createModelSlashCommands } from "./model-surface.js";
import { createProjectInitSlashCommand, type ProjectInitSandbox } from "./project-init-surface.js";

function capture() {
  const chunks: string[] = [];
  return {
    io: {
      stdout: {
        write: (v: string) => {
          chunks.push(v);
          return true;
        },
      },
    },
    text: () => chunks.join(""),
  };
}

function fakeMemory(): MemoryStore {
  const rows: MemoryRecord[] = [];
  return {
    put: async (entry: Parameters<MemoryStore["put"]>[0]) => {
      const rec: MemoryRecord = {
        id: `m-${rows.length + 1}`,
        scope: entry.scope,
        content: entry.content,
        tags: entry.tags ?? [],
        importance: entry.importance ?? 0.5,
        metadata: entry.metadata ?? {},
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...(entry.agentId ? { agentId: entry.agentId } : {}),
        ...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
      };
      rows.push(rec);
      return rec;
    },
    get: async (id: string) => rows.find((r) => r.id === id),
    list: async () => rows,
    delete: async () => false,
    search: async () => [],
  } as unknown as MemoryStore;
}

describe("OpenRouter uncapped searchable catalog, opt-in auto model choice, and /init AGENTS.md", () => {
  it("keeps OpenRouter uncapped (>51 models), includes current GPT and Gemini ids, and filters by search", () => {
    resetModelsDevRefreshCache();
    const bundled = catalogModelIdsForVendor("openrouter");
    expect(bundled.length).toBeGreaterThan(55);
    expect(bundled).toContain("openai/gpt-5");
    expect(bundled).toContain("google/gemini-2.5-pro");

    const many: Record<string, { cost?: { input: number; output: number } }> = {};
    for (let i = 0; i < 120; i++) {
      many[`vendor-${String(i).padStart(3, "0")}/model-${i}`] = { cost: { input: 1, output: 2 } };
    }
    many["openai/gpt-5"] = { cost: { input: 1.25, output: 10 } };
    many["google/gemini-2.5-pro"] = { cost: { input: 1.25, output: 10 } };
    const folded = foldModelsDevApi({ openrouter: { models: many } });
    expect(folded.openrouter?.models.length).toBe(122);
    expect(filterPickerModels(folded.openrouter!.models, "gemini 2.5")).toEqual([
      "google/gemini-2.5-pro",
    ]);
    expect(filterPickerModels(folded.openrouter!.models, "gpt-5")).toEqual(["openai/gpt-5"]);
  });

  it("supports opt-in /model auto mode and produces a pure per-turn model choice receipt", async () => {
    let enabled = false;
    let lastChoice: AutoModelSelectionResult | undefined;
    const out = capture();
    const registry = new ChatSlashRegistry<undefined>();
    const cmds = createModelSlashCommands<undefined>({
      io: out.io,
      json: false,
      getBackend: () => "openrouter",
      getProviderId: () => "openrouter",
      getModel: () => "openai/gpt-4o",
      isSwitchable: () => true,
      switchModel: async (m) => ({ ok: true, model: m, providerId: "openrouter" }),
      autoModel: {
        get: () => enabled,
        set: (next) => {
          enabled = next;
        },
        getLastChoice: () => lastChoice,
      },
    });
    registry.register(cmds.model);

    expect(enabled).toBe(false);
    await registry.dispatch("/model auto on --json", undefined);
    expect(enabled).toBe(true);

    const fast = selectAutoModel("hello", { backend: "openrouter", currentModel: "openai/gpt-4o" });
    expect(fast.tier).toBe("fast");
    expect(fast.model).toBe("openai/gpt-4o-mini");
    expect(fast.receiptLine).toContain("openai/gpt-4o-mini");

    const reasoning = selectAutoModel(
      "Design a migration plan and security audit for the multi-region race condition",
      {
        backend: "openrouter",
        currentModel: "openai/gpt-4o",
      },
    );
    lastChoice = reasoning;
    expect(reasoning.tier).toBe("reasoning");
    expect(reasoning.model).toBe("openai/o3");
    expect(reasoning.receiptLine).toContain("openai/o3");

    await registry.dispatch("/model auto status --json", undefined);
    expect(out.text()).toContain("openai/o3");
    await registry.dispatch("/model auto off", undefined);
    expect(enabled).toBe(false);
  });

  it("/init previews AGENTS.md, writes it with --write, and never overwrites an existing file without --force", async () => {
    const files = new Map<string, string>([["package.json", '{"name":"demo"}\n']]);
    const sandbox: ProjectInitSandbox = {
      listFiles: async (dir) =>
        dir === "."
          ? [...files.keys(), "src"]
          : dir === "src"
            ? []
            : Promise.reject(new Error("not dir")),
      readFile: async (name) => {
        const hit = files.get(name);
        if (hit === undefined) throw new Error("ENOENT");
        return hit;
      },
      writeFile: async (name, content) => {
        files.set(name, content);
      },
    };

    const out1 = capture();
    const reg = new ChatSlashRegistry<undefined>();
    reg.register(
      createProjectInitSlashCommand({
        sandbox,
        memory: fakeMemory(),
        agentId: "agent-1",
        projectId: "demo",
        io: out1.io,
        json: true,
      }),
    );

    await reg.dispatch("/init --json", undefined);
    expect(files.has("AGENTS.md")).toBe(false);
    const previewJson = JSON.parse(out1.text().trim()) as {
      projectInit: { agentsMd: { status: string } };
    };
    expect(previewJson.projectInit.agentsMd.status).toBe("preview");

    const out2 = capture();
    const reg2 = new ChatSlashRegistry<undefined>();
    reg2.register(
      createProjectInitSlashCommand({
        sandbox,
        memory: fakeMemory(),
        agentId: "agent-1",
        projectId: "demo",
        io: out2.io,
        json: true,
      }),
    );
    await reg2.dispatch("/init --write --json", undefined);
    expect(files.has("AGENTS.md")).toBe(true);
    expect(files.get("AGENTS.md")).toContain("# Project Instructions (demo)");

    files.set("AGENTS.md", "CUSTOM TEAM RULES — DO NOT CLOBBER\n");
    const out3 = capture();
    const reg3 = new ChatSlashRegistry<undefined>();
    reg3.register(
      createProjectInitSlashCommand({
        sandbox,
        memory: fakeMemory(),
        agentId: "agent-1",
        projectId: "demo",
        io: out3.io,
        json: true,
      }),
    );
    await reg3.dispatch("/init --write --json", undefined);
    expect(files.get("AGENTS.md")).toBe("CUSTOM TEAM RULES — DO NOT CLOBBER\n");
    const skipJson = JSON.parse(out3.text().trim()) as {
      projectInit: { agentsMd: { status: string } };
    };
    expect(skipJson.projectInit.agentsMd.status).toBe("skipped-existing");

    const out4 = capture();
    const reg4 = new ChatSlashRegistry<undefined>();
    reg4.register(
      createProjectInitSlashCommand({
        sandbox,
        memory: fakeMemory(),
        agentId: "agent-1",
        projectId: "demo",
        io: out4.io,
        json: true,
      }),
    );
    await reg4.dispatch("/init --write --force --json", undefined);
    expect(files.get("AGENTS.md")).toContain("# Project Instructions (demo)");
  });
});
