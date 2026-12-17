import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPicker, filterModelRows, filterProviderOptions, sanitizePickerFilterChunk } from "./ModelPicker.js";
import { defaultTuiTheme } from "../theme.js";
import { createTrackedInkRenderer } from "../ink-test-renderer.test-helper.js";
import { CUSTOM_MODEL_ENTRY } from "../model-catalog.js";
import type { TuiModelOption } from "../types.js";
import type { ModelRateTable } from "../../model-cost.js";

const { render, cleanup: cleanupInkRenders } = createTrackedInkRenderer();
afterEach(cleanupInkRenders);

const options: readonly TuiModelOption[] = [
  { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: true, via: "connect" }
];

describe("filterModelRows (OME-2198)", () => {
  const rows = [
    { id: "openai/gpt-5.5", custom: false },
    { id: "google/gemini-3-pro", custom: false },
    { id: "aion-labs/aion-1.0", custom: false },
    { id: CUSTOM_MODEL_ENTRY, custom: true }
  ];

  it("keeps every row when there is no filter", () => {
    expect(filterModelRows(rows, undefined)).toEqual(rows);
    expect(filterModelRows(rows, "  ")).toEqual(rows);
  });

  it("matches a case-insensitive substring of the id and always keeps the custom-id row", () => {
    expect(filterModelRows(rows, "GEMINI").map((r) => r.id)).toEqual(["google/gemini-3-pro", CUSTOM_MODEL_ENTRY]);
    expect(filterModelRows(rows, "nothing-matches").map((r) => r.id)).toEqual([CUSTOM_MODEL_ENTRY]);
  });
});

describe("ModelPicker model-list filter (OME-2198)", () => {
  it("shows the model count, filters on '/', picks from the filtered list, and Esc clears the filter first", async () => {
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="anthropic" currentModel="claude-opus-4-8" onSelect={() => {}} onSelectModel={onSelectModel} />
    );
    stdin.write("\r"); // open Anthropic's model list
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toMatch(/pick a model · \d+ models/);
      expect(f).toContain("/ filter");
    });
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("sonnet");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("filter: sonnet▏");
      expect(f).toMatch(/showing \d+ of \d+/);
      expect(f).toContain("claude-sonnet-4-6");
      expect(f).not.toContain("claude-opus-4-8");
    });
    stdin.write("\u001b"); // Esc clears the filter but stays on the model list
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).not.toContain("filter: ");
      expect(f).toContain("claude-opus-4-8");
      expect(f).toContain("pick a model");
    });
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("sonnet");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: sonnet▏"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelectModel).toHaveBeenCalledTimes(1));
    expect(onSelectModel.mock.calls[0]?.[0]).toBe("anthropic");
    expect(String(onSelectModel.mock.calls[0]?.[1])).toContain("sonnet");
  });
});

describe("ModelPicker model-list filter with cost-aware picking (OME-2198)", () => {
  it("an expensive pick under a filter still suggests a cheaper model the filter hides", async () => {
    const googleOptions: readonly TuiModelOption[] = [
      { vendor: "google", label: "Google", defaultModel: "gemini-2.5-flash", configured: true, via: "connect" }
    ];
    const rates: ModelRateTable = {
      "gemini-2.5-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6, provisional: true },
      "gemini-2.5-pro": { inputPer1MUsd: 1.25, outputPer1MUsd: 5.0, provisional: true }
    };
    const onSelectModel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={googleOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        usageVolume={{ totalTokens: 100_000_000 }}
        modelRates={rates}
      />
    );
    stdin.write("\r"); // open Google's model list
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("2.5-pro");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("filter: 2.5-pro▏");
      expect(f).not.toContain("gemini-2.5-flash");
    });
    stdin.write("\r"); // gemini-2.5-pro is expensive → confirm
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("confirm model switch");
      expect(f).toContain("cheaper: gemini-2.5-flash");
    });
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("text typed the moment the filter opens is filter text, not a quick-pick of its first digit", async () => {
    // Ink re-subscribes its input handler in a passive effect after each render. Typing inside the very write
    // that paints the open filter lands before that effect, which is the window a loaded machine hits.
    const googleOptions: readonly TuiModelOption[] = [
      { vendor: "google", label: "Google", defaultModel: "gemini-2.5-flash", configured: true, via: "connect" }
    ];
    const rates: ModelRateTable = {
      "gemini-2.5-flash": { inputPer1MUsd: 0.15, outputPer1MUsd: 0.6, provisional: true },
      "gemini-2.5-pro": { inputPer1MUsd: 1.25, outputPer1MUsd: 5.0, provisional: true }
    };
    const onSelectModel = vi.fn();
    const { stdin, stdout, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={googleOptions}
        currentVendor="google"
        onSelect={() => {}}
        onSelectModel={onSelectModel}
        usageVolume={{ totalTokens: 100_000_000 }}
        modelRates={rates}
      />
    );
    stdin.write("\r"); // open Google's model list
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    const paint = stdout.write;
    let typed = false;
    stdout.write = (frame: string) => {
      paint(frame);
      if (!typed && frame.includes("filter: ▏")) {
        typed = true;
        stdin.write("2.5-pro"); // `2` would quick-pick row 2 (gemini-2.5-pro) in the list's previous handler
      }
    };
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: 2.5-pro▏"));
    expect(typed).toBe(true);
    expect(lastFrame() ?? "").not.toContain("confirm model switch");
    expect(onSelectModel).not.toHaveBeenCalled();
  });

  it("Ctrl-U clears the model-list filter and bracketed paste markers do not leak into it", async () => {
    const { stdin, lastFrame } = render(
      <ModelPicker theme={defaultTuiTheme} options={options} currentVendor="anthropic" currentModel="claude-opus-4-8" onSelect={() => {}} onSelectModel={() => {}} />
    );
    stdin.write("\r");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("pick a model"));
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("\x1b[200~sonnet\x1b[201~");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("filter: sonnet▏");
      expect(f).not.toContain("200~");
      expect(f).not.toContain("201~");
    });
    stdin.write("\u0015"); // Ctrl-U clears the filter query
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
  });
});

describe("filterProviderOptions & sanitizePickerFilterChunk", () => {
  const providerList: readonly TuiModelOption[] = [
    { vendor: "anthropic", label: "Anthropic", defaultModel: "claude-opus-4-8", configured: true, via: "connect" },
    { vendor: "openai", label: "OpenAI", defaultModel: "gpt-5.5", configured: true, via: "env" },
    { vendor: "claude-code", label: "Claude Code (Claude subscription)", defaultModel: "claude-opus-5-5", configured: true, via: "local", credential: "local-cli" },
    { vendor: "echo", label: "echo", defaultModel: "echo", configured: true, via: "local" }
  ];

  it("returns every provider when filter is empty or undefined", () => {
    expect(filterProviderOptions(providerList, undefined)).toEqual(providerList);
    expect(filterProviderOptions(providerList, "   ")).toEqual(providerList);
  });

  it("matches label, vendor id, or default model case-insensitively", () => {
    expect(filterProviderOptions(providerList, "CLAUDE").map((o) => o.vendor)).toEqual(["anthropic", "claude-code"]);
    expect(filterProviderOptions(providerList, "claude-code").map((o) => o.vendor)).toEqual(["claude-code"]);
    expect(filterProviderOptions(providerList, "gpt-5").map((o) => o.vendor)).toEqual(["openai"]);
    expect(filterProviderOptions(providerList, "no-such-provider")).toEqual([]);
  });

  it("strips bracketed paste markers, unnamed CSI sequences, and lone control characters", () => {
    expect(sanitizePickerFilterChunk("[200~")).toBe("");
    expect(sanitizePickerFilterChunk("[201~")).toBe("");
    expect(sanitizePickerFilterChunk("\x1b[200~claude\x1b[201~")).toBe("claude");
    expect(sanitizePickerFilterChunk("[200~claude[201~")).toBe("claude");
    expect(sanitizePickerFilterChunk("\u0007")).toBe("");
    expect(sanitizePickerFilterChunk(" ")).toBe(" ");
  });
});

describe("ModelPicker provider-list filter & sequential numbering", () => {
  const manyProviders: readonly TuiModelOption[] = [
    ...Array.from({ length: 36 }, (_, i) => ({
      vendor: `provider-${i + 1}`,
      label: `Provider ${i + 1}`,
      defaultModel: `model-${i + 1}`,
      configured: false,
      via: "none" as const
    })),
    { vendor: "claude-code", label: "Claude Code (Claude subscription)", defaultModel: "claude-opus-5-5", configured: true, via: "local", credential: "local-cli" },
    { vendor: "echo", label: "echo", defaultModel: "echo", configured: true, via: "local" }
  ];

  it("shows sequential numbering (no skipped index on the pinned login row) and ASCII '+' on a 38-provider windowed list", async () => {
    const onLogin = vi.fn();
    const { lastFrame, stdin } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={manyProviders}
        currentVendor="claude-code"
        currentModel="sonnet"
        maxRows={20}
        onSelect={() => {}}
        onSelectModel={() => {}}
        onLogin={onLogin}
      />
    );
    const frame = lastFrame() ?? "";
    expect(frame).toContain("of 38");
    expect(frame).toContain("37. Claude Code (Claude subscription)");
    expect(frame).toContain("+ connect another provider");
    expect(frame).not.toContain("39.");
    expect(frame).not.toContain("＋");
    expect(frame).toContain("/ filter");

    // Pressing Down once lands on 38. echo; pressing Down again highlights + connect another provider.
    stdin.write("\u001b[B");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("38. echo"));
    stdin.write("\u001b[B");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toMatch(/▸ \+ connect another provider/);
    });
    stdin.write("\r");
    await vi.waitFor(() => expect(onLogin).toHaveBeenCalledOnce());
  });

  it("filters the provider list on '/', clears with Ctrl-U and Esc before closing, and resists bracketed paste markers", async () => {
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={manyProviders}
        currentVendor="provider-1"
        maxRows={20}
        onSelect={onSelect}
        onLogin={() => {}}
        onCancel={onCancel}
      />
    );
    expect(lastFrame() ?? "").toContain("/ filter");

    // Enter filter mode with '/' and type 'claude'
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("claude");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("filter: claude▏");
      expect(f).toContain("showing 1 of 38");
      expect(f).toContain("1. Claude Code (Claude subscription)");
      expect(f).not.toContain("Provider 1");
    });

    // Ctrl-U clears the filter query while keeping filter mode open
    stdin.write("\u0015");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));

    // Split bracketed paste markers do not leak into the filter
    stdin.write("\x1b[200~");
    stdin.write("claude");
    stdin.write("\x1b[201~");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).toContain("filter: claude▏");
      expect(f).not.toContain("200~");
      expect(f).not.toContain("201~");
    });

    // First Esc exits filter mode without closing the picker
    stdin.write("\u001b");
    await vi.waitFor(() => {
      const f = lastFrame() ?? "";
      expect(f).not.toContain("filter: ");
      expect(f).toContain("Provider 1");
    });
    expect(onCancel).not.toHaveBeenCalled();

    // Filter again and press Enter to select Claude Code directly
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("claude");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("1. Claude Code (Claude subscription)"));
    stdin.write("\r");
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("claude-code"));
  });

  it("second Esc after clearing provider filter closes the picker, and 1-9 quick-pick still works when not filtering", async () => {
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const { stdin, lastFrame } = render(
      <ModelPicker
        theme={defaultTuiTheme}
        options={manyProviders}
        currentVendor="provider-1"
        maxRows={20}
        onSelect={onSelect}
        onCancel={onCancel}
      />
    );
    stdin.write("/");
    await vi.waitFor(() => expect(lastFrame() ?? "").toContain("filter: ▏"));
    stdin.write("\u001b"); // clears filter
    await vi.waitFor(() => expect(lastFrame() ?? "").not.toContain("filter: "));
    expect(onCancel).not.toHaveBeenCalled();
    stdin.write("2"); // 1-9 quick-pick still works when not filtering
    await vi.waitFor(() => expect(onSelect).toHaveBeenCalledWith("provider-2"));
    stdin.write("\u001b"); // second Esc closes picker
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  });
});
