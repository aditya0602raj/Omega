#!/usr/bin/env node
// The PyPI long description's link check, run by publish.yml before omega-client is uploaded.
//
//   node scripts/ci/publish/pypi-readme-links.mjs [--http] <README.md> [...]
//
// PyPI renders the package README on its own page, where a repository-relative link (`../docs/x.md`,
// `docs/x.md`, `/x`) or an in-page anchor resolves nowhere. This refuses every link target in a
// Markdown link, image, reference definition or HTML href/src that is not `https://`, `http://` or
// `mailto:`. Fenced code, code spans and HTML comments are not read. No dependencies: the PyPI job
// runs it without installing anything. With `--http`, every absolute http(s) link is also fetched
// (redirects followed, a few tries) and must answer 2xx, so a moved or deleted page fails the release
// before it reaches PyPI. Exit 0 pass; 1 a relative or broken link (each is printed); 2 usage or an
// unreadable file.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `text` with fenced code, code spans and HTML comments blanked (same length, newlines kept). */
export function maskCode(text) {
  const blank = (part) => part.replace(/[^\n]/g, " ");
  let fence = null;
  const lines = text.split("\n").map((line) => {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (!open) return line;
      fence = open[1];
      return blank(line);
    }
    if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
    return blank(line);
  });
  return lines
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, blank);
}

// An inline link or image `[text](target ...)` (group 1), or a reference definition `[label]: target` (group 2).
const MARKDOWN_LINK = /!?\[(?:[^[\]]|\[[^[\]]*\])*\]\(\s*(<[^<>\n]*>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)|^[ \t]*\[[^\]\n]+\]:[ \t]*(<[^<>\n]*>|\S+)/gm;
const HTML_LINK = /<[a-z][^>]*?\s(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const ABSOLUTE = /^(?:https?:\/\/|mailto:)/i;

/** Every link target in `text` that PyPI cannot resolve, as `{ line, target }`, in file order. */
export function relativeLinks(text) {
  const masked = maskCode(text);
  const found = [];
  const lineOf = (index) => masked.slice(0, index).split("\n").length;
  for (const match of masked.matchAll(MARKDOWN_LINK)) {
    const target = (match[1] ?? match[2]).replace(/^<|>$/g, "");
    if (!ABSOLUTE.test(target)) found.push({ index: match.index, line: lineOf(match.index), target });
  }
  for (const match of masked.matchAll(HTML_LINK)) {
    const target = (match[1] ?? match[2]).trim();
    if (!ABSOLUTE.test(target)) found.push({ index: match.index, line: lineOf(match.index), target });
  }
  return found.sort((a, b) => a.index - b.index).map(({ line, target }) => ({ line, target }));
}

/** Every distinct absolute http(s) link target in `text`, in file order, as `{ line, target }`. */
export function absoluteLinks(text) {
  const masked = maskCode(text);
  const found = [];
  const lineOf = (index) => masked.slice(0, index).split("\n").length;
  for (const match of masked.matchAll(MARKDOWN_LINK)) {
    const target = (match[1] ?? match[2]).replace(/^<|>$/g, "");
    if (/^https?:\/\//i.test(target)) found.push({ index: match.index, target });
  }
  for (const match of masked.matchAll(HTML_LINK)) {
    const target = (match[1] ?? match[2]).trim();
    if (/^https?:\/\//i.test(target)) found.push({ index: match.index, target });
  }
  const seen = new Set();
  return found
    .sort((a, b) => a.index - b.index)
    .filter(({ target }) => !seen.has(target) && seen.add(target))
    .map(({ index, target }) => ({ line: lineOf(index), target }));
}

/**
 * The HTTP status `target` answers with (redirects followed; the `#fragment` is not sent), or the
 * error message when it never answers. A non-2xx answer or an error is retried `tries` times.
 */
export async function linkStatus(target, { tries = 3, timeoutMs = 15000, fetchImpl = fetch, delayMs = 1000 } = {}) {
  let last = "";
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const response = await fetchImpl(target.replace(/#.*$/, ""), {
        method: "GET",
        redirect: "follow",
        headers: { "user-agent": "omega-pypi-readme-link-check" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel().catch(() => {});
      if (response.status >= 200 && response.status < 300) return { ok: true, status: response.status };
      last = `HTTP ${response.status}`;
      if (response.status >= 400 && response.status < 500 && response.status !== 429) break;
    } catch (error) {
      last = error?.message ?? String(error);
    }
    if (attempt < tries && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
  }
  return { ok: false, status: last };
}

async function main(argv) {
  const http = argv.includes("--http");
  const files = argv.filter((arg) => arg !== "--http");
  if (files.length === 0) {
    console.error("usage: node scripts/ci/publish/pypi-readme-links.mjs [--http] <README.md> [...]");
    return 2;
  }
  let failed = false;
  for (const file of files) {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      console.error(`${file}: cannot be read (${error.message})`);
      return 2;
    }
    const links = relativeLinks(text);
    for (const { line, target } of links) console.error(`${file}:${line}: ${target} is not an absolute https:// link, so it resolves nowhere on PyPI`);
    if (links.length === 0) console.log(`${file}: every link is absolute`);
    failed ||= links.length > 0;
    if (!http) continue;
    const absolute = absoluteLinks(text);
    const results = await Promise.all(absolute.map(async (link) => ({ ...link, ...(await linkStatus(link.target)) })));
    for (const { line, target, ok, status } of results) {
      if (!ok) console.error(`${file}:${line}: ${target} did not answer 2xx (${status}), so it is broken on PyPI`);
    }
    const broken = results.filter((result) => !result.ok).length;
    if (broken === 0) console.log(`${file}: all ${results.length} absolute links answer 2xx`);
    failed ||= broken > 0;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
