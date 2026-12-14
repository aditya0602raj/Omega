#!/usr/bin/env node
// The browser half of the agents journey (walk.sh runs it). Headless Chromium through Playwright.
//
//   node walk.mjs serve  <studio url> <token file> <shots dir>   the page omega serve printed: key card, agent, one message
//   node walk.mjs deployed <studio url> <token file> <shots dir> the page a local deploy printed: key card, agent
//   node walk.mjs dev-deploy <dev link> <shots dir>               omega dev's Studio: the Deploy button, confirmed
//
// Each step takes a screenshot into <shots dir> and prints one `step <name>: ok` line, or exits 1 naming the step.
//   node walk.mjs playwright                                    print where Playwright was found, or why it was not
//
// The Playwright module is OMEGA_WALK_PLAYWRIGHT (a path to its index.mjs), else the `playwright` package from this folder,
// else the one the workspace installs for packages/studio-ui (a checkout after `pnpm install`). When none loads, it exits 1
// with each place it looked and the error it got there.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MESSAGE = "Where is my order 42?";
const REPLY = "Scripted reply from the local fake model. You said: Where is my order 42?";
const SERVE_CARD = "Studio needs the server token.";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// The workspace packages that depend on Playwright; pnpm links it into their node_modules, not into the root's.
const WORKSPACE_PLAYWRIGHT_OWNERS = ["packages/studio-ui", "packages/browser-tools-provider"];

/** Loads Playwright: { from, chromium }, or throws an error naming every place it looked and what each said. */
async function loadPlaywright(env = process.env) {
  const named = env.OMEGA_WALK_PLAYWRIGHT;
  const tried = [];
  const attempt = async (from, specifier) => {
    try {
      const loaded = await import(specifier);
      const chromium = loaded.chromium ?? loaded.default?.chromium;
      if (chromium !== undefined) return { from, chromium };
      tried.push(`${from}: it has no chromium export`);
    } catch (error) {
      tried.push(`${from}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return undefined;
  };
  if (named) {
    const found = await attempt(`OMEGA_WALK_PLAYWRIGHT=${named}`, pathToFileURL(named).href);
    if (found) return found;
  } else {
    const found = await attempt("the playwright package from this folder", "playwright");
    if (found) return found;
    for (const owner of WORKSPACE_PLAYWRIGHT_OWNERS) {
      let index;
      try {
        const dir = path.dirname(createRequire(path.join(repo, owner, "package.json")).resolve("playwright/package.json"));
        index = path.join(dir, "index.mjs");
        if (!existsSync(index)) { tried.push(`${owner}: ${index} does not exist`); continue; }
      } catch (error) {
        tried.push(`${owner}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const found = await attempt(index, pathToFileURL(index).href);
      if (found) return found;
    }
  }
  throw new Error(`walk.mjs: Playwright did not load. Run pnpm install at the repository root, or set OMEGA_WALK_PLAYWRIGHT to Playwright's index.mjs.\n${tried.map((line) => `  ${line}`).join("\n")}`);
}

const [mode, url, ...rest] = process.argv.slice(2);
if (!["serve", "deployed", "dev-deploy", "playwright"].includes(mode ?? "") || (mode !== "playwright" && !url)) {
  process.stderr.write("usage: node walk.mjs serve|deployed <studio url> <token file> <shots dir> | dev-deploy <dev link> <shots dir> | playwright\n");
  process.exit(2);
}
let chromium;
try {
  const loaded = await loadPlaywright();
  chromium = loaded.chromium;
  if (mode === "playwright") {
    process.stdout.write(`playwright: ${loaded.from}\n`);
    process.exit(0);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
const shots = mode === "dev-deploy" ? rest[0] : rest[1];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
let current = "open";
async function step(name, run) {
  current = name;
  await run();
  await page.screenshot({ path: path.join(shots, `${mode}-${name}.png`) });
  process.stdout.write(`step ${mode}-${name}: ok\n`);
}

try {
  if (mode === "serve" || mode === "deployed") {
    const token = readFileSync(rest[0], "utf8").trim();
    await step("open", async () => {
      await page.goto(url);
      await page.getByText(SERVE_CARD).waitFor({ timeout: 20_000 });
      const said = await page.locator("body").innerText();
      if (said.includes("omega dev")) throw new Error(`the key card names omega dev: ${said}`);
    });
    await step("key", async () => {
      await page.getByTestId("gate-key").fill(token);
      await page.getByTestId("gate-primary").click();
      await page.getByText("Support", { exact: true }).first().waitFor({ timeout: 20_000 });
    });
    if (mode === "serve") {
      await step("message", async () => {
        await page.getByPlaceholder(/^Message Support/).fill(MESSAGE);
        await page.keyboard.press("Enter");
        await page.getByText(REPLY).waitFor({ timeout: 60_000 });
      });
    }
  } else {
    await step("open", async () => {
      await page.goto(url);
      await page.getByText("Support", { exact: true }).first().waitFor({ timeout: 20_000 });
    });
    await step("deploy-panel", async () => {
      await page.getByRole("button", { name: "Deploy", exact: true }).click();
      await page.getByText("Ready to deploy.").waitFor({ timeout: 20_000 });
    });
    await step("deploy-result", async () => {
      await page.getByRole("button", { name: /^Deploy .+/ }).click();
      await page.getByText(/The deployment did not finish|Deployed\./).waitFor({ timeout: 900_000 });
      process.stdout.write(`studio deploy panel: ${(await page.locator(".sheet-backdrop").innerText()).replace(/\s+/g, " ").trim()}\n`);
    });
  }
} catch (error) {
  await page.screenshot({ path: path.join(shots, `${mode}-${current}-failed.png`) }).catch(() => undefined);
  process.stderr.write(`step ${mode}-${current}: FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.stderr.write(`page text: ${(await page.locator("body").innerText().catch(() => "")).slice(0, 1500)}\n`);
  await browser.close();
  process.exit(1);
}
await browser.close();
