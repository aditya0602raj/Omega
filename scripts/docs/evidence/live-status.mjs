#!/usr/bin/env node
/**
 * @module docs/evidence/live-status
 *
 * Every integration page says what its last run against the real service was, and the index tables
 * say the same thing. The status is the page's line-2 metadata (scripts/docs/gates/_page.mjs):
 *
 *   live=live-pass | live-fail | live-blocked   a dated run against the real service; `live-checked=`
 *                                               is the run's date, and the page shows that date
 *   live=experimental-unverified                no live run confirms the integration; the page says so
 *                                               in the words of LABEL, dated by `live-checked=`
 *   live=no-service                             an Omega piece with no outside service (`vendor=omega`)
 *
 * Problems, one per line as `<file>:<line> <code> <detail>`:
 *
 *   live-missing         a ready integration page under integrations/{models,memory,observability,channels}
 *                        has no `live=`: a page presented as supported must carry a dated result or the label
 *   live-date-missing    `live=` other than no-service without `live-checked=`
 *   live-date-not-shown  a live-pass, live-fail or live-blocked page whose text does not name its date
 *   label-missing        an experimental-unverified page whose prose lacks LABEL with its date
 *   label-contradicts    a page that is not experimental-unverified shows LABEL
 *   no-service-vendor    `live=no-service` on a page whose `vendor=` is not omega
 *   index-mismatch       a row of an index status table (last column "Status", "How it is tested" or
 *                        "How it was tested") reads differently from a page it links to
 *
 *   node scripts/docs/evidence/live-status.mjs [--root <repo>]
 *
 * Exit 0: no problem. Exit 1: problems, listed on stderr. Exit 2: bad arguments.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseMeta } from "../gates/_page.mjs";
import { proseLines, tableCells } from "./_markdown-links.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** Where integration pages live, relative to the repository root. */
export const INTEGRATIONS = "docs/public-docs/integrations";

/** The areas whose ready integration pages must carry `live=`. */
export const AREAS = ["models", "memory", "observability", "channels"];

/** The pages whose status tables must agree with the pages they link to, relative to INTEGRATIONS. */
export const INDEX_PAGES = ["index.md", "by-vendor.md", "models/index.md", "memory/index.md"];

/** The words an experimental-unverified page shows; `(status as of <live-checked>)` follows. */
export const LABEL = "Experimental: not yet verified against the live service";

const labelFor = (date) => `${LABEL} (status as of ${date})`;
const STATUS_HEADER = /^(status|how it (is|was) tested)$/i;
const DATED = new Set(["live-pass", "live-fail", "live-blocked"]);
const plain = (cell) => cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").trim();
const isDelimiterRow = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

/**
 * The `live=` value an index cell states, from its first words: "Experimental…" is
 * experimental-unverified, "Live, failed…" or "Failed…" live-fail, "Blocked…" live-blocked, any other
 * "Live…" live-pass. Anything else ("Key pending", "Not run") states no result: null.
 */
export function cellStatus(cell) {
  const text = plain(cell);
  if (/^experimental\b/i.test(text)) return "experimental-unverified";
  if (/^(live,?\s+)?fail(ed|s)?\b/i.test(text)) return "live-fail";
  if (/^(live,?\s+)?blocked\b/i.test(text)) return "live-blocked";
  if (/^live\b/i.test(text)) return "live-pass";
  return null;
}

/** Markdown files under `dir`, recursively, sorted; `_` and `.` directories are skipped as the site skips them. */
function markdownFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...markdownFiles(full));
    else if (entry.name.endsWith(".md")) out.push(full);
  }
  return out;
}

/**
 * `text` without its HTML comments (the metadata line among them), found with indexOf rather than a
 * regex replace; an unclosed `<!--` hides the rest of the text, as it does in HTML.
 */
function withoutComments(text) {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<!--", at);
    if (open === -1) return out + text.slice(at);
    out += text.slice(at, open);
    const close = text.indexOf("-->", open + 4);
    if (close === -1) return out;
    at = close + 3;
  }
}

/** One integration page: its repo-relative path, its metadata values (null without metadata) and its text. */
function readPage(root, file) {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const meta = parseMeta(lines);
  return { file: path.relative(root, file).split(path.sep).join("/"), text, lines, meta: meta ? meta.values : null, metaLine: meta ? meta.line + 1 : 1 };
}

/** The problems of one page's own status (not the index tables). */
export function pageProblems(page) {
  const problems = [];
  const add = (code, detail, line = page.metaLine) => problems.push({ file: page.file, line, code, detail });
  const meta = page.meta ?? {};
  const live = meta.live;
  const inArea = AREAS.some((area) => page.file.startsWith(`${INTEGRATIONS}/${area}/`));
  if (live === undefined) {
    if (inArea && meta.type === "integration" && meta.status === "ready") {
      add("live-missing", "add live=<live-pass|live-fail|live-blocked> live-checked=<date>, or live=experimental-unverified with the label, to the line-2 metadata");
    }
    return problems;
  }
  const date = meta["live-checked"];
  if (live !== "no-service" && date === undefined) add("live-date-missing", `live=${live} needs live-checked=<YYYY-MM-DD>`);
  if (live === "no-service" && meta.vendor !== "omega") add("no-service-vendor", `live=no-service is for Omega's own pieces (vendor=omega), not vendor=${meta.vendor ?? "(none)"}`);
  const prose = proseLines(page.text);
  const labelled = prose.find((entry) => entry.text.includes(LABEL));
  if (live === "experimental-unverified") {
    if (date !== undefined && !prose.some((entry) => entry.text.includes(labelFor(date)))) add("label-missing", `the page's prose must say "${labelFor(date)}"`);
  } else if (labelled) {
    add("label-contradicts", `live=${live}, but the page says "${LABEL}"`, labelled.line);
  }
  if (DATED.has(live) && date !== undefined && !withoutComments(page.text).includes(date)) {
    add("live-date-not-shown", `live=${live} live-checked=${date}, but the page never shows ${date}`);
  }
  return problems;
}

/**
 * The rows of an index page's status tables: `{ line, cell, targets }`, where `targets` are the
 * repo-relative pages the row's other cells link to (anchors dropped).
 */
export function statusRows(indexFile, markdown) {
  const rows = [];
  const lines = proseLines(markdown);
  for (let index = 0; index + 1 < lines.length; index += 1) {
    const header = lines[index];
    const delimiter = lines[index + 1];
    if (!header.text.includes("|") || delimiter.line !== header.line + 1 || !isDelimiterRow(delimiter.text)) continue;
    const headings = tableCells(header.text);
    if (!STATUS_HEADER.test(plain(headings[headings.length - 1] ?? ""))) continue;
    let at = index + 2;
    while (at < lines.length && lines[at].line === lines[at - 1].line + 1 && lines[at].text.includes("|")) {
      const cells = tableCells(lines[at].raw);
      const targets = [];
      for (const cell of cells.slice(0, -1)) {
        for (const match of cell.matchAll(/\]\(([^)\s#]+\.md)(#[^)]*)?\)/g)) {
          if (/^[a-z]+:/i.test(match[1])) continue;
          targets.push(path.posix.normalize(path.posix.join(path.posix.dirname(indexFile), match[1])));
        }
      }
      rows.push({ line: lines[at].line, cell: cells[cells.length - 1] ?? "", targets: [...new Set(targets)] });
      at += 1;
    }
    index = at - 1;
  }
  return rows;
}

/** Every problem under `root`: each page's own status, then each index row that disagrees with a page. */
export function checkLiveStatus(root = REPO) {
  const pages = new Map();
  for (const area of AREAS) {
    for (const file of markdownFiles(path.join(root, INTEGRATIONS, area))) {
      const page = readPage(root, file);
      pages.set(page.file, page);
    }
  }
  const problems = [];
  for (const page of pages.values()) problems.push(...pageProblems(page));
  for (const relative of INDEX_PAGES) {
    const indexFile = `${INTEGRATIONS}/${relative}`;
    if (!existsSync(path.join(root, indexFile))) continue;
    for (const row of statusRows(indexFile, readFileSync(path.join(root, indexFile), "utf8"))) {
      const stated = cellStatus(row.cell);
      for (const target of row.targets) {
        const live = pages.get(target)?.meta?.live;
        if (live === undefined || live === "no-service" || stated === live) continue;
        problems.push({
          file: indexFile,
          line: row.line,
          code: "index-mismatch",
          detail: `"${plain(row.cell)}" reads as ${stated ?? "no live result"}, but ${target.slice(INTEGRATIONS.length + 1)} has live=${live}`
        });
      }
    }
  }
  return problems;
}

export function main(argv, { root = REPO, stdout = process.stdout, stderr = process.stderr } = {}) {
  let base = root;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--root" && argv[index + 1]) base = path.resolve(argv[++index]);
    else {
      stderr.write(`live-status: unknown argument ${argv[index]}\nusage: node scripts/docs/evidence/live-status.mjs [--root <repo>]\n`);
      return 2;
    }
  }
  const problems = checkLiveStatus(base);
  for (const problem of problems) stderr.write(`${problem.file}:${problem.line} ${problem.code} ${problem.detail}\n`);
  stdout.write(`live-status: ${problems.length} problem(s)\n`);
  return problems.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exitCode = main(process.argv.slice(2));
