#!/usr/bin/env node
// Bundles the Omega VS Code / Cursor extension into dist/extension.js using esbuild.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(here, "..");
const repoRoot = path.resolve(extRoot, "../..");

function resolveEsbuildPath() {
  const candidates = [
    path.join(extRoot, "package.json"),
    path.join(repoRoot, "packages/studio-ui/package.json"),
    path.join(repoRoot, "packages/cli/package.json"),
    path.join(repoRoot, "package.json")
  ];
  for (const pkg of candidates) {
    try {
      return createRequire(pkg).resolve("esbuild");
    } catch {
      // try next candidate
    }
  }
  throw new Error("Could not resolve esbuild for integrations/vscode build");
}

const esbuild = await import(pathToFileURL(resolveEsbuildPath()).href);

// Release builds bake the PostHog ingest key and host in from the environment (the release workflow passes
// repository variables). Source control holds no key; an unset value keeps telemetry a no-op.
const define = {
  __OMEGA_BUILD_POSTHOG_KEY__: JSON.stringify((process.env.OMEGA_POSTHOG_KEY ?? "").trim()),
  __OMEGA_BUILD_POSTHOG_HOST__: JSON.stringify((process.env.OMEGA_POSTHOG_HOST ?? "").trim())
};
const outdir = path.join(extRoot, "dist");
mkdirSync(outdir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(extRoot, "src/extension.ts")],
  outfile: path.join(outdir, "extension.js"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode"],
  define,
  sourcemap: true,
  minify: true,
  logLevel: "info"
});

// Bundle a self-contained Omega ACP stdio server right alongside dist/extension.js
// so the VS Code extension works out-of-the-box in ANY external user repository.
// `acp-server.ts` already starts the stdio server (with real Omega backend by default,
// or echo stub when `--echo-test` / `OMEGA_ACP_ECHO_TEST=1`) when invoked directly.
await esbuild.build({
  entryPoints: [path.join(repoRoot, "packages/agent-server/src/acp-server.ts")],
  outfile: path.join(outdir, "omega-acp.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __omegaCreateRequire } from 'node:module'; const require = __omegaCreateRequire(import.meta.url);"
  },
  define,
  sourcemap: false,
  minify: false,
  logLevel: "info"
});

process.stdout.write("omega-vscode: bundled dist/extension.js and dist/omega-acp.mjs with 0 errors\n");
