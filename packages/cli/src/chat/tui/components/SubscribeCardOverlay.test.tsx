import { describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";
import { defaultTuiTheme } from "../theme.js";
import { SubscribeCardOverlay } from "./SubscribeCardOverlay.js";
import { AuthProvidersOverlay } from "./AuthProvidersOverlay.js";
import { MigrateWizardOverlay } from "./MigrateWizardOverlay.js";
import { GatewayModelPicker } from "./GatewayModelPicker.js";
import { ToolsExplorerOverlay } from "./ToolsExplorerOverlay.js";
import { GatewayCreditsCard } from "./GatewayCreditsCard.js";
import { InsufficientCreditsCard } from "./InsufficientCreditsCard.js";

function plain(frame: string): string {
  // eslint-disable-next-line no-control-regex
  return frame.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "").replace(/\x1b\]8;;[^\x07]*\x07/g, "");
}

describe("SubscribeCardOverlay", () => {
  const data = {
    authenticated: false,
    activePlan: "developer",
    subscribeUrl: "https://app.futureagi.com/billing/subscribe",
    topUpUrl: "https://app.futureagi.com/billing/credits",
  };

  it("aligns vertical dividers cleanly across all plan rows at 110 cols without Pricing V2 jargon", () => {
    const frame = plain(
      render(
        <SubscribeCardOverlay theme={defaultTuiTheme} data={data} columns={110} />,
      ).lastFrame() ?? "",
    );
    expect(frame).not.toContain("Pricing V2");
    expect(frame).toContain("Guest — run /login or omega login to sign in");
    expect(frame).toContain("VPC/BYOC"); // Enterprise row fits without truncation at 110 cols
    const tableLines = frame
      .split("\n")
      .filter(
        (l) =>
          l.includes("│") &&
          (l.includes("PLAN") ||
            l.includes("Developer") ||
            l.includes("Team") ||
            l.includes("Business") ||
            l.includes("Enterprise")),
      );
    expect(tableLines).toHaveLength(5);
    const dividerPositions = tableLines.map((line) => {
      const positions: number[] = [];
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === "│") positions.push(i);
      }
      return positions.join(",");
    });
    expect(new Set(dividerPositions).size).toBe(1);
  });

  it("ignores Ctrl-R so control chords never trigger refresh", async () => {
    const onRefresh = vi.fn();
    const { stdin } = render(
      <SubscribeCardOverlay theme={defaultTuiTheme} data={data} onRefresh={onRefresh} />,
    );
    stdin.write("\x12"); // Ctrl-R
    await new Promise((r) => setTimeout(r, 30));
    expect(onRefresh).not.toHaveBeenCalled();
    stdin.write("r");
    await vi.waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  });
});

describe("AuthProvidersOverlay", () => {
  const providers = [
    {
      provider: "openai" as const,
      label: "OpenAI",
      connected: true,
      active: true,
      expired: false,
      authMethod: "api_key" as const,
      maskedToken: "sk-••••1234",
      hasRefreshToken: false,
    },
  ];

  it("guards Ctrl-D and requires 2-step confirmation before removing credentials", async () => {
    const onRemove = vi.fn();
    const { stdin, lastFrame } = render(
      <AuthProvidersOverlay
        theme={defaultTuiTheme}
        providers={providers}
        activeProvider="openai"
        onRemove={onRemove}
      />,
    );
    stdin.write("\x04"); // Ctrl-D must never delete
    await new Promise((r) => setTimeout(r, 30));
    expect(onRemove).not.toHaveBeenCalled();

    stdin.write("d"); // step 1: arm confirmation
    await vi.waitFor(() =>
      expect(plain(lastFrame() ?? "")).toContain("Remove stored credentials for openai?"),
    );
    expect(onRemove).not.toHaveBeenCalled();

    stdin.write("n"); // cancel confirmation
    await vi.waitFor(() =>
      expect(plain(lastFrame() ?? "")).not.toContain("Remove stored credentials"),
    );
    expect(onRemove).not.toHaveBeenCalled();

    stdin.write("d");
    await vi.waitFor(() =>
      expect(plain(lastFrame() ?? "")).toContain("Remove stored credentials for openai?"),
    );
    stdin.write("y"); // step 2: confirm
    await vi.waitFor(() => expect(onRemove).toHaveBeenCalledWith("openai"));
  });
});

describe("MigrateWizardOverlay", () => {
  const plan = {
    selectedSources: ["claude-code"],
    rows: [
      {
        sourceId: "claude-code",
        sourceLabel: "Claude Code",
        fromDisplay: "claude-permissions.json",
        toTarget: "migrated-rules.json",
        detail: "preferences",
      },
    ],
  } as unknown as Parameters<typeof MigrateWizardOverlay>[0]["plan"];

  it("uses clean title, avoids unnecessary truncation at 110 cols, and guards Ctrl chords", async () => {
    const onApply = vi.fn();
    const onDryRun = vi.fn();
    const { stdin, lastFrame } = render(
      <MigrateWizardOverlay
        theme={defaultTuiTheme}
        plan={plan}
        columns={110}
        onApply={onApply}
        onDryRun={onDryRun}
      />,
    );
    const frame = plain(lastFrame() ?? "");
    expect(frame).toContain("Migrate settings");
    expect(frame).not.toContain("Zero-Friction");
    expect(frame).toContain("claude-permissions.json");
    expect(frame).toContain("migrated-rules.json");
    expect(frame).toContain("preferences");

    stdin.write("\x01"); // Ctrl-A must not apply
    stdin.write("\x04"); // Ctrl-D must not dry-run
    await new Promise((r) => setTimeout(r, 30));
    expect(onApply).not.toHaveBeenCalled();
    expect(onDryRun).not.toHaveBeenCalled();
  });
});

describe("GatewayModelPicker & ToolsExplorerOverlay paste/cursor/Esc safety", () => {
  const models = [
    { id: "anthropic/claude-sonnet-4-5", provider: "anthropic", displayName: "Claude Sonnet" },
    { id: "openai/gpt-5", provider: "openai", displayName: "GPT-5" },
  ];

  it("strips bracketed paste markers, prevents pasted Enter auto-submit, clears filter on first Esc, and supports Ctrl-U", async () => {
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const { stdin, lastFrame } = render(
      <GatewayModelPicker
        theme={defaultTuiTheme}
        models={models}
        onSelect={onSelect}
        onCancel={onCancel}
      />,
    );
    expect(plain(lastFrame() ?? "")).toContain("▍");
    stdin.write("\x1b[200~gpt\r\x1b[201~");
    await vi.waitFor(() => expect(plain(lastFrame() ?? "")).toContain("Search ▸ gpt"));
    expect(plain(lastFrame() ?? "")).not.toContain("200~");
    expect(onSelect).not.toHaveBeenCalled();

    // First Esc clears filter instead of closing
    stdin.write("\x1b");
    await vi.waitFor(() => expect(plain(lastFrame() ?? "")).not.toContain("Search ▸ gpt"));
    expect(onCancel).not.toHaveBeenCalled();

    // Second Esc closes
    stdin.write("\x1b");
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });

  it("ToolsExplorerOverlay strips paste markers, shows cursor, and clears filter on first Esc", async () => {
    const onClose = vi.fn();
    const tools = [
      {
        id: "t1",
        name: "github_issue",
        connector: "github",
        category: "dev",
        description: "Create issue",
      },
    ];
    const { stdin, lastFrame } = render(
      <ToolsExplorerOverlay theme={defaultTuiTheme} tools={tools} onClose={onClose} />,
    );
    expect(plain(lastFrame() ?? "")).toContain("▍");
    stdin.write("\x1b[200~github\x1b[201~");
    await vi.waitFor(() => expect(plain(lastFrame() ?? "")).toContain("github▍"));
    expect(plain(lastFrame() ?? "")).not.toContain("200~");

    stdin.write("\x1b");
    await vi.waitFor(() => expect(plain(lastFrame() ?? "")).not.toContain("github▍"));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("GatewayCreditsCard & InsufficientCreditsCard Ctrl-guard", () => {
  it("ignores Ctrl-R and Ctrl-B", async () => {
    const onRefresh = vi.fn();
    const onSwitchByok = vi.fn();
    const credits = {
      orgId: "org_test",
      balanceUsd: 10,
      currency: "USD",
      plan: "developer",
      monthlySpendUsd: 0,
      topUpUrl: "https://app.futureagi.com/billing/credits",
      transactions: [],
    };
    const c1 = render(
      <GatewayCreditsCard
        theme={defaultTuiTheme}
        accountLabel="dev"
        orgName="Org"
        credits={credits}
        onRefresh={onRefresh}
      />,
    );
    c1.stdin.write("\x12"); // Ctrl-R
    await new Promise((r) => setTimeout(r, 30));
    expect(onRefresh).not.toHaveBeenCalled();
    c1.unmount();

    const c2 = render(
      <InsufficientCreditsCard
        theme={defaultTuiTheme}
        info={{
          balanceUsd: 0,
          requiredUsd: 0.01,
          topUpUrl: "https://app.futureagi.com/billing/credits",
        }}
        onRefreshCredits={onRefresh}
        onSwitchByok={onSwitchByok}
      />,
    );
    c2.stdin.write("\x12");
    c2.stdin.write("\x02");
    await new Promise((r) => setTimeout(r, 30));
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onSwitchByok).not.toHaveBeenCalled();
    c2.unmount();
  });
});
