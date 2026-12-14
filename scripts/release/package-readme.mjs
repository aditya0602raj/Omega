// Keep the reviewed package README; only release coordinates and obsolete availability text change.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { rewriteMentions } from './rewrite-specifiers.mjs';

export async function packageReadme(dist, { workspaceDir, installText, publicRegistry = false }) {
  let original = await readFile(path.join(workspaceDir, 'README.md'), 'utf8');
  // The Core, SDK and Memory READMEs already give the public npm install line. Public tarballs
  // must not keep the source-only "resolves by name" claim under the mapped name; source-checkout
  // build guidance, subpath documentation and package-specific limitations stay.
  if (publicRegistry === true) {
    original = original.replace('From the repository root, `@omega/core` resolves by name.',
      'After installation, `@omega/core` resolves by name.');
  }
  let text = rewriteMentions(dist, original);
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
  return `${text.trimEnd()}\n\n## Package channel\n\n${installText.replace(/^# .+\n\n/, '')}`;
}
