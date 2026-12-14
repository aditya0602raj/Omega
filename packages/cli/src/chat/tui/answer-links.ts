import { realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { sanitizeLinkUrl } from "./markdown-format.js";

export interface AnswerLink { label: string; href: string; }

const targets = /https?:\/\/[^\s<>"'\x60]+|(?:\.\/)?(?:[\w.-]+\/)*[\w-]+\.[a-z0-9]{1,12}\b/giu;

/** Resolve files only when the reader asks. Keep terminal links inside the real workspace. */
export function answerLinks(text: string, workspace?: string): AnswerLink[] {
  const found = new Map<string, AnswerLink>();
  let candidates = 0;
  for (const match of text.matchAll(targets)) {
    if (++candidates > 100 || found.size >= 20) break;
    if (match.index && !/[\s(`"'\[]/u.test(text[match.index - 1]!)) continue;
    const label = match[0].replace(/[.,;!?)\]]+$/u, "");
    try {
      const url = sanitizeLinkUrl(label);
      if (url) {
        const parsed = new URL(url);
        if (!parsed.username && !parsed.password) found.set(label, { label, href: parsed.href });
      } else if (workspace && !label.includes("..") && !label.includes(":")) {
        const root = realpathSync(workspace);
        const file = realpathSync(path.resolve(root, label));
        const relative = path.relative(root, file);
        if (!relative.startsWith("..") && !path.isAbsolute(relative) && statSync(file).isFile()) {
          found.set(label, { label, href: pathToFileURL(file).href });
        }
      }
    } catch { /* The original plain text remains available for missing files and malformed URLs. */ }
  }
  return [...found.values()];
}
