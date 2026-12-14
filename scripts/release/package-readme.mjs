// The public registry README: the generated install block first, then the reviewed package README with its
// source-checkout install steps and maintainer notes left out, cut at a section boundary to a
// package-page length with a link to the full guide. Release coordinates and obsolete availability
// text are rewritten as before.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { homepageUrl } from './coordinates.mjs';
import { rewriteMentions } from './rewrite-specifiers.mjs';

/** npm cuts a registry README at 64 KiB; a package page should be far shorter than that. */
export const PACKAGE_README_MAX_BYTES = 30 * 1024;

// Level-two sections that only apply to a repository checkout or to maintainers. The generated
// install block replaces "Install"; of its "###" subsections only an installed-package example
// ("Package-root example") is kept, the rest (uninstall, source first run) goes with it.
const CHECKOUT_ONLY_SECTION = /^(install|uninstall|build from source|change notes\b.*|maintainers?\b.*)$/i;
const KEPT_SUBSECTION = /example/i;
const MAINTAINER_NOTE = /^\*?\s*maintainers?:/i;

/** Each line with whether it sits inside a code fence (fence lines themselves count as inside). */
function fencedLines(text) {
  let fence = null;
  return text.split('\n').map((line) => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (fence === null) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      return { line, fenced: true };
    }
    return { line, fenced: fence !== null };
  });
}

/** Splits Markdown into its preamble and sections at the given ATX level, ignoring "#" lines inside code fences. */
export function readmeSections(text, level = 2) {
  const pattern = new RegExp(`^#{${level}}\\s+(.+?)\\s*#*\\s*$`);
  const sections = [{ heading: null, lines: [] }];
  for (const { line, fenced } of fencedLines(text)) {
    const heading = fenced ? null : line.match(pattern);
    if (heading) sections.push({ heading: heading[1].replace(/`/g, ''), lines: [line] });
    else sections.at(-1).lines.push(line);
  }
  return sections.map((section) => ({ heading: section.heading, text: section.lines.join('\n') }));
}

/**
 * Drops maintainer-only paragraphs ("*Maintainers: ...", outside code fences) and a trailing
 * thematic break (a "---" after a blank line, never a setext underline). Every other byte stays.
 */
function withoutMaintainerNotes(text) {
  const lines = fencedLines(text);
  const out = [];
  for (let index = 0; index < lines.length; index += 1) {
    const { line, fenced } = lines[index];
    const startsParagraph = index === 0 || lines[index - 1].line.trim() === '';
    if (!fenced && startsParagraph && MAINTAINER_NOTE.test(line.trim())) {
      while (index + 1 < lines.length && lines[index + 1].line.trim() !== '' && !lines[index + 1].fenced) index += 1;
      continue;
    }
    out.push(line);
  }
  let result = out.join('\n').trimEnd();
  while (/\n[ \t]*\n[ \t]*(---+|\*\*\*+|___+)[ \t]*$/.test(result) || /^[ \t]*(---+|\*\*\*+|___+)[ \t]*$/.test(result)) {
    result = result.replace(/(^|\n)[ \t]*(---+|\*\*\*+|___+)[ \t]*$/, '').trimEnd();
  }
  return result.replace(/\n{3,}$/, '');
}

/** Blank-line separated blocks of Markdown; a code fence stays in one block. */
function paragraphs(text) {
  const blocks = [[]];
  for (const { line, fenced } of fencedLines(text)) {
    if (!fenced && line.trim() === '') { if (blocks.at(-1).length > 0) blocks.push([]); }
    else blocks.at(-1).push(line);
  }
  return blocks.filter((block) => block.length > 0).map((block) => block.join('\n'));
}

/** The level-two sections a package page carries, with checkout-only ones replaced by their kept examples. */
function publishedSections(sections) {
  return sections.flatMap((section) => {
    if (!CHECKOUT_ONLY_SECTION.test(section.heading.trim())) return [section.text];
    return readmeSections(section.text, 3).slice(1).filter((sub) => KEPT_SUBSECTION.test(sub.heading)).map((sub) => sub.text.replace(/^###/, '##'));
  }).map(withoutMaintainerNotes).filter((text) => text.trim() !== '');
}

/**
 * The package page: the generated header and install block, the source README's overview (its own
 * title dropped) and its sections in order, skipping any that would pass the size limit, then where
 * the rest is.
 */
export function composePackageReadme(dist, { text, installText, fullReadmeUrl, maxBytes = PACKAGE_README_MAX_BYTES }) {
  const sections = readmeSections(text);
  const preamble = withoutMaintainerNotes(sections[0].text.replace(/^\s*#\s+.*\n/, '')).replace(/^\s*---\s*\n/, '').trim();
  const body = publishedSections(sections.slice(1));
  const homepage = homepageUrl(dist);
  const header = installText.trimEnd();
  const more = (cut) => [
    '## Documentation',
    '',
    cut ? 'This page is shortened for the package registry. ' + (fullReadmeUrl ? `The full package guide is the [README in the repository](${fullReadmeUrl}); the` : 'The') + ` Omega documentation is at ${homepage}.` : `The Omega documentation is at ${homepage}.`,
    ''
  ].join('\n');
  const bytes = (value) => Buffer.byteLength(value, 'utf8');
  const budget = maxBytes - bytes(more(true)) - 16;
  const parts = [header];
  let used = bytes(header);
  let cut = false;
  // The overview is kept whole when it fits; a README with few or no "##" headings is cut at a
  // paragraph boundary (never inside a code fence) instead.
  for (const block of preamble ? [preamble] : []) {
    if (used + bytes(block) + 2 <= budget) { parts.push(block); used += bytes(block) + 2; continue; }
    const kept = [];
    for (const paragraph of paragraphs(block)) {
      if (used + bytes(paragraph) + 2 > budget) { cut = true; break; }
      kept.push(paragraph);
      used += bytes(paragraph) + 2;
    }
    if (kept.length > 0) parts.push(kept.join('\n\n'));
  }
  for (const section of body) {
    const size = bytes(section) + 2;
    // A section that does not fit is left to the full guide; later, shorter ones (limitations,
    // license) still make the page.
    if (used + size > budget) { cut = true; continue; }
    parts.push(section);
    used += size;
  }
  const page = `${[...parts, more(cut)].join('\n\n').trimEnd()}\n`;
  if (bytes(page) > maxBytes) throw new Error(`the package README is ${bytes(page)} bytes; the limit is ${maxBytes}`);
  return page;
}

export async function packageReadme(dist, { workspaceDir, installText, publicRegistry = false, fullReadmeUrl, maxBytes }) {
  let original = await readFile(path.join(workspaceDir, 'README.md'), 'utf8');
  // Public tarballs must not carry source-only availability claims under their mapped names.
  // Keep source-checkout build guidance, subpath documentation and package-specific limitations.
  if (publicRegistry === true) {
    original = original.replace('`@omega/core` is not on npm: the package is `"private": true`, and the `@omega/core` name on the public npm registry belongs to another project. Build the repository',
      'Install `@omega/core` from public npm with `npm install @omega/core`; its `@omega/memory` dependency is installed with it. For a source checkout, build the repository');
    original = original.replace('From the repository root, `@omega/core` resolves by name.',
      'After installation, `@omega/core` resolves by name.');
    original = original.replace('The package is not published to npm (`"private": true`). Build the repository at its root with `pnpm install && pnpm build`. From the repository root it resolves by name as `@omega/memory`.',
      'Install `@omega/memory` from public npm with `npm install @omega/memory` and import it by name as `@omega/memory`. For a source checkout, build the repository at its root with `pnpm install && pnpm build`.');
  }
  // The SDK's pre-release installation warning must not be coordinate-rewritten into a warning
  // against our own release names. Its hosted-server boundary and every API section stay intact.
  const source = original.replace('The SDK is not on npm. The package is `"private": true`, and the `@omega/sdk` and `@omega/core` names on the public npm registry belong to third parties: do not `npm install @omega/sdk`. Build the repository (`pnpm install && pnpm build` at the root) and import the built package, as the cookbooks do.',
    'For a packaged SDK, use the package-channel installation instructions below. The hosted-server requirement for managed-agent specs, under "What is in it", still applies.');
  let text = rewriteMentions(dist, source);
  // These are the source-checkout boilerplates used by pre-release packages. Never drop the
  // package-specific sentence that follows (caller-supplied clients, missing SDKs, etc.).
  text = text.replace(/It is open source \(Apache-2\.0\) but not published to npm yet\. Build the repository \(`pnpm install && pnpm build`\) and import the built package\./g,
    'It is open source (Apache-2.0). See the package-channel installation instructions below.');
  text = text.replace(/It is open source \(Apache-2\.0\), private to this workspace \(`"private": true`\) and not published to npm\. Build the repository \(`pnpm install && pnpm build`\); from the repository root it also resolves by name as `[^`]+`\./g,
    'It is open source (Apache-2.0). See the package-channel installation instructions below.');
  text = text.replace(/The package is open source \(Apache-2\.0\) but not published to npm yet\. Build the repository\s*\(`pnpm install && pnpm build`\)\. The examples below call the bin `agent-harness`; until the package\s*is published, run `node dist\/cli\.js` from this package's directory instead\./g,
    'The package is open source (Apache-2.0). The examples below call the installed `agent-harness` command. See the package-channel installation instructions below.');
  // A wrapped version occurs in some package READMEs.
  text = text.replace(/The package is open source \(Apache-2\.0\) but not published to npm yet\. Build the repository\s*\(`pnpm install && pnpm build`\) and import the built package\./g,
    'The package is open source (Apache-2.0). See the package-channel installation instructions below.');
  // Only the public registry page is composed; a private package channel keeps the whole README
  // with the install block appended, byte-for-byte as before.
  // On the public page the generated install block comes first, so pointers to it look up.
  if (publicRegistry === true) text = text.replace(/package-channel installation instructions below/g, 'package-channel installation instructions above');
  if (publicRegistry !== true) return `${text.trimEnd()}\n\n## Package channel\n\n${installText.replace(/^# .+\n\n/, '')}`;
  return composePackageReadme(dist, { text, installText, fullReadmeUrl, maxBytes });
}
