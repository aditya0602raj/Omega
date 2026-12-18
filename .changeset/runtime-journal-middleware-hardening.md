---
"@omega/core": minor
---

Added: runtime middleware tool-result short-circuiting and execution reporting, AsyncLocalStorage-scoped spend budget ledgers, learned-skills library exports, and workflow agent step `history` and `maxToolCalls` options.

Fixed: durable tool journal claim-takeover guards, replay precedence for middleware-supplied results, workflow agent history provider resolution for unregistered model IDs, and top-level `AsyncLocalStorage` import ordering in spend budgeting.

<!-- api-compatible: @omega/core#AgentWorkflowNode - adds only optional history and maxToolCalls fields to AgentWorkflowNode; all existing workflow nodes remain valid -->
<!-- api-compatible: @omega/core#RuntimeMiddleware.beforeTool - widens the return type to also accept RuntimeMiddlewareToolCallResult; all existing beforeTool callbacks remain valid -->
<!-- api-compatible: @omega/core#RuntimeMiddleware.wrapToolCall - widens the context parameter with optional declareToolExecuted on RuntimeMiddlewareToolWrapContext; all existing wrapToolCall callbacks remain valid -->
<!-- api-compatible: @omega/core/evolution#RuntimeMiddleware.beforeTool - widens the return type to also accept RuntimeMiddlewareToolCallResult; all existing beforeTool callbacks remain valid -->
<!-- api-compatible: @omega/core/evolution#RuntimeMiddleware.wrapToolCall - widens the context parameter with optional declareToolExecuted on RuntimeMiddlewareToolWrapContext; all existing wrapToolCall callbacks remain valid -->
<!-- api-compatible: @omega/core/harness-os-managed-agents#RuntimeMiddleware.beforeTool - widens the return type to also accept RuntimeMiddlewareToolCallResult; all existing beforeTool callbacks remain valid -->
<!-- api-compatible: @omega/core/harness-os-managed-agents#RuntimeMiddleware.wrapToolCall - widens the context parameter with optional declareToolExecuted on RuntimeMiddlewareToolWrapContext; all existing wrapToolCall callbacks remain valid -->
<!-- api-compatible: @omega/core/workflow#AgentWorkflowNode - adds only optional history and maxToolCalls fields to AgentWorkflowNode; all existing workflow nodes remain valid -->
