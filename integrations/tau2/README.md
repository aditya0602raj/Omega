# Omega Policy-Verified Agent Runtime & `tau2-bench` / `τ³` Adapter

This integration provides a domain-agnostic **Omega Policy-Verified Agent Runtime** (`policy_runtime.py`, `kb_retrieval.py`, `llm_router.py`) and a thin `tau2-bench` `v1.0.1` adapter (`tau2_adapter.py`) covering Airline, Retail, Telecom (`τ²`), and Banking Knowledge (`τ³`).

## Architecture (100% Domain-Agnostic)

1. **`policy_runtime.py`** — Zero `tau2` imports; reusable across any policy-governed tool-calling agent:
   - `OMEGA_POLICY_GOVERNANCE_PROTOCOL`: Domain-agnostic read-before-act, exhaustive option scanning, blocker-first pre-commit confirmation, and escalation principles.
   - `DeterministicFactExtractor`: Generic structured JSON & key-value record summarizer (option catalogs, numeric sums/min/max/ratios, and calendar/Mon-Fri weekday deltas).
   - `DeterministicCalcTools`: Pure AST-safe arithmetic (`calculate`) and date/weekday calculators (`date_difference_report`, `add_days_report`).
   - `ToolContractGuard`: 0ms JSON-Schema validation, verbatim ID grounding for mutating tool calls, write-idempotency guard, and optional KB read-before-act gate.
   - `VerbatimEvidenceVerifier`: Pure single-model fresh unanchored pre-write and selective pre-reply policy auditors requiring verbatim `EVIDENCE:` quotes verified against observed policy/tool/conversation text (fail-open if ungrounded).
2. **`kb_retrieval.py`** — Query-blind hybrid BM25 + dense semantic + overlapping-chunk RRF retriever with an offline structural cross-reference graph (quoted titles, headings, shared tool identifiers, and normative-density policy links).
3. **`llm_router.py`** — Direct OpenAI + OpenRouter HTTP client reading keys strictly from environment (`OPENAI_API_KEY`, `OPENROUTER_API_KEY`), tracking per-provider USD spend separately, and enforcing a hard `--max-usd` ceiling.
4. **`tau2_adapter.py`** — Runs unmodified `tau2-bench v1.0.1` (`Orchestrator`, `UserSimulator`, `evaluate_simulation(..., EvaluationType.ALL)`) in matched `--arm on` vs `--arm off` modes, writing resume-safe JSONL logs and native `tau2` `Results` JSON compatible with `tau2 submit validate`.

## Usage

```bash
# Run unit tests & static anti-hardcoding audit
python3 -m unittest integrations/tau2/test_policy_runtime.py -v

# Run matched ON vs OFF under official 1.x protocol (user_llm=gpt-5.2 low, seed=300, k=4)
python3 integrations/tau2/tau2_adapter.py \
  --domains airline retail telecom banking_knowledge \
  --arm on \
  --agent-model deepseek/deepseek-v4.1-flash-1214 \
  --user-model openai/gpt-5.2 \
  --user-reasoning-effort low \
  --judge-model openai/gpt-5.2 \
  --num-trials 4 \
  --seed 300 \
  --max-usd 80.0 \
  --out-dir /tmp/sota-tau-out/run_on
```
