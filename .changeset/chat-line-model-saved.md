---
"@omega/cli": minor
---
Changed: in line mode, `/model <name>` now keeps the model for the project, as the full-screen terminal does, and says `(saved for this project)`. The next `omega chat` in that folder starts on it.

In a Bedrock chat in line mode, `/model` refuses a word that is no Bedrock model id or ARN, such as a typing mistake. Before, it switched and sent the word to Bedrock. `/model bedrock:<name>` still takes any name.

Upgrade: a script that switches the model of one run with `/model` in piped input now changes `.omega/chat.config.json` too. Pass `--model <id>` to choose the model of one run only.
