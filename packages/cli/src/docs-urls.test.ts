import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { OMEGA_DOCS_BASE_URL, omegaDocsUrl } from "./docs-urls.js";
import { renderFastTopLevelHelp } from "./startup-fast-path.js";
import { NO_KEY_DOCS } from "./run-key-lines.js";
import { MODEL_KEY_REFUSED_DOCS, MODEL_NETWORK_ERROR_DOCS } from "./model-network-error.js";
import { LOCAL_SUMMARY_DOCS_URL } from "./deploy-command.js";
import { DEPLOY_REFERENCE_PAGE } from "./deploy-walk-output.js";
import { STUDIO_GUIDE_URL } from "./dev/dev-human-print.js";
import { FIRST_RUN_SANDBOX_HOST_DOCS } from "./first-run-command.js";
import { MEMORY_ERASE_USER_DATA_DOCS } from "./memory-erase-command.js";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const PUBLIC_DOCS_ROOT = path.join(REPO_ROOT, "docs", "public-docs");

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if ((entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) && !entry.name.includes(".test.")) {
      out.push(full);
    }
  }
  return out;
}

describe("OME-1576: published Omega CLI docs URLs", () => {
  it("builds canonical extensionless /docs/omega URLs without .html", () => {
    expect(omegaDocsUrl()).toBe("https://docs.futureagi.com/docs/omega");
    expect(omegaDocsUrl("help/known-issues.html#studio")).toBe("https://docs.futureagi.com/docs/omega/help/known-issues#studio");
    expect(omegaDocsUrl("/docs/omega/reference/cli/deploy.md#local")).toBe("https://docs.futureagi.com/docs/omega/reference/cli/deploy#local");
  });

  it("prints real unified docs URLs (no legacy .html or repo-relative paths) in top-level help and error pointers", () => {
    const help = renderFastTopLevelHelp();
    expect(help).not.toContain("README.md");
    expect(help).not.toContain("docs/public-docs/");
    expect(help).toContain("https://docs.futureagi.com/docs/omega");
    expect(help).toContain("https://docs.futureagi.com/docs/omega/get-started/quickstart");
    expect(help).toContain("https://docs.futureagi.com/docs/omega/reference/sdk-api");

    const exportedUrls = [
      NO_KEY_DOCS,
      MODEL_NETWORK_ERROR_DOCS,
      MODEL_KEY_REFUSED_DOCS,
      LOCAL_SUMMARY_DOCS_URL,
      DEPLOY_REFERENCE_PAGE,
      STUDIO_GUIDE_URL,
      FIRST_RUN_SANDBOX_HOST_DOCS,
      MEMORY_ERASE_USER_DATA_DOCS,
      ...([...readFileSync(path.join(REPO_ROOT, "packages/core/src/workflow-tool-journal-warning.ts"), "utf8").matchAll(/https:\/\/docs\.futureagi\.com\/[^\s"`]+/g)].map((m) => m[0]))
    ];
    for (const url of exportedUrls) {
      expect(url.startsWith(`${OMEGA_DOCS_BASE_URL}/`), url).toBe(true);
      expect(url, url).not.toMatch(/\.html(?:#|$)/i);
      const [pagePath, anchor] = url.slice(`${OMEGA_DOCS_BASE_URL}/`.length).split("#");
      if (url !== STUDIO_GUIDE_URL) {
        const mdPath = path.join(PUBLIC_DOCS_ROOT, `${pagePath!}.md`);
        expect(existsSync(mdPath), `docs page missing for ${url}`).toBe(true);
        if (anchor) {
          const md = readFileSync(mdPath, "utf8");
          const slugs = new Set([
            ...[...md.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/\s+/g, "-")),
            ...[...md.matchAll(/<a\s+id="([^"]+)"/gi)].map((m) => m[1]!.toLowerCase())
          ]);
          expect(slugs.has(anchor), `anchor #${anchor} missing in ${pagePath}.md for ${url}`).toBe(true);
        }
      }
    }
    expect(STUDIO_GUIDE_URL).toBe("https://docs.futureagi.com/docs/omega/components/studio");
  });

  it("leaves zero legacy docs.futureagi.com/*.html links in CLI or core non-test sources", () => {
    const legacyHtmlLinks: string[] = [];
    for (const pkg of ["cli", "core"]) {
      for (const file of walkTsFiles(path.join(REPO_ROOT, "packages", pkg, "src"))) {
        const content = readFileSync(file, "utf8");
        const matches = content.match(/https:\/\/docs\.futureagi\.com\/[^\s"'`]*\.html/g);
        if (matches !== null) {
          for (const match of matches) {
            legacyHtmlLinks.push(`${path.relative(REPO_ROOT, file)}: ${match}`);
          }
        }
      }
    }
    expect(legacyHtmlLinks).toEqual([]);
  });

  it("leaves zero bare repo-relative (docs: how-to/*.md) paths in CLI or core non-test sources", () => {
    const bareDocPaths: string[] = [];
    for (const pkg of ["cli", "core"]) {
      for (const file of walkTsFiles(path.join(REPO_ROOT, "packages", pkg, "src"))) {
        const content = readFileSync(file, "utf8");
        const matches = content.match(/\(docs:\s*(?:docs\/public-docs\/|how-to\/)[^\s)"'`]*\.md\)/g);
        if (matches !== null) {
          for (const match of matches) {
            bareDocPaths.push(`${path.relative(REPO_ROOT, file)}: ${match}`);
          }
        }
      }
    }
    expect(bareDocPaths).toEqual([]);
  });
});
