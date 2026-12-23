---
"@omega/core": patch
---

Fixed: `withModelResponseCache` and `withSemanticResponseCache` now carry the `requestModel` of the provider they wrap, as Omega's other wrappers do. Traces of a cached model name the model it requests, and a managed model policy on `omega serve` or `omega dev` can judge it.

Upgrade: nothing to change. A trace that showed the provider's own ID as the request model of a cached provider now shows the model the provider requests.
