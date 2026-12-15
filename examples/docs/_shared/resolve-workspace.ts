/**
 * Resolve-only loader for running `@future-agi/omega*` and `@omega/*` scripts LIVE inside a built
 * repository checkout, without installing the offline docs network guard or model test stand-in.
 *
 * Usage (live model calls):
 *   OMEGA_MODEL=openrouter:qwen/qwen3-coder OPENROUTER_API_KEY=... \
 *     node --import tsx --import ./examples/docs/_shared/resolve-workspace.ts <file.ts>
 *
 * For keyless offline checks that block real network calls, use `./examples/docs/_shared/preload.ts`.
 */
import * as nodeModule from "node:module";
// @ts-expect-error: plain JavaScript on purpose (see workspace-resolve.mjs header).
import { resolveSync } from "./workspace-resolve.mjs";

if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({ resolve: resolveSync });
} else {
  nodeModule.register("./workspace-resolve.mjs", import.meta.url);
}
