"""Unit tests & static anti-hardcoding / zero-secret audit for Omega Policy-Verified Agent Runtime."""

from __future__ import annotations

import pathlib
import re
import unittest

from integrations.tau2.kb_retrieval import HybridKBIndex
from integrations.tau2.llm_router import (
    SpendCapExceeded,
    SpendLedger,
    estimate_cost_usd,
)
from integrations.tau2.policy_runtime import (
    OMEGA_POLICY_GOVERNANCE_PROTOCOL,
    PRE_REPLY_AUDITOR_PROMPT,
    PRE_WRITE_AUDITOR_PROMPT,
    DeterministicCalcTools,
    DeterministicFactExtractor,
    ToolContractGuard,
    VerbatimEvidenceVerifier,
)


class TestDeterministicCalcTools(unittest.TestCase):
    def test_arithmetic_and_percent(self) -> None:
        out = DeterministicCalcTools.calculate_report("subtotal: $1,200 * 5%")
        self.assertIn("60.000000", out)
        self.assertIn("cents: 60.00", out)
        out2 = DeterministicCalcTools.calculate_report("floor(99.9 * 0.015)")
        self.assertIn("= 1", out2)

    def test_rejects_unsafe_code(self) -> None:
        out = DeterministicCalcTools.calculate_report(
            "__import__('os').system('echo hi')"
        )
        self.assertIn("Error:", out)

    def test_date_difference_and_business_days(self) -> None:
        rep = DeterministicCalcTools.date_difference_report("2026-01-02", "2026-01-09")
        self.assertIn("calendar_days (end - start) = 7", rep)
        self.assertIn("weekdays_Mon_to_Fri_after_start_through_end = 5", rep)

    def test_add_business_days(self) -> None:
        # 2026-01-02 is Friday; +1 business day = Monday 2026-01-05
        rep = DeterministicCalcTools.add_days_report(
            "2026-01-02", 1, business_days=True
        )
        self.assertIn("2026-01-05 (Monday)", rep)


class TestDeterministicFactExtractor(unittest.TestCase):
    def test_generic_option_catalog_and_date_deltas(self) -> None:
        catalog = (
            '{"name": "Widget", "variants": {'
            '"v1": {"price": 120, "available": true, "options": {"color": "red"}},'
            '"v2": {"price": 80, "available": false, "options": {"color": "blue"}},'
            '"v3": {"price": 95, "available": true, "options": {"color": "green"}}'
            "}}"
        )
        sheet = DeterministicFactExtractor.build_fact_sheet(
            [("get_catalog", catalog)],
            policy_text="Current date is 2026-05-10.",
        )
        self.assertIn("available=2, unavailable=1", sheet)
        self.assertIn("Min price available (95.00): v3", sheet)

    def test_generic_record_list_sums_and_ratios(self) -> None:
        txns = (
            '[{"id": "r1", "date": "2026-05-01", "amount": 200.0, "points": 400},'
            '{"id": "r2", "date": "2026-05-05", "amount": 100.0, "points": 100}]'
        )
        sheet = DeterministicFactExtractor.build_fact_sheet(
            [("list_records", txns)],
            policy_text="Current date is 2026-05-10.",
        )
        self.assertIn("exact_sum(amount)=300.00", sheet)
        self.assertIn("ratio=2.0000", sheet)
        self.assertIn("(today - date) = 9 calendar days", sheet)


class TestToolContractGuard(unittest.TestCase):
    def setUp(self) -> None:
        self.schemas = {
            "update_record": {
                "function": {
                    "name": "update_record",
                    "parameters": {
                        "type": "object",
                        "properties": {
                            "record_id": {"type": "string"},
                            "status": {"type": "string", "enum": ["open", "closed"]},
                        },
                        "required": ["record_id", "status"],
                    },
                }
            }
        }

    def test_unknown_arg_and_id_grounding_and_idempotency(self) -> None:
        guard = ToolContractGuard(
            self.schemas,
            mutating_tools={"update_record"},
            require_kb_read_before_write=True,
        )
        # Unknown argument caught
        err, kind = guard.validate(
            "update_record",
            {"record_id": "REC_123", "status": "open", "bogus": 1},
            "REC_123",
        )
        self.assertEqual(kind, "schema")
        self.assertIsNotNone(err)
        # KB gate enforced when require_kb_read_before_write=True
        err, kind = guard.validate(
            "update_record", {"record_id": "REC_123", "status": "open"}, "REC_123"
        )
        self.assertEqual(kind, "kb_gate")
        # Satisfy KB gate
        guard.record_execution(
            "KB_search_hybrid", {"query": "policy"}, is_mutating=False, is_kb_read=True
        )
        # Ungrounded ID blocked
        err, kind = guard.validate(
            "update_record", {"record_id": "REC_999", "status": "open"}, "REC_123"
        )
        self.assertEqual(kind, "id_grounding")
        # Grounded ID allowed
        err, kind = guard.validate(
            "update_record", {"record_id": "REC_123", "status": "open"}, "REC_123"
        )
        self.assertIsNone(err)
        # Duplicate write blocked
        guard.record_execution(
            "update_record",
            {"record_id": "REC_123", "status": "open"},
            is_mutating=True,
        )
        err, kind = guard.validate(
            "update_record", {"record_id": "REC_123", "status": "open"}, "REC_123"
        )
        self.assertEqual(kind, "dedupe")


class TestVerbatimEvidenceVerifier(unittest.TestCase):
    def test_evidence_grounding_and_verdicts(self) -> None:
        corpus = VerbatimEvidenceVerifier.norm_for_grounding(
            "Policy states: refunds require explicit user confirmation before processing."
        )
        verdict = 'Audit: missing confirmation.\nEVIDENCE: "refunds require explicit user confirmation"\nBLOCK: ask for confirmation first'
        allowed, reason = VerbatimEvidenceVerifier.parse_prewrite_verdict(verdict)
        self.assertFalse(allowed)
        self.assertIn("confirmation", reason)
        ok, quotes = VerbatimEvidenceVerifier.evidence_grounded(verdict, corpus)
        self.assertTrue(ok)
        self.assertEqual(len(quotes), 1)

        hallucinated = (
            'Audit: bad.\nEVIDENCE: "fabricated sentence not in corpus"\nBLOCK: nope'
        )
        ok2, _ = VerbatimEvidenceVerifier.evidence_grounded(hallucinated, corpus)
        self.assertFalse(ok2)

    def test_reply_audit_triggers(self) -> None:
        trig = VerbatimEvidenceVerifier.classify_reply_audit_trigger(
            "I'm sorry, but no available options fit your budget.",
            has_mutating_calls_this_turn=False,
            has_tool_evidence=True,
        )
        self.assertEqual(trig, "refusal_or_impossibility")
        self.assertIsNone(
            VerbatimEvidenceVerifier.classify_reply_audit_trigger(
                "Could you share your email address?",
                has_mutating_calls_this_turn=False,
                has_tool_evidence=False,
            )
        )


class TestHybridKBIndex(unittest.TestCase):
    def test_bm25_and_cross_reference_graph(self) -> None:
        docs = [
            (
                "doc_alpha_001",
                "Alpha Policy Guidelines",
                "All requests must follow 'Beta Exception Schedule' before approval.",
            ),
            (
                "doc_beta_001",
                "Beta Exception Schedule",
                "Exceptions are strictly required when amount exceeds 100 within 30 days.",
            ),
            (
                "doc_gamma_001",
                "Unrelated Guide",
                "General welcome instructions for onboarding.",
            ),
        ]
        idx = HybridKBIndex(docs, embed_fn=None)
        primary, expanded = idx.search_hybrid("Alpha Policy approval", top_k=1)
        self.assertEqual(primary[0][0].doc_id, "doc_alpha_001")
        self.assertTrue(any(d.doc_id == "doc_beta_001" for d, _ in expanded))


class TestSpendLedger(unittest.TestCase):
    def test_separate_provider_tracking_and_cap(self) -> None:
        ledger = SpendLedger(max_usd=1.0)
        ledger.record("openrouter", "agent", 0.25, 1000, 0, 100)
        ledger.record("openai", "userSim", 0.50, 1000, 500, 100)
        snap = ledger.snapshot()
        self.assertAlmostEqual(snap["openrouter_usd"], 0.25)
        self.assertAlmostEqual(snap["openai_usd"], 0.50)
        self.assertAlmostEqual(snap["total_usd"], 0.75)
        ledger.record("openai", "userSim", 0.30, 1000, 0, 100)
        with self.assertRaises(SpendCapExceeded):
            ledger.check_cap()
        self.assertGreater(
            estimate_cost_usd(
                "deepseek/deepseek-v4.1-flash-1214", 1_000_000, 0, 100_000
            ),
            0.0,
        )


class TestStaticAntiHardcodingAudit(unittest.TestCase):
    def test_zero_benchmark_hardcoding_or_secrets(self) -> None:
        pkg_dir = pathlib.Path(__file__).resolve().parent
        forbidden_patterns = [
            re.compile(r"\btask_\d{3}\b"),
            re.compile(r"\bdoc_[a-z_]+_\d{3}\b"),
            re.compile(r"cliproxyapi", re.IGNORECASE),
            re.compile(r"127\.0\.0\.1:8317"),
            re.compile(r"sk-or-v1-[A-Za-z0-9]{10,}"),
            re.compile(r"sk-proj-[A-Za-z0-9]{10,}"),
            re.compile(r"Green Account"),
            re.compile(r"provisional_credit_eligible"),
            re.compile(r"unconfirmed_external_communication"),
        ]
        for py_file in sorted(pkg_dir.glob("*.py")):
            if py_file.name == pathlib.Path(__file__).name:
                continue
            src = py_file.read_text(encoding="utf-8")
            for rx in forbidden_patterns:
                self.assertIsNone(
                    rx.search(src),
                    f"Forbidden pattern {rx.pattern!r} found in {py_file.name}",
                )
        for prompt in (
            OMEGA_POLICY_GOVERNANCE_PROTOCOL,
            PRE_WRITE_AUDITOR_PROMPT,
            PRE_REPLY_AUDITOR_PROMPT,
        ):
            self.assertNotIn("tau2", prompt.lower())
            self.assertNotIn("tau3", prompt.lower())


if __name__ == "__main__":
    unittest.main()
