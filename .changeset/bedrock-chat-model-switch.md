---
"@omega/cli": patch
---
Fixed: in a chat on Amazon Bedrock, `/model` with another Bedrock model id or ARN now switches to it, in line mode and in the full-screen terminal, and the full-screen model list shows Bedrock. Before, line mode refused the switch and the full-screen terminal opened a list without Bedrock.
