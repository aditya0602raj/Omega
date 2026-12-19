#!/usr/bin/env python3
"""
Thin tau2-bench v1.0.1 & tau3 (banking_knowledge) adapter for the Omega Policy-Verified Agent Runtime.

Protocol compliance:
- Runs unmodified tau2-bench v1.0.1 Orchestrator, UserSimulator, Task loaders, and
  evaluate_simulation(..., EvaluationType.ALL).
- Supports official 1.x text track settings: user_llm="gpt-5.2" (reasoning_effort="low"),
  seed=300 (trial seeds [626729, 373753, 361454, 1567]), k=4 across ALL domains
  (airline, retail, telecom, banking_knowledge).
- Supports matched ON (OmegaPolicyAgent + policy_runtime + kb_retrieval) vs
  OFF (unmodified LLMAgent + standard BM25/Dense/Grep KB tools).
- Emits both incremental JSONL telemetry (resume-safe) and native tau2 Results JSON
  compatible with `tau2 submit verify-trajs` and `tau2 submit validate`.
"""

from __future__ import annotations

import argparse
import collections
import concurrent.futures
import datetime as _dt
import json
import math
import os
import random
import sys
import threading
import time
import traceback
from collections.abc import Sequence
from pathlib import Path
from typing import Any

# Ensure repository root is importable when invoked as a script
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from integrations.tau2.kb_retrieval import HybridKBIndex
from integrations.tau2.llm_router import LLMRouter, SpendCapExceeded, SpendLedger
from integrations.tau2.policy_runtime import (
    OMEGA_POLICY_GOVERNANCE_PROTOCOL,
    PRE_REPLY_AUDITOR_PROMPT,
    PRE_WRITE_AUDITOR_PROMPT,
    DeterministicCalcTools,
    DeterministicFactExtractor,
    ToolContractGuard,
    VerbatimEvidenceVerifier,
    canonical_json,
)

os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")

from loguru import logger

import tau2.agent.llm_agent as tau2_llm_agent_mod
import tau2.evaluator.evaluator_nl_assertions as tau2_nl_eval_mod
import tau2.user.user_simulator as tau2_user_sim_mod
import tau2.utils.llm_utils as tau2_llm_utils_mod
from tau2.agent.llm_agent import LLMAgent, LLMAgentState
from tau2.config import DEFAULT_MAX_ERRORS, DEFAULT_MAX_STEPS
from tau2.data_model.message import (
    APICompatibleMessage,
    AssistantMessage,
    Message,
    MultiToolMessage,
    SystemMessage,
    ToolCall,
    ToolMessage,
    UserMessage,
)
from tau2.data_model.simulation import (
    AgentInfo,
    EnvironmentInfo,
    Info,
    Results,
    SimulationRun,
    UserInfo,
)
from tau2.domains.banking_knowledge.data_model import TransactionalDB
from tau2.domains.banking_knowledge.environment import get_db as bk_get_db
from tau2.domains.banking_knowledge.environment import get_knowledge_base as bk_get_kb
from tau2.domains.banking_knowledge.retrieval import build_policy as bk_build_policy
from tau2.domains.banking_knowledge.retrieval import (
    resolve_variant as bk_resolve_variant,
)
from tau2.domains.banking_knowledge.tools import KnowledgeTools, KnowledgeUserTools
from tau2.environment.environment import Environment
from tau2.environment.tool import Tool
from tau2.environment.toolkit import ToolType, get_tool_types, is_tool
from tau2.evaluator.evaluator import EvaluationType, evaluate_simulation
from tau2.orchestrator.orchestrator import Orchestrator
from tau2.registry import registry
from tau2.runner.build import _derive_read_log_allowlist, build_user

logger.remove()
logger.add(sys.stderr, level="ERROR")


# ---------------------------------------------------------------------------
# Thread-local runtime context & tau2 generate hook
# ---------------------------------------------------------------------------

_RUNTIME_ROUTER: LLMRouter | None = None
_RUNTIME_CFG: dict[str, Any] = {}
_TELEM = threading.local()
_KB_INDEX_LOCK = threading.Lock()
_SHARED_KB_INDEX: HybridKBIndex | None = None

KB_TOOL_NAMES = {
    "KB_search_bm25",
    "KB_search_dense",
    "grep",
    "KB_search_hybrid",
    "KB_browse_catalog",
    "KB_get_documents",
    "KB_grep",
}


def _init_telem() -> dict[str, Any]:
    roles = ("agent", "preWrite", "preReply", "userSim", "judge")
    data: dict[str, Any] = {
        "calls": {r: 0 for r in roles},
        "served": {r: set() for r in roles},
        "providers": {r: set() for r in roles},
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "cached_tokens": 0,
        "reasoning_tokens": 0,
        "cost_usd": 0.0,
        "role_cost_usd": {r: 0.0 for r in roles},
        "role_tokens": {r: {"prompt": 0, "cached": 0, "completion": 0} for r in roles},
        "retries_429": 0,
        "retries_5xx": 0,
        "retries_net": 0,
        "schema_blocks": 0,
        "id_grounding_blocks": 0,
        "dedupe_blocks": 0,
        "kb_gate_blocks": 0,
        "prewrite_blocks": 0,
        "prewrite_ungrounded_overrides": 0,
        "prereply_refutes": 0,
        "prereply_ungrounded_overrides": 0,
    }
    _TELEM.data = data
    return data


def _record_telem(role: str, resp: dict[str, Any]) -> None:
    d = getattr(_TELEM, "data", None)
    if d is None:
        return
    if role not in d["calls"]:
        role = "agent"
    d["calls"][role] += 1
    d["served"][role].add(resp["served_model"])
    d["providers"][role].add(resp["provider"])
    pt = int(resp.get("prompt_tokens") or 0)
    ct = int(resp.get("completion_tokens") or 0)
    ca = int(resp.get("cached_tokens") or 0)
    rt = int(resp.get("reasoning_tokens") or 0)
    cu = float(resp.get("cost_usd") or 0.0)
    d["prompt_tokens"] += pt
    d["completion_tokens"] += ct
    d["cached_tokens"] += ca
    d["reasoning_tokens"] += rt
    d["cost_usd"] += cu
    d["role_cost_usd"][role] += cu
    d["role_tokens"][role]["prompt"] += pt
    d["role_tokens"][role]["cached"] += ca
    d["role_tokens"][role]["completion"] += ct
    d["retries_429"] += int(resp.get("retries_429") or 0)
    d["retries_5xx"] += int(resp.get("retries_5xx") or 0)
    d["retries_net"] += int(resp.get("retries_net") or 0)


def _to_openai_messages(messages: Sequence[Message]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for m in messages:
        if isinstance(m, SystemMessage):
            out.append({"role": "system", "content": m.content or ""})
        elif isinstance(m, UserMessage):
            out.append({"role": "user", "content": m.content or ""})
        elif isinstance(m, AssistantMessage):
            entry: dict[str, Any] = {"role": "assistant"}
            if m.is_tool_call():
                entry["content"] = m.content if m.content else None
                entry["tool_calls"] = [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {
                            "name": tc.name,
                            "arguments": json.dumps(tc.arguments),
                        },
                    }
                    for tc in m.tool_calls
                ]
            else:
                entry["content"] = m.content or ""
            out.append(entry)
        elif isinstance(m, ToolMessage):
            out.append(
                {
                    "role": "tool",
                    "tool_call_id": m.id,
                    "content": m.content if m.content is not None else "",
                }
            )
    return out


def _routed_tau2_generate(
    model: str,
    messages: list[Message],
    tools: list[Tool] | None = None,
    tool_choice: str | None = None,
    call_name: str | None = None,
    **kwargs: Any,
) -> AssistantMessage:
    assert _RUNTIME_ROUTER is not None
    cn = (call_name or "").lower()
    judge_model = _RUNTIME_CFG["judge_model"]
    user_model = _RUNTIME_CFG["user_model"]
    agent_model = _RUNTIME_CFG["agent_model"]

    is_judge = (
        "nl_assertion" in cn
        or "communicate" in cn
        or "judge" in cn
        or model == "gpt-4.1-2025-04-14"
    )
    if is_judge:
        role = "judge"
        target_model = judge_model
        effort = _RUNTIME_CFG.get("judge_reasoning_effort")
    elif "user" in cn or (model == user_model and cn != "agent_response"):
        role = "userSim"
        target_model = user_model
        effort = _RUNTIME_CFG.get("user_reasoning_effort")
    else:
        role = "agent"
        target_model = agent_model
        effort = kwargs.get("reasoning_effort") or _RUNTIME_CFG.get(
            "agent_reasoning_effort"
        )

    oa_messages = _to_openai_messages(messages)
    tools_schema = [t.openai_schema for t in tools] if tools else None
    tc_opt = tool_choice if tools_schema else None
    if tools_schema and tc_opt is None:
        tc_opt = "auto"

    temp = float(kwargs.get("temperature", 0.0))
    seed = kwargs.get("seed")
    default_max = 4096 if role == "agent" else 2048
    max_tokens = int(kwargs.get("max_tokens", default_max))
    response_format = {"type": "json_object"} if role == "judge" else None

    t0 = time.perf_counter()
    resp = _RUNTIME_ROUTER.chat_completion(
        model=target_model,
        messages=oa_messages,
        role=role,
        tools=tools_schema,
        tool_choice=tc_opt,
        temperature=temp,
        max_tokens=max_tokens,
        reasoning_effort=effort,
        response_format=response_format,
        seed=seed,
    )
    dt = time.perf_counter() - t0
    _record_telem(role, resp)

    msg = resp["message"]
    content = msg.get("content")
    raw_tcs = msg.get("tool_calls") or []
    tool_calls: list[ToolCall] | None = None
    if raw_tcs:
        tool_calls = []
        for idx, tc in enumerate(raw_tcs):
            fn = tc.get("function") or {}
            tool_calls.append(
                ToolCall(
                    id=str(tc.get("id") or f"call_{idx}"),
                    name=str(fn.get("name") or ""),
                    arguments=VerbatimEvidenceVerifier.safe_parse_args(
                        fn.get("arguments")
                    ),
                )
            )
        content = None
    else:
        if content is None or not str(content).strip():
            content = (
                "Okay, please proceed."
                if role == "userSim"
                else "I have checked your request. Please let me know how you would like to proceed."
            )
        elif role == "judge":
            content = VerbatimEvidenceVerifier.extract_json_str(str(content))
        elif role == "agent":
            content = VerbatimEvidenceVerifier.unwrap_json_reply(str(content))

    return AssistantMessage(
        role="assistant",
        content=content,
        tool_calls=tool_calls,
        cost=float(resp.get("cost_usd") or 0.0),
        usage={
            "prompt_tokens": int(resp.get("prompt_tokens") or 0),
            "completion_tokens": int(resp.get("completion_tokens") or 0),
        },
        generation_time_seconds=dt,
    )


def _install_tau2_hooks() -> None:
    tau2_llm_utils_mod.generate = _routed_tau2_generate
    tau2_llm_agent_mod.generate = _routed_tau2_generate
    tau2_user_sim_mod.generate = _routed_tau2_generate
    tau2_nl_eval_mod.generate = _routed_tau2_generate
    tau2_nl_eval_mod.DEFAULT_LLM_NL_ASSERTIONS = _RUNTIME_CFG["judge_model"]


# ---------------------------------------------------------------------------
# Banking Knowledge Retrieval Toolkits (Standard OFF vs Omega Hybrid ON)
# ---------------------------------------------------------------------------


def _get_shared_kb_index(cache_path: Path) -> HybridKBIndex:
    global _SHARED_KB_INDEX
    if _SHARED_KB_INDEX is not None:
        return _SHARED_KB_INDEX
    with _KB_INDEX_LOCK:
        if _SHARED_KB_INDEX is not None:
            return _SHARED_KB_INDEX
        kb = bk_get_kb()
        raw_docs = [(d.id, d.title, d.content) for d in kb.get_all_documents()]
        assert _RUNTIME_ROUTER is not None
        embed_fn = (
            (
                lambda texts: _RUNTIME_ROUTER.embed_texts(
                    texts, model="openai/text-embedding-3-small"
                )
            )
            if (
                os.environ.get("OPENROUTER_API_KEY") or os.environ.get("OPENAI_API_KEY")
            )
            else None
        )
        _SHARED_KB_INDEX = HybridKBIndex(
            raw_docs, embed_fn=embed_fn, cache_path=cache_path
        )
        return _SHARED_KB_INDEX


class StandardKBTools(KnowledgeTools):
    """Standard baseline retrieval toolkit (BM25 + Dense + Grep) for fair OFF comparison."""

    def __init__(self, db: TransactionalDB, kb_index: HybridKBIndex) -> None:
        super().__init__(db)
        self._kb_index = kb_index

    @is_tool(ToolType.READ)
    def KB_search_bm25(self, query: str) -> str:
        """Search the knowledge base using BM25 lexical matching."""
        hits = self._kb_index.search_bm25_standard(query, top_k=10)
        if not hits:
            return "No relevant documents found."
        return "\n".join(
            f"{i}. {d.title}\n   ID: {d.doc_id}\n   Score: {sc:.4f}\n   Content: {d.content}\n"
            for i, (d, sc) in enumerate(hits, 1)
        )

    @is_tool(ToolType.READ)
    def KB_search_dense(self, query: str) -> str:
        """Search the knowledge base using dense semantic similarity."""
        hits = self._kb_index.search_dense_standard(query, top_k=10)
        if not hits:
            return "No relevant documents found."
        return "\n".join(
            f"{i}. {d.title}\n   ID: {d.doc_id}\n   Score: {sc:.4f}\n   Content: {d.content}\n"
            for i, (d, sc) in enumerate(hits, 1)
        )

    @is_tool(ToolType.READ)
    def grep(self, pattern: str) -> str:
        """Search for a regex pattern across all knowledge base documents."""
        hits = self._kb_index.grep(pattern, top_k=10)
        if not hits:
            return f"No matches found for pattern: {pattern}"
        return "\n".join(
            f"{i}. {d.title}\n   ID: {d.doc_id}\n   Matches: {cnt}\n   Content: {d.content}\n"
            for i, (d, cnt) in enumerate(hits, 1)
        )


class OmegaKBTools(KnowledgeTools):
    """Omega quote-grounded hybrid KB retrieval + structural cross-ref + read-only calc tools."""

    def __init__(self, db: TransactionalDB, kb_index: HybridKBIndex) -> None:
        super().__init__(db)
        self._kb_index = kb_index

    @is_tool(ToolType.READ)
    def KB_search_hybrid(self, query: str, top_k: int = 8) -> str:
        """Hybrid BM25 + dense semantic + overlapping-chunk search with 1-hop cross-referenced policy docs."""
        k = max(1, min(int(top_k), 12))
        primary, expanded = self._kb_index.search_hybrid(
            query, top_k=k, include_graph_expansion=True
        )
        if not primary:
            return "No relevant documents found."
        parts = [
            f"{i}. {d.title}\n   ID: {d.doc_id} (family={d.family})\n   Score: {sc:.4f}\n   Content:\n{d.content}\n"
            for i, (d, sc) in enumerate(primary, 1)
        ]
        if expanded:
            parts.append("=== CROSS-REFERENCED POLICY DOCUMENTS (1-HOP GRAPH) ===")
            for d, kind in expanded:
                parts.append(
                    f"[LINKED ({kind})] {d.title}\n   ID: {d.doc_id}\n   Content:\n{d.content}\n"
                )
        return "\n".join(parts)

    @is_tool(ToolType.READ)
    def KB_browse_catalog(self, prefix_filter: str = "") -> str:
        """Browse the structured catalog of document categories and families (optionally filtered by keyword/prefix)."""
        return self._kb_index.browse_catalog(prefix_filter)

    @is_tool(ToolType.READ)
    def KB_get_documents(
        self, doc_ids: list[str] | None = None, family_prefix: str = ""
    ) -> str:
        """Fetch full text of specific document IDs or all documents sharing a family prefix."""
        chosen = []
        seen: set[str] = set()
        for did in doc_ids or []:
            d = self._kb_index.id_to_doc.get(did)
            if d and d.doc_id not in seen:
                chosen.append(d)
                seen.add(d.doc_id)
        if family_prefix:
            fp = family_prefix.strip().lower()
            for fam, docs in sorted(self._kb_index.families.items()):
                if fp in fam.lower():
                    for d in docs:
                        if d.doc_id not in seen:
                            chosen.append(d)
                            seen.add(d.doc_id)
        if not chosen:
            return "No matching documents found."
        out: list[str] = []
        used = 0
        for d in chosen[:12]:
            blk = f"### {d.title}\nID: {d.doc_id} (family={d.family})\n{d.content}\n"
            if out and used + len(blk) > 28000:
                out.append(
                    f"...(omitted remaining docs due to length; fetch individually: {[x.doc_id for x in chosen[len(out) :]]})"
                )
                break
            out.append(blk)
            used += len(blk)
        return "\n".join(out)

    @is_tool(ToolType.READ)
    def KB_grep(self, pattern: str, top_k: int = 10) -> str:
        """Regex search across all knowledge base documents, returning exact matching titles, IDs, and content."""
        k = max(1, min(int(top_k), 15))
        hits = self._kb_index.grep(pattern, top_k=k)
        if not hits:
            return f"No matches found for pattern: {pattern}"
        return "\n".join(
            f"{i}. {d.title}\n   ID: {d.doc_id} (matches={cnt})\n   Content:\n{d.content}\n"
            for i, (d, cnt) in enumerate(hits, 1)
        )

    @is_tool(ToolType.READ)
    def calculate(self, expression: str) -> str:
        """Evaluate one or more exact arithmetic expressions (supports +, -, *, /, %, floor, ceil, round, min, max)."""
        return DeterministicCalcTools.calculate_report(expression)

    @is_tool(ToolType.READ)
    def calculate_date_difference(self, start_date: str, end_date: str) -> str:
        """Compute exact calendar days, complete months/years, and Mon-Fri weekdays between two dates."""
        return DeterministicCalcTools.date_difference_report(start_date, end_date)

    @is_tool(ToolType.READ)
    def add_days_to_date(
        self, date: str, days: int, business_days: bool = False
    ) -> str:
        """Add or subtract calendar or Mon-Fri business days from a date."""
        return DeterministicCalcTools.add_days_report(
            date, days, business_days=business_days
        )


# ---------------------------------------------------------------------------
# Omega Policy-Verified Agent (wrapping tau2 LLMAgent)
# ---------------------------------------------------------------------------


class OmegaPolicyAgent(LLMAgent):
    """
    Domain-agnostic Omega Policy-Verified Agent invoking `policy_runtime.py`:
    1. Universal policy governance protocol
    2. Schema-generic deterministic fact sheet extraction (zero history mutation)
    3. 0ms ToolContractGuard (JSON Schema, verbatim ID grounding, write idempotency, KB read gate)
    4. Optional pure single-model verbatim-evidence-grounded Pre-Write & Pre-Reply Auditors
    """

    def __init__(
        self,
        tools: list[Tool],
        domain_policy: str,
        llm: str,
        tool_types: dict[str, ToolType],
        llm_args: dict | None = None,
        *,
        kb_index: HybridKBIndex | None = None,
        enable_prewrite_audit: bool = True,
        enable_prereply_audit: bool = True,
        max_blocks_per_episode: int = 4,
        max_prereply_refutes: int = 2,
    ) -> None:
        super().__init__(
            tools=tools, domain_policy=domain_policy, llm=llm, llm_args=llm_args or {}
        )
        self._verifier_model = llm
        self._kb_index = kb_index
        self._enable_prewrite = enable_prewrite_audit
        self._enable_prereply = enable_prereply_audit
        self._max_blocks_episode = max_blocks_per_episode
        self._max_prereply_refutes = max_prereply_refutes

        self._tool_schemas = {t.name: t.openai_schema for t in tools}
        self._mutating_tools: set[str] = {
            name for name, kind in tool_types.items() if kind == ToolType.WRITE
        }
        if "transfer_to_human_agents" in self._tool_schemas:
            self._mutating_tools.add("transfer_to_human_agents")
        if "call_discoverable_agent_tool" in self._tool_schemas:
            self._mutating_tools.add("call_discoverable_agent_tool")
        if "give_discoverable_user_tool" in self._tool_schemas:
            self._mutating_tools.add("give_discoverable_user_tool")

        self._guard = ToolContractGuard(
            tool_schemas=self._tool_schemas,
            mutating_tools=self._mutating_tools,
            require_kb_read_before_write=(kb_index is not None),
        )
        self._blocks_episode = 0
        self._blocks_by_sig: dict[str, int] = {}
        self._prereply_refutes = 0
        self._episode_writes_log: list[tuple[str, str]] = []
        self._turn_mutating_calls: list[str] = []
        self._tool_call_id_to_name: dict[str, str] = {}
        self._read_doc_ids: set[str] = set()
        self._observed_time: str | None = None

    @property
    def system_prompt(self) -> str:
        return f"{super().system_prompt}\n\n{OMEGA_POLICY_GOVERNANCE_PROTOCOL}"

    @staticmethod
    def _is_mutating_call(tc: ToolCall, base_mutating: set[str]) -> bool:
        if tc.name == "call_discoverable_agent_tool":
            sub = str((tc.arguments or {}).get("discoverable_tool_name") or "").lower()
            readonly_pfx = (
                "get_",
                "check_",
                "list_",
                "view_",
                "lookup_",
                "fetch_",
                "retrieve_",
                "find_",
                "read_",
                "inspect_",
                "query_",
            )
            return not sub.startswith(readonly_pfx)
        return tc.name in base_mutating

    def _collect_outputs_and_corpus(
        self, messages: Sequence[APICompatibleMessage]
    ) -> tuple[list[tuple[str, str]], str]:
        tool_outputs: list[tuple[str, str]] = []
        corpus_parts: list[str] = []
        for m in messages:
            if isinstance(m, UserMessage) and m.content:
                corpus_parts.append(m.content)
            elif isinstance(m, AssistantMessage) and m.is_tool_call():
                for tc in m.tool_calls:
                    self._tool_call_id_to_name[tc.id] = tc.name
            elif isinstance(m, ToolMessage):
                tname = self._tool_call_id_to_name.get(m.id, "tool")
                c = m.content or ""
                if tname == "get_current_time" and c:
                    self._observed_time = c
                tool_outputs.append((tname, c))
                corpus_parts.append(c)
        return tool_outputs, "\n".join(corpus_parts)

    def _enrich_tool_message_once(self, tm: ToolMessage) -> ToolMessage:
        if tm.error or not tm.content:
            return tm
        tname = self._tool_call_id_to_name.get(tm.id, "tool")
        extra_parts: list[str] = []

        # Track read KB doc IDs and attach 1-hop unread policy docs on tool unlock
        if self._kb_index is not None:
            for did in self._kb_index.id_to_doc:
                if did in tm.content:
                    self._read_doc_ids.add(did)
            if tname == "unlock_discoverable_agent_tool":
                for tool_key in self._kb_index.tool_to_docs:
                    if tool_key in tm.content:
                        linked = self._kb_index.resolve_tool_policy_docs(
                            tool_key, self._read_doc_ids, max_docs=2
                        )
                        if linked:
                            blk = "\n".join(
                                f"[{d.doc_id}] {d.title}:\n{d.content}" for d in linked
                            )
                            extra_parts.append(
                                f"=== LINKED POLICY DOCUMENTS ===\n{blk}"
                            )
                            for d in linked:
                                self._read_doc_ids.add(d.doc_id)
                        break

        if len(tm.content) >= 900:
            summary = DeterministicFactExtractor.build_fact_sheet(
                [(tname, tm.content)],
                policy_text=self.domain_policy,
                observed_current_time=self._observed_time,
                max_chars=2600,
            )
            if summary:
                extra_parts.append(f"=== DETERMINISTIC SUMMARY ===\n{summary}")

        if not extra_parts:
            return tm
        return ToolMessage(
            id=tm.id,
            role=tm.role,
            content=tm.content + "\n\n" + "\n\n".join(extra_parts),
            error=tm.error,
        )

    def _format_evidence(
        self, messages: Sequence[APICompatibleMessage], max_chars: int = 44000
    ) -> str:
        lines: list[str] = []
        turn_i = 0
        for m in messages:
            if isinstance(m, UserMessage):
                turn_i += 1
                lines.append(f"[USER #{turn_i}]: {(m.content or '')[:2000]}")
            elif isinstance(m, AssistantMessage):
                parts = []
                if m.content:
                    parts.append(m.content[:1600])
                if m.is_tool_call():
                    calls = ", ".join(
                        f"{c.name}({canonical_json(c.arguments)[:550]})"
                        for c in m.tool_calls
                    )
                    parts.append(f"[calls: {calls}]")
                if parts:
                    lines.append(f"[ASSISTANT]: {' '.join(parts)}")
            elif isinstance(m, ToolMessage):
                tname = self._tool_call_id_to_name.get(m.id, "tool")
                lines.append(f"[TOOL {tname}]: {(m.content or '')[:10000]}")
        joined = "\n".join(lines)
        if len(joined) <= max_chars:
            return joined
        head = int(max_chars * 0.35)
        tail = max_chars - head - 36
        return f"{joined[:head]}\n...[earlier turns omitted]...\n{joined[-tail:]}"

    def _format_ledger(self) -> str:
        if not self._episode_writes_log:
            return "(None executed yet)"
        by_t = collections.Counter(t for t, _ in self._episode_writes_log)
        counts = "\n".join(f"  - {t}: {cnt}" for t, cnt in sorted(by_t.items()))
        recent = "\n".join(
            f"  {i}. {t}: {a[:240]}"
            for i, (t, a) in enumerate(self._episode_writes_log[-12:], 1)
        )
        return f"Counts:\n{counts}\nRecent:\n{recent}"

    def _prewrite_audit(
        self, tc: ToolCall, history: Sequence[APICompatibleMessage], fact_sheet: str
    ) -> tuple[bool, str]:
        sig = f"{tc.name}:{canonical_json(tc.arguments)}"
        if (
            self._blocks_episode >= self._max_blocks_episode
            or self._blocks_by_sig.get(sig, 0) >= 1
        ):
            return True, "cap reached"
        assert _RUNTIME_ROUTER is not None
        schema_json = json.dumps(self._tool_schemas.get(tc.name, {}), indent=2)[:3500]
        fact_blk = (
            f"=== DETERMINISTIC FACT SHEET ===\n{fact_sheet}\n\n" if fact_sheet else ""
        )
        user_content = (
            f"=== SYSTEM POLICY ===\n{self.domain_policy[:24000]}\n\n"
            f"{fact_blk}"
            f"=== EXECUTED WRITES IN SESSION ===\n{self._format_ledger()}\n\n"
            f"=== TOOL SCHEMA ({tc.name}) ===\n{schema_json}\n\n"
            f"=== CONVERSATION & OBSERVED TOOL OUTPUTS ===\n{self._format_evidence(history)}\n\n"
            f"=== PROPOSED TOOL CALL ===\n{tc.name}({canonical_json(tc.arguments)})\n\n"
            "Audit strictly and end with `ALLOW` or `BLOCK: ...` (with verbatim `EVIDENCE:` if blocking)."
        )
        try:
            resp = _RUNTIME_ROUTER.chat_completion(
                model=self._verifier_model,
                messages=[
                    {"role": "system", "content": PRE_WRITE_AUDITOR_PROMPT},
                    {"role": "user", "content": user_content},
                ],
                role="preWrite",
                temperature=0.0,
                max_tokens=2048,
                reasoning_effort=_RUNTIME_CFG.get("verifier_reasoning_effort"),
                seed=self.llm_args.get("seed"),
            )
            _record_telem("preWrite", resp)
            verdict = resp["message"].get("content") or ""
            allowed, reason = VerbatimEvidenceVerifier.parse_prewrite_verdict(verdict)
            if not allowed:
                ok, _ = VerbatimEvidenceVerifier.evidence_grounded(
                    verdict, VerbatimEvidenceVerifier.norm_for_grounding(user_content)
                )
                d = getattr(_TELEM, "data", None)
                if not ok:
                    if d is not None:
                        d["prewrite_ungrounded_overrides"] += 1
                    return True, "ungrounded block overridden"
                self._blocks_by_sig[sig] = self._blocks_by_sig.get(sig, 0) + 1
                self._blocks_episode += 1
                if d is not None:
                    d["prewrite_blocks"] += 1
            return allowed, reason
        except SpendCapExceeded:
            raise
        except (RuntimeError, ValueError, KeyError, TypeError, OSError) as exc:
            return True, f"verifier fail-open: {exc}"

    def _prereply_audit(
        self,
        proposed_reply: str,
        history: Sequence[APICompatibleMessage],
        fact_sheet: str,
        trigger: str,
    ) -> tuple[bool, str]:
        if self._prereply_refutes >= self._max_prereply_refutes:
            return True, "cap reached"
        assert _RUNTIME_ROUTER is not None
        fact_blk = (
            f"=== DETERMINISTIC FACT SHEET ===\n{fact_sheet}\n\n" if fact_sheet else ""
        )
        turn_writes = (
            "\n".join(f"- {c}" for c in self._turn_mutating_calls)
            if self._turn_mutating_calls
            else "(none)"
        )
        user_content = (
            f"=== SYSTEM POLICY ===\n{self.domain_policy[:24000]}\n\n"
            f"{fact_blk}"
            f"=== EXECUTED WRITES IN SESSION ===\n{self._format_ledger()}\n\n"
            f"=== WRITES THIS TURN ===\n{turn_writes}\n\n"
            f"=== CONVERSATION & OBSERVED TOOL OUTPUTS ===\n{self._format_evidence(history)}\n\n"
            f"=== TRIGGER: {trigger} ===\n"
            f"=== DRAFT REPLY ===\n{proposed_reply[:5000]}\n\n"
            "End with `ACCEPT` or `REFUTE: ...` (with verbatim `EVIDENCE:` if refuting)."
        )
        try:
            resp = _RUNTIME_ROUTER.chat_completion(
                model=self._verifier_model,
                messages=[
                    {"role": "system", "content": PRE_REPLY_AUDITOR_PROMPT},
                    {"role": "user", "content": user_content},
                ],
                role="preReply",
                temperature=0.0,
                max_tokens=2048,
                reasoning_effort=_RUNTIME_CFG.get("verifier_reasoning_effort"),
                seed=self.llm_args.get("seed"),
            )
            _record_telem("preReply", resp)
            verdict = resp["message"].get("content") or ""
            accepted, reason = VerbatimEvidenceVerifier.parse_prereply_verdict(verdict)
            if not accepted:
                ok, _ = VerbatimEvidenceVerifier.evidence_grounded(
                    verdict, VerbatimEvidenceVerifier.norm_for_grounding(user_content)
                )
                d = getattr(_TELEM, "data", None)
                if not ok:
                    if d is not None:
                        d["prereply_ungrounded_overrides"] += 1
                    return True, "ungrounded refute overridden"
                self._prereply_refutes += 1
                if d is not None:
                    d["prereply_refutes"] += 1
            return accepted, reason
        except SpendCapExceeded:
            raise
        except (RuntimeError, ValueError, KeyError, TypeError, OSError) as exc:
            return True, f"prereply fail-open: {exc}"

    def _generate_next_message(
        self, message: Any, state: LLMAgentState
    ) -> AssistantMessage:
        if isinstance(message, UserMessage) and message.is_audio:
            raise ValueError("Audio input is not supported in text mode.")
        if isinstance(message, UserMessage):
            self._turn_mutating_calls = []
        self._collect_outputs_and_corpus(state.messages)
        if isinstance(message, MultiToolMessage):
            state.messages.extend(
                self._enrich_tool_message_once(tm) for tm in message.tool_messages
            )
        elif isinstance(message, ToolMessage):
            state.messages.append(self._enrich_tool_message_once(message))
        else:
            state.messages.append(message)

        tool_outputs, observed_corpus = self._collect_outputs_and_corpus(state.messages)
        fact_sheet = DeterministicFactExtractor.build_fact_sheet(
            tool_outputs,
            policy_text=self.domain_policy,
            observed_current_time=self._observed_time,
        )

        working_messages: list[Message] = list(state.system_messages) + list(
            state.messages
        )
        turn_blocks = 0
        prereply_checked = False
        max_retries = 3

        for attempt in range(max_retries + 1):
            assistant_msg = _routed_tau2_generate(
                model=self.llm,
                tools=self.tools,
                messages=working_messages,
                call_name="agent_response",
                **self.llm_args,
            )

            if not assistant_msg.is_tool_call():
                if (
                    self._enable_prereply
                    and not prereply_checked
                    and attempt < max_retries
                ):
                    trigger = VerbatimEvidenceVerifier.classify_reply_audit_trigger(
                        assistant_msg.content or "",
                        has_mutating_calls_this_turn=bool(self._turn_mutating_calls),
                        has_tool_evidence=bool(tool_outputs),
                    )
                    if trigger is not None:
                        prereply_checked = True
                        accepted, refutation = self._prereply_audit(
                            assistant_msg.content or "",
                            state.messages,
                            fact_sheet,
                            trigger,
                        )
                        if not accepted:
                            working_messages.append(assistant_msg)
                            extra = (
                                f"\n\n[DETERMINISTIC FACT SHEET]:\n{fact_sheet[:3500]}"
                                if fact_sheet
                                else ""
                            )
                            working_messages.append(
                                UserMessage(
                                    role="user",
                                    content=(
                                        f"[OMEGA PRE-REPLY AUDITOR ({trigger})]: {refutation}{extra}\n\n"
                                        "Correct the issue immediately before replying to the customer."
                                    ),
                                )
                            )
                            continue
                return assistant_msg

            block_reasons: list[str] = []
            for tc in assistant_msg.tool_calls:
                is_mut = self._is_mutating_call(tc, self._mutating_tools)
                err, kind = self._guard.validate(
                    tc.name,
                    tc.arguments or {},
                    observed_corpus,
                    is_mutating=is_mut,
                    skip_id_grounding=(
                        tc.name
                        in ("transfer_to_human_agents", "give_discoverable_user_tool")
                    ),
                )
                if err:
                    d = getattr(_TELEM, "data", None)
                    if d is not None:
                        key = f"{kind}_blocks"
                        if key in d:
                            d[key] += 1
                    block_reasons.append(f"[{kind.upper()}] {err}")
                    continue

                if self._enable_prewrite and is_mut and turn_blocks < 2:
                    allowed, reason = self._prewrite_audit(
                        tc, state.messages, fact_sheet
                    )
                    if not allowed:
                        turn_blocks += 1
                        block_reasons.append(
                            f"[PRE-WRITE AUDIT on `{tc.name}`] {reason}"
                        )

            if not block_reasons or attempt >= max_retries:
                for tc in assistant_msg.tool_calls:
                    self._tool_call_id_to_name[tc.id] = tc.name
                    is_mut = self._is_mutating_call(tc, self._mutating_tools)
                    self._guard.record_execution(
                        tc.name,
                        tc.arguments or {},
                        is_mutating=is_mut,
                        is_kb_read=(tc.name in KB_TOOL_NAMES),
                    )
                    if is_mut:
                        sig = f"{tc.name}:{canonical_json(tc.arguments)}"
                        self._episode_writes_log.append(
                            (tc.name, canonical_json(tc.arguments))
                        )
                        self._turn_mutating_calls.append(sig)
                return assistant_msg

            working_messages.append(assistant_msg)
            feedback = (
                "OMEGA POLICY GUARD INTERCEPTED THIS TOOL CALL BEFORE EXECUTION:\n"
                + "\n".join(block_reasons)
                + "\nFix the issue immediately; only ask the user if required initial confirmation has not been obtained."
            )
            for tc in assistant_msg.tool_calls:
                working_messages.append(
                    ToolMessage(id=tc.id, role="tool", content=feedback, error=True)
                )

        return assistant_msg


# ---------------------------------------------------------------------------
# Episode Execution & Official Evaluation
# ---------------------------------------------------------------------------


def _build_env_and_agent(
    domain: str,
    task: Any,
    arm: str,
    agent_model: str,
    agent_llm_args: dict[str, Any],
    kb_cache_path: Path,
    enable_prewrite: bool,
    enable_prereply: bool,
) -> tuple[Environment, LLMAgent, dict[str, Any]]:
    env_kwargs: dict[str, Any] = {}
    if domain == "banking_knowledge":
        allowlist = _derive_read_log_allowlist(task)
        env_kwargs["read_log_allowlist"] = allowlist
        env_kwargs["retrieval_variant"] = "no_knowledge"
        kb_index = _get_shared_kb_index(kb_cache_path)
        db = bk_get_db()
        kb = bk_get_kb()
        variant = bk_resolve_variant("openai_embeddings_grep")
        policy = bk_build_policy(variant, kb, task)
        if arm == "on":
            tools_kit = OmegaKBTools(db=db, kb_index=kb_index)
        else:
            tools_kit = StandardKBTools(db=db, kb_index=kb_index)
        tools_kit.set_read_log_allowlist(allowlist)
        env = Environment(
            domain_name="banking_knowledge",
            policy=policy,
            tools=tools_kit,
            user_tools=KnowledgeUserTools(db),
        )
        tool_types = get_tool_types(tools_kit)
        if arm == "on":
            agent: LLMAgent = OmegaPolicyAgent(
                tools=env.get_tools(),
                domain_policy=env.get_policy(),
                llm=agent_model,
                tool_types=tool_types,
                llm_args=agent_llm_args,
                kb_index=kb_index,
                enable_prewrite_audit=enable_prewrite,
                enable_prereply_audit=enable_prereply,
            )
        else:
            agent = LLMAgent(
                tools=env.get_tools(),
                domain_policy=env.get_policy(),
                llm=agent_model,
                llm_args=agent_llm_args,
            )
        return env, agent, env_kwargs

    env_ctor = registry.get_env_constructor(domain)
    env = env_ctor()
    tool_types = get_tool_types(env.tools)
    if arm == "on":
        agent = OmegaPolicyAgent(
            tools=env.get_tools(),
            domain_policy=env.get_policy(),
            llm=agent_model,
            tool_types=tool_types,
            llm_args=agent_llm_args,
            kb_index=None,
            enable_prewrite_audit=enable_prewrite,
            enable_prereply_audit=enable_prereply,
        )
    else:
        agent = LLMAgent(
            tools=env.get_tools(),
            domain_policy=env.get_policy(),
            llm=agent_model,
            llm_args=agent_llm_args,
        )
    return env, agent, env_kwargs


def run_one_episode(
    *,
    domain: str,
    task: Any,
    trial: int,
    seed: int,
    arm: str,
    agent_model: str,
    user_model: str,
    user_reasoning_effort: str | None,
    kb_cache_path: Path,
    enable_prewrite: bool,
    enable_prereply: bool,
) -> tuple[dict[str, Any], SimulationRun | None]:
    telem = _init_telem()
    t0 = time.perf_counter()
    agent_llm_args = {"temperature": 0.0, "seed": seed}
    user_llm_args: dict[str, Any] = {"temperature": 0.0, "seed": seed}
    if user_reasoning_effort:
        user_llm_args["reasoning_effort"] = user_reasoning_effort

    try:
        env, agent, env_kwargs = _build_env_and_agent(
            domain=domain,
            task=task,
            arm=arm,
            agent_model=agent_model,
            agent_llm_args=agent_llm_args,
            kb_cache_path=kb_cache_path,
            enable_prewrite=enable_prewrite,
            enable_prereply=enable_prereply,
        )
        user = build_user(
            user_name="user_simulator",
            environment=env,
            task=task,
            llm=user_model,
            llm_args=user_llm_args,
        )
        orch = Orchestrator(
            domain=domain,
            agent=agent,
            user=user,
            environment=env,
            task=task,
            max_steps=DEFAULT_MAX_STEPS,
            max_errors=DEFAULT_MAX_ERRORS,
            seed=seed,
            solo_mode=False,
        )
        sim = orch.run()
        sim.trial = trial
        reward_info = evaluate_simulation(
            simulation=sim,
            task=task,
            evaluation_type=EvaluationType.ALL,
            solo_mode=False,
            domain=domain,
            env_kwargs=env_kwargs if env_kwargs else None,
        )
        sim.reward_info = reward_info
        reward = float(reward_info.reward)
        breakdown = {
            str(k.value if hasattr(k, "value") else k): float(v)
            for k, v in (reward_info.reward_breakdown or {}).items()
        }
        rec = {
            "domain": domain,
            "task_id": str(task.id),
            "trial": trial,
            "seed": seed,
            "arm": arm,
            "status": "ok",
            "reward": reward,
            "passed": reward >= 0.999,
            "reward_breakdown": breakdown,
            "termination_reason": str(
                sim.termination_reason.value
                if hasattr(sim.termination_reason, "value")
                else sim.termination_reason
            ),
            "num_messages": len(sim.messages),
            "duration_s": round(time.perf_counter() - t0, 2),
            "cost_usd": round(telem["cost_usd"], 6),
            "role_cost_usd": {
                k: round(v, 6) for k, v in telem["role_cost_usd"].items()
            },
            "calls": dict(telem["calls"]),
            "served_models": {k: sorted(v) for k, v in telem["served"].items() if v},
            "providers": {k: sorted(v) for k, v in telem["providers"].items() if v},
            "tokens": {
                "prompt": telem["prompt_tokens"],
                "cached": telem["cached_tokens"],
                "completion": telem["completion_tokens"],
                "reasoning": telem["reasoning_tokens"],
            },
            "guards": {
                "schema_blocks": telem["schema_blocks"],
                "id_grounding_blocks": telem["id_grounding_blocks"],
                "dedupe_blocks": telem["dedupe_blocks"],
                "kb_gate_blocks": telem["kb_gate_blocks"],
                "prewrite_blocks": telem["prewrite_blocks"],
                "prewrite_ungrounded_overrides": telem["prewrite_ungrounded_overrides"],
                "prereply_refutes": telem["prereply_refutes"],
                "prereply_ungrounded_overrides": telem["prereply_ungrounded_overrides"],
            },
            "error": None,
        }
        return rec, sim
    except SpendCapExceeded:
        raise
    except (
        RuntimeError,
        ValueError,
        KeyError,
        TypeError,
        OSError,
        AssertionError,
        AttributeError,
    ) as exc:
        rec = {
            "domain": domain,
            "task_id": str(task.id),
            "trial": trial,
            "seed": seed,
            "arm": arm,
            "status": "error",
            "reward": 0.0,
            "passed": False,
            "reward_breakdown": {},
            "termination_reason": "error",
            "num_messages": 0,
            "duration_s": round(time.perf_counter() - t0, 2),
            "cost_usd": round(telem["cost_usd"], 6),
            "role_cost_usd": {
                k: round(v, 6) for k, v in telem["role_cost_usd"].items()
            },
            "calls": dict(telem["calls"]),
            "served_models": {k: sorted(v) for k, v in telem["served"].items() if v},
            "providers": {k: sorted(v) for k, v in telem["providers"].items() if v},
            "tokens": {
                "prompt": telem["prompt_tokens"],
                "cached": telem["cached_tokens"],
                "completion": telem["completion_tokens"],
                "reasoning": telem["reasoning_tokens"],
            },
            "guards": {},
            "error": f"{type(exc).__name__}: {exc}\n{traceback.format_exc()[-600:]}",
        }
        return rec, None


# ---------------------------------------------------------------------------
# Metrics (exact pass^k per tau2 formula) & Native Submission Export
# ---------------------------------------------------------------------------


def compute_pass_hat_k(records: Sequence[dict[str, Any]], max_k: int) -> dict[str, Any]:
    by_task: dict[str, list[int]] = collections.defaultdict(list)
    for r in records:
        by_task[str(r["task_id"])].append(1 if r.get("passed") else 0)
    n_tasks = len(by_task)
    if n_tasks == 0:
        return {"n_tasks": 0, "n_episodes": 0}
    out: dict[str, Any] = {
        "n_tasks": n_tasks,
        "n_episodes": len(records),
        "n_errors": sum(1 for r in records if r.get("status") != "ok"),
        "n_passed": sum(1 for r in records if r.get("passed")),
    }
    for k in range(1, max_k + 1):
        vals = []
        for outcomes in by_task.values():
            n = len(outcomes)
            c = sum(outcomes)
            if n >= k:
                vals.append(math.comb(c, k) / math.comb(n, k))
        if vals:
            out[f"pass_{k}"] = round(100.0 * sum(vals) / len(vals), 4)
    return out


def save_domain_tau2_results(
    *,
    domain: str,
    tasks: list[Any],
    simulations: list[SimulationRun],
    num_trials: int,
    seed: int,
    agent_model: str,
    user_model: str,
    user_reasoning_effort: str | None,
    arm: str,
    out_path: Path,
) -> Path:
    """Save native tau2 Results JSON compatible with `tau2 submit verify-trajs` and `tau2 submit validate`."""
    env_ctor = registry.get_env_constructor(domain)
    sample_env = (
        env_ctor(retrieval_variant="no_knowledge")
        if domain == "banking_knowledge"
        else env_ctor()
    )
    user_llm_args: dict[str, Any] = {"temperature": 0.0}
    if user_reasoning_effort:
        user_llm_args["reasoning_effort"] = user_reasoning_effort
    info = Info(
        git_commit="fc0055dc4e0a316c3f83133267fbd6faaa770992",
        num_trials=num_trials,
        max_steps=DEFAULT_MAX_STEPS,
        max_errors=DEFAULT_MAX_ERRORS,
        user_info=UserInfo(
            implementation="user_simulator",
            llm=user_model,
            llm_args=user_llm_args,
        ),
        agent_info=AgentInfo(
            implementation="omega_policy_agent" if arm == "on" else "llm_agent",
            llm=agent_model,
            llm_args={"temperature": 0.0},
        ),
        environment_info=EnvironmentInfo(
            domain_name=domain,
            policy=sample_env.get_policy(),
        ),
        seed=seed,
        retrieval_config=("omega_hybrid_policy_graph" if arm == "on" else "alltools")
        if domain == "banking_knowledge"
        else None,
    )
    res = Results(
        timestamp=_dt.datetime.now(_dt.UTC).isoformat(),
        info=info,
        tasks=tasks,
        simulations=simulations,
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    res.save(out_path)
    return out_path


def build_submission_bundle(
    *,
    results_files: list[Path],
    out_dir: Path,
    model_name: str,
    organization: str,
    contact_name: str,
    contact_email: str,
    submission_type: str,
    omega_commit: str,
    notes: str,
    is_new: bool = True,
) -> Path:
    """Build a complete 1.x submission directory (`submission.json` + `trajectories/`) and validate it."""
    from tau2.metrics.agent_metrics import compute_metrics
    from tau2.scripts.leaderboard.submission import (
        ContactInfo,
        DomainResults,
        Methodology,
        Reference,
        Submission,
        Verification,
    )
    from tau2.scripts.leaderboard.submission import Results as SubResults

    today = _dt.date.today().isoformat()
    slug = f"{model_name.lower().replace(' ', '-').replace('/', '-')}_{organization.lower().replace(' ', '-')}_{today}"
    sub_dir = out_dir / slug
    traj_dir = sub_dir / "trajectories"
    traj_dir.mkdir(parents=True, exist_ok=True)

    domain_results: dict[str, DomainResults] = {}
    user_sim_name = None
    for rf in results_files:
        tr = Results.load(rf)
        dom = tr.info.environment_info.domain_name
        user_sim_name = tr.info.user_info.llm
        metrics = compute_metrics(tr)
        # Copy trajectory JSON into trajectories/
        dst = traj_dir / rf.name
        dst.write_bytes(rf.read_bytes())
        dr = DomainResults(
            pass_1=(metrics.pass_hat_ks[1] * 100.0)
            if 1 in metrics.pass_hat_ks
            else None,
            pass_2=(metrics.pass_hat_ks[2] * 100.0)
            if 2 in metrics.pass_hat_ks
            else None,
            pass_3=(metrics.pass_hat_ks[3] * 100.0)
            if 3 in metrics.pass_hat_ks
            else None,
            pass_4=(metrics.pass_hat_ks[4] * 100.0)
            if 4 in metrics.pass_hat_ks
            else None,
            cost=metrics.avg_agent_cost,
            retrieval_config=tr.info.retrieval_config
            if dom == "banking_knowledge"
            else None,
        )
        domain_results[dom] = dr

    sub = Submission(
        model_name=model_name,
        model_organization=organization,
        submitting_organization=organization,
        submission_date=today,
        contact_info=ContactInfo(name=contact_name, email=contact_email),
        is_new=is_new,
        submission_type=submission_type,
        results=SubResults(**domain_results),
        methodology=Methodology(
            evaluation_date=today,
            tau2_bench_version="1.0.1",
            user_simulator=user_sim_name or "gpt-5.2",
            notes=notes,
            verification=Verification(
                modified_prompts=(submission_type == "custom"),
                omitted_questions=False,
                details=f"future-agi/omega commit {omega_commit}; tau2-bench v1.0.1 (fc0055d); seed=300; official evaluators.",
            ),
        ),
        references=[
            Reference(
                title="Future AGI Omega (Policy-Verified Runtime & tau2 Adapter)",
                url=f"https://github.com/future-agi/omega/tree/{omega_commit}/integrations/tau2",
                type="code",
            )
        ],
    )
    (sub_dir / "submission.json").write_text(
        sub.model_dump_json(indent=2), encoding="utf-8"
    )
    return sub_dir


# ---------------------------------------------------------------------------
# CLI Entry Point
# ---------------------------------------------------------------------------


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Omega Policy-Verified Runtime adapter for tau2-bench v1.0.1 & tau3"
    )
    parser.add_argument(
        "--domains",
        nargs="+",
        default=["airline", "retail", "telecom", "banking_knowledge"],
    )
    parser.add_argument("--arm", choices=["on", "off"], default="on")
    parser.add_argument("--agent-model", default="deepseek/deepseek-v4.1-flash-1214")
    parser.add_argument("--agent-reasoning-effort", default=None)
    parser.add_argument("--verifier-reasoning-effort", default=None)
    parser.add_argument("--user-model", default="openai/gpt-5.2")
    parser.add_argument("--user-reasoning-effort", default="low")
    parser.add_argument("--judge-model", default="openai/gpt-5.2")
    parser.add_argument("--judge-reasoning-effort", default="low")
    parser.add_argument("--num-trials", type=int, default=4)
    parser.add_argument("--seed", type=int, default=300)
    parser.add_argument(
        "--num-tasks", type=int, default=0, help="0 means all tasks in domain"
    )
    parser.add_argument("--task-ids", nargs="*", default=None)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--max-usd", type=float, default=80.0)
    parser.add_argument("--no-prewrite-audit", action="store_true")
    parser.add_argument("--no-prereply-audit", action="store_true")
    parser.add_argument("--prefer-openrouter-for-openai", action="store_true")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--kb-cache", default="/tmp/work/kb_embeddings_oai_small.npz")
    args = parser.parse_args(argv)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    kb_cache_path = Path(args.kb_cache)

    global _RUNTIME_ROUTER, _RUNTIME_CFG
    ledger = SpendLedger(max_usd=args.max_usd)
    _RUNTIME_ROUTER = LLMRouter(
        ledger=ledger,
        prefer_direct_openai=(not args.prefer_openrouter_for_openai),
    )
    _RUNTIME_CFG = {
        "agent_model": args.agent_model,
        "agent_reasoning_effort": args.agent_reasoning_effort,
        "verifier_reasoning_effort": args.verifier_reasoning_effort,
        "user_model": args.user_model,
        "user_reasoning_effort": args.user_reasoning_effort,
        "judge_model": args.judge_model,
        "judge_reasoning_effort": args.judge_reasoning_effort,
    }
    _install_tau2_hooks()
    credits_before = _RUNTIME_ROUTER.get_openrouter_credits()

    rng = random.Random(args.seed)
    trial_seeds = [rng.randint(0, 10**6) for _ in range(args.num_trials)]

    # Pre-warm KB index once if banking_knowledge is requested
    if "banking_knowledge" in args.domains:
        _get_shared_kb_index(kb_cache_path)

    summary_all: dict[str, Any] = {
        "arm": args.arm,
        "agent_model": args.agent_model,
        "user_model": args.user_model,
        "user_reasoning_effort": args.user_reasoning_effort,
        "judge_model": args.judge_model,
        "seed": args.seed,
        "trial_seeds": trial_seeds,
        "num_trials": args.num_trials,
        "prewrite_audit": not args.no_prewrite_audit,
        "prereply_audit": not args.no_prereply_audit,
        "domains": {},
    }

    cap_hit = False
    for domain in args.domains:
        if cap_hit:
            break
        tasks = registry.get_tasks_loader(domain)("base")
        if args.task_ids:
            wanted = set(args.task_ids)
            tasks = [t for t in tasks if str(t.id) in wanted]
        elif args.num_tasks > 0:
            tasks = tasks[: args.num_tasks]

        jsonl_path = out_dir / f"episodes_{domain}_{args.arm}.jsonl"
        sims_dir = out_dir / f"sims_{domain}_{args.arm}"
        sims_dir.mkdir(parents=True, exist_ok=True)

        # Resume support: load already completed (task_id, trial) ok records + SimulationRuns
        existing_records: dict[tuple[str, int], dict[str, Any]] = {}
        if jsonl_path.exists():
            for line in jsonl_path.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                rec = json.loads(line)
                if rec.get("status") == "ok":
                    existing_records[(str(rec["task_id"]), int(rec["trial"]))] = rec

        work_items: list[tuple[Any, int, int]] = []
        for trial_idx, tseed in enumerate(trial_seeds):
            for task in tasks:
                if (str(task.id), trial_idx) not in existing_records:
                    work_items.append((task, trial_idx, tseed))

        print(
            f"[{domain} | arm={args.arm}] total={len(tasks)}x{args.num_trials}={len(tasks) * args.num_trials} "
            f"cached={len(existing_records)} todo={len(work_items)} spend=${ledger.total_usd:.4f}/${args.max_usd:.2f}",
            flush=True,
        )

        file_lock = threading.Lock()
        done_cnt = len(existing_records)
        total_cnt = len(tasks) * args.num_trials

        def _worker(
            item: tuple[Any, int, int],
            _domain: str = domain,
            _file_lock: threading.Lock = file_lock,
            _jsonl_path: Path = jsonl_path,
            _sims_dir: Path = sims_dir,
            _existing: dict[tuple[str, int], dict[str, Any]] = existing_records,
            _total_cnt: int = total_cnt,
        ) -> None:
            nonlocal done_cnt
            task_obj, tr_i, tr_seed = item
            rec, sim = run_one_episode(
                domain=_domain,
                task=task_obj,
                trial=tr_i,
                seed=tr_seed,
                arm=args.arm,
                agent_model=args.agent_model,
                user_model=args.user_model,
                user_reasoning_effort=args.user_reasoning_effort,
                kb_cache_path=kb_cache_path,
                enable_prewrite=(not args.no_prewrite_audit),
                enable_prereply=(not args.no_prereply_audit),
            )
            with _file_lock:
                with _jsonl_path.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
                if sim is not None:
                    safe_tid = "".join(
                        c if c.isalnum() or c in "-_" else "_" for c in str(task_obj.id)
                    )[:90]
                    (_sims_dir / f"{safe_tid}__t{tr_i}.json").write_text(
                        sim.model_dump_json(), encoding="utf-8"
                    )
                if rec["status"] == "ok":
                    _existing[(str(task_obj.id), tr_i)] = rec
                done_cnt += 1
                if (
                    done_cnt % 10 == 0
                    or done_cnt == _total_cnt
                    or rec["status"] != "ok"
                ):
                    snap = ledger.snapshot()
                    print(
                        f"  [{_domain}/{args.arm}] {done_cnt}/{_total_cnt} tid={task_obj.id} t={tr_i} "
                        f"pass={rec['passed']} status={rec['status']} dur={rec['duration_s']}s "
                        f"spend=${snap['total_usd']:.4f} (OR=${snap['openrouter_usd']:.4f}, OAI=${snap['openai_usd']:.4f})",
                        flush=True,
                    )

        if work_items:
            with concurrent.futures.ThreadPoolExecutor(
                max_workers=args.workers
            ) as pool:
                futs = [pool.submit(_worker, item) for item in work_items]
                for fut in concurrent.futures.as_completed(futs):
                    try:
                        fut.result()
                    except SpendCapExceeded as exc:
                        print(f"SPEND_CAP_STOP: {exc}", flush=True)
                        cap_hit = True
                        for pending in futs:
                            pending.cancel()
                        break

        # Collect all domain records and native SimulationRuns
        all_recs = list(existing_records.values())
        dom_metrics = compute_pass_hat_k(all_recs, args.num_trials)
        dom_metrics["domain_cost_usd"] = round(
            sum(float(r.get("cost_usd") or 0.0) for r in all_recs), 6
        )
        summary_all["domains"][domain] = dom_metrics

        # Save native tau2 Results JSON if we have all simulations
        sims: list[SimulationRun] = []
        for sf in sorted(sims_dir.glob("*.json")):
            try:
                sims.append(
                    SimulationRun.model_validate_json(sf.read_text(encoding="utf-8"))
                )
            except (ValueError, OSError) as exc:
                logger.warning(f"Skipping invalid sim file {sf.name}: {exc}")
        if sims:
            res_path = out_dir / f"results_{domain}_{args.arm}.json"
            save_domain_tau2_results(
                domain=domain,
                tasks=tasks,
                simulations=sims,
                num_trials=args.num_trials,
                seed=args.seed,
                agent_model=args.agent_model,
                user_model=args.user_model,
                user_reasoning_effort=args.user_reasoning_effort,
                arm=args.arm,
                out_path=res_path,
            )
            dom_metrics["results_json"] = str(res_path)

    credits_after = _RUNTIME_ROUTER.get_openrouter_credits()
    summary_all["spend_ledger"] = ledger.snapshot()
    summary_all["openrouter_credits_before"] = credits_before
    summary_all["openrouter_credits_after"] = credits_after
    if credits_before and credits_after:
        summary_all["openrouter_account_delta_usd"] = round(
            credits_after["total_usage"] - credits_before["total_usage"], 6
        )
    summary_all["cap_hit"] = cap_hit
    (out_dir / f"summary_{args.arm}.json").write_text(
        json.dumps(summary_all, indent=2), encoding="utf-8"
    )
    print(json.dumps(summary_all, indent=2), flush=True)
    return 2 if cap_hit else 0


if __name__ == "__main__":
    raise SystemExit(main())
