// A deploy whose referenced vault secret cannot be resolved is refused with 400 secret_unavailable.
// The CLI shows that code and the secret's name (never a value) instead of a bare "refused the deploy (400)".
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deployCommand } from "./deploy-command.js";
import { wrongRegionMessage } from "./deploy-region.js";

const TOKEN = "Yh3kWn8tRb5mQc2vLs9pFd4g"; // gitleaks:allow -- fixture
const SECRET = "Xv8pGt3nKm6wRb2qHs5cJd9f"; // gitleaks:allow -- fixture
const REFUSED = "The control plane refused the deploy (400, secret_unavailable): ";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("wrongRegionMessage: secret_unavailable", () => {
  it("shows the code and the server's message naming the secret", () => {
    const out = wrongRegionMessage({ error: { code: "secret_unavailable", message: "Secret MODEL_KEY is not in the vault." } }, TOKEN);
    expect(out).toBe(`${REFUSED}Secret MODEL_KEY is not in the vault.`);
  });

  it("adds the secret name and reason from detail when the message does not carry them", () => {
    const out = wrongRegionMessage({ error: { code: "secret_unavailable", message: "A deployment secret could not be resolved.",
      detail: { secretName: "MODEL_KEY", reason: "missing_vault_secret" } } }, TOKEN);
    expect(out).toBe(`${REFUSED}A deployment secret could not be resolved. Secret: MODEL_KEY. Reason: missing_vault_secret.`);
  });

  it("falls back to a fixed sentence when the message is absent", () => {
    const out = wrongRegionMessage({ error: { code: "secret_unavailable", detail: { secretName: "MODEL_KEY" } } }, TOKEN);
    expect(out).toBe(`${REFUSED}A referenced secret could not be resolved. Secret: MODEL_KEY.`);
  });

  it("masks the token and remembered secret values the server echoed", () => {
    const out = wrongRegionMessage({ error: { code: "secret_unavailable", message: `bad ${TOKEN} and ${SECRET}` } }, TOKEN, [SECRET]) ?? "";
    expect(out.startsWith(REFUSED)).toBe(true);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(SECRET);
  });
});

describe("omega deploy --control-plane: secret_unavailable refusal", () => {
  it("prints the code and the secret name, not a bare 400", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "omega-secret-unavailable-"));
    roots.push(root);
    const dir = path.join(root, "project");
    await mkdir(dir);
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "walk", private: true, type: "module" }));
    await writeFile(path.join(dir, "langgraph.json"), JSON.stringify({ graphs: { agent: "./agent.mjs:graph" } }));
    await writeFile(path.join(dir, "agent.mjs"), "export const graph = {};\n");
    const tokenFile = path.join(root, "management");
    await writeFile(tokenFile, TOKEN, { mode: 0o600 });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "POST"
        ? json({ error: { code: "secret_unavailable", message: "Secret MODEL_KEY could not be resolved.", detail: { secretName: "MODEL_KEY", reason: "missing_vault_secret" } } }, 400)
        : json({ id: "dep_1", name: "walk", revision: 1, status: "live", url: "https://served.example", studioUrl: null, message: null }, 200));
    const out: string[] = [];
    const io = { print: (line: string) => { out.push(line); }, printError: (line: string) => { out.push(line); }, env: {} as NodeJS.ProcessEnv };
    const code = await deployCommand(["--project", dir, "--control-plane", "https://deploy.example", "--token-file", tokenFile, "--name", "walk"], io);
    const text = out.join("\n");
    expect(code).toBe(1);
    expect(text).toContain(`${REFUSED}Secret MODEL_KEY could not be resolved. Reason: missing_vault_secret.`);
    expect(text).not.toContain("refused the deploy (400).");
    expect(text).not.toContain(TOKEN);
  });
});
