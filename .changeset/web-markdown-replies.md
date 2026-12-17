---
"@omega/cli": patch
---

Changed: `omega web` renders replies as markdown and shows when a reply is on its way. Replies used to show raw `**bold**`, `- ` lists, code fences and tables, and the reply box sat empty while the model worked. Now headings, lists, bold and italic, inline code, code blocks (with a language label and a Copy button), quotes and tables render, links open in a new tab (http and https only), and three pulsing dots show until the first words arrive. A turn that ends with no text says "No reply came back." The page builds the reply from text nodes, never HTML, so model output cannot inject markup. `omega web --backend claude-code` also works again: every message used to fail with "No provider is registered for model 'sonnet'".
