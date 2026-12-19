"""
Omega Policy-Verified Agent Runtime — 100% domain-agnostic policy grounding,
deterministic fact extraction, safe calculation tools, tool-contract guards,
and verbatim-evidence-grounded pre-write / selective pre-reply verification.

Design invariants:
- ZERO benchmark task IDs, ZERO gold labels, ZERO hardcoded document IDs,
  ZERO hardcoded domain-specific tool names, enums, or statutory constants.
- Pure standard-library + optional `jsonschema` core; zero tau2 imports so it
  can be embedded in any tool-calling agent runtime.
"""

from __future__ import annotations

import ast
import calendar
import datetime as _dt
import json
import math
import operator
import re
from collections.abc import Sequence
from typing import Any

try:
    import jsonschema
except ImportError:  # pragma: no cover - optional dependency
    jsonschema = None  # type: ignore[assignment]


# ---------------------------------------------------------------------------
# 1. Universal Domain-Agnostic Policy Governance Protocol
# ---------------------------------------------------------------------------

OMEGA_POLICY_GOVERNANCE_PROTOCOL = """
<omega_policy_runtime>
Follow these general policy-grounded execution principles alongside the system policy:

1. READ-BEFORE-ACT & COMPLETE VERIFICATION:
   - Before answering a policy question, proposing any change, refusing a request, or invoking any state-changing tool, read ALL relevant governing policy/knowledge documents (including cross-referenced rules, active notices/exceptions, and escalation criteria when a knowledge base is available) AND all relevant live records (user profile, active records, balances, current system time).
   - Never rely on estimates or assumptions for IDs, dates, amounts, statuses, availability, or eligibility cutoffs — verify against live tool outputs and copy every ID, date, amount, and enum string verbatim.
   - Follow written identity-verification rules strictly as documented: accept any policy-valid identifier provided by the user without demanding redundant fields, and do not over-gate purely general policy questions or documented self-service tools unless the governing SOP explicitly requires verification first.
   - Before refusing a request or escalating due to a failure or restriction, check the policy/knowledge base for any documented fallback, exception, or recovery procedure.

2. EXHAUSTIVE OPTION SCANNING & DETERMINISTIC ARITHMETIC:
   - Whenever a tool returns a structured catalog or list of options/records, scan EVERY available entry before selecting an option, quoting a minimum/maximum, auditing records, or concluding that no qualifying option exists.
   - When auditing records against policy rules, rates, or formulas, evaluate every entry deterministically using the exact rounding rule stated in policy and transparently report all genuine discrepancies in either direction.
   - Use calculation and date tools (when available) to verify every sum, difference, fee, refund, balance, percentage, rounding step, rolling cap (counting both prior records and actions executed in the current session), and calendar or business-day window before proposing or executing actions.
   - Include exact verified figures (prices, differences, refunds, fees, balances, IDs) verbatim whenever the user asks for them or policy requires communicating them.

3. PRE-COMMIT CONFIRMATION, BLOCKER-FIRST SEQUENCING & EXACT SCHEMA GROUNDING:
   - Complete all read lookups, eligibility checks, blocker checks, and calculations BEFORE proposing or executing any preparatory or mutating write. If a blocker prevents the primary requested action, do not proactively execute an unnecessary preparatory write.
   - When policy requires explicit user confirmation before a database mutation: present all exact proposed changes together in one clear, consolidated confirmation message (exact IDs, options, payment/refund method, fees/totals). Once the user explicitly confirms a policy-permitted action, execute all confirmed writes immediately in one pass without redundant re-confirmation.
   - For one-time-action tools (records that can only be modified once), ensure all confirmed changes for that record are bundled into a single call.
   - When a user has multiple independent eligible requests and ordering matters because one action would create a state restriction blocking the other, check policy for any prohibition and execute in the non-blocking order.
   - Inspect every tool schema and governing SOP carefully: required vs optional parameters, total vs incremental count semantics, exact enum strings, discrete policy bracket values vs raw amounts, and typed JSON values. Omit unnecessary optional fields.
   - Never treat a `PENDING`, `SUBMITTED`, or queued review response as system-verified approval, never execute unsolicited or policy-prohibited writes, and never manually issue credits/actions that policy states are applied automatically.

4. MULTI-TURN COMPLETENESS & ESCALATION FIDELITY:
   - Track every user sub-request across turns and resolve all eligible self-servable requests before concluding or escalating.
   - Follow written escalation and transfer rules strictly as documented: execute a human transfer whenever written policy mandates escalation (including documented specialist/tier triggers, unverified exceptions, or policy-valid user transfer requests), selecting the exact highest-priority documented reason code.
   - When policy explicitly provides a self-service user tool or documented self-service workflow with no escalation requirement, provide the exact verified rules and typed arguments rather than transferring unnecessarily.
</omega_policy_runtime>
""".strip()


# ---------------------------------------------------------------------------
# 2. Pure Read-Only Deterministic Calculation & Date Helpers
# ---------------------------------------------------------------------------

_DATE_PARSE_PATTERNS = (
    (re.compile(r"^\s*(\d{4})-(\d{1,2})-(\d{1,2})"), "ymd"),
    (re.compile(r"^\s*(\d{1,2})/(\d{1,2})/(\d{4})\s*$"), "mdy"),
    (re.compile(r"^\s*(\d{1,2})/(\d{1,2})/(\d{2})\s*$"), "mdy2"),
    (re.compile(r"^\s*(\d{1,2})/(\d{2})\s*$"), "my2"),
    (re.compile(r"^\s*(\d{1,2})/(\d{4})\s*$"), "my4"),
)

_BIN_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
}
_UN_OPS = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_SAFE_FUNCS = {
    "min": min,
    "max": max,
    "round": round,
    "abs": abs,
    "floor": math.floor,
    "ceil": math.ceil,
    "int": int,
    "sum": lambda *args: sum(args),
}


class DeterministicCalcTools:
    """Pure, deterministic, AST-safe arithmetic and calendar/weekday calculators."""

    @staticmethod
    def parse_date(text: str) -> tuple[_dt.date | None, str]:
        """Parse ISO YYYY-MM-DD, MM/DD/YYYY, MM/DD/YY, MM/YY, MM/YYYY, or Month D, YYYY."""
        s = (text or "").strip()
        if not s:
            return None, "empty date"
        for rx, kind in _DATE_PARSE_PATTERNS:
            m = rx.match(s)
            if not m:
                continue
            try:
                if kind == "ymd":
                    return _dt.date(
                        int(m.group(1)), int(m.group(2)), int(m.group(3))
                    ), ""
                if kind == "mdy":
                    return _dt.date(
                        int(m.group(3)), int(m.group(1)), int(m.group(2))
                    ), ""
                if kind == "mdy2":
                    return _dt.date(
                        2000 + int(m.group(3)), int(m.group(1)), int(m.group(2))
                    ), ""
                if kind in ("my2", "my4"):
                    yr = int(m.group(2)) + (2000 if kind == "my2" else 0)
                    mo = int(m.group(1))
                    return _dt.date(
                        yr, mo, calendar.monthrange(yr, mo)[1]
                    ), "interpreted as last day of month"
            except ValueError as exc:
                return None, f"invalid date '{s}': {exc}"
        for fmt in (
            "%B %d, %Y",
            "%b %d, %Y",
            "%B %d %Y",
            "%b %d %Y",
            "%d %B %Y",
            "%Y/%m/%d",
        ):
            try:
                return _dt.datetime.strptime(s, fmt).date(), ""
            except ValueError:
                continue
        return None, f"unrecognized date format '{s}' (use YYYY-MM-DD or MM/DD/YYYY)"

    @staticmethod
    def weekdays_between(a: _dt.date, b: _dt.date) -> int:
        """Count Mon-Fri weekdays in the half-open interval (a, b] (signed if b < a)."""
        if b == a:
            return 0
        sign = 1 if b > a else -1
        lo, hi = (a, b) if b > a else (b, a)
        days = (hi - lo).days
        full_weeks, rem = divmod(days, 7)
        count = full_weeks * 5
        start_wd = (lo.weekday() + 1) % 7
        for i in range(rem):
            if (start_wd + i) % 7 < 5:
                count += 1
        return sign * count

    @staticmethod
    def _full_months_between(a: _dt.date, b: _dt.date) -> int:
        months = (b.year - a.year) * 12 + (b.month - a.month)
        if b.day < a.day:
            months -= 1
        return months

    @classmethod
    def date_difference_report(cls, start_date: str, end_date: str) -> str:
        a, na = cls.parse_date(start_date)
        b, nb = cls.parse_date(end_date)
        if a is None or b is None:
            return f"Error: {na or nb}"
        sign = 1 if b >= a else -1
        lo, hi = (a, b) if b >= a else (b, a)
        days = (hi - lo).days
        months = cls._full_months_between(lo, hi)
        years = months // 12
        wk = abs(cls.weekdays_between(lo, hi))
        notes = [n for n in (na, nb) if n]
        lines = [
            f"start_date = {a.isoformat()} ({a.strftime('%A')})",
            f"end_date   = {b.isoformat()} ({b.strftime('%A')})",
            f"calendar_days (end - start) = {sign * days}",
            f"complete_months_elapsed = {sign * months}",
            f"complete_years_elapsed = {sign * years}",
            f"weekdays_Mon_to_Fri_after_start_through_end = {sign * wk} (holidays not excluded)",
        ]
        for threshold in (7, 14, 30, 60, 90, 180, 365):
            rel = (
                "MORE than"
                if days > threshold
                else ("EXACTLY" if days == threshold else "LESS than")
            )
            lines.append(
                f"  vs {threshold}-day window: {days} days is {rel} {threshold} days"
            )
        if notes:
            lines.append("notes: " + "; ".join(notes))
        return "\n".join(lines)

    @classmethod
    def add_days_report(cls, date: str, days: int, business_days: bool = False) -> str:
        a, na = cls.parse_date(date)
        if a is None:
            return f"Error: {na}"
        try:
            n = int(days)
        except (TypeError, ValueError):
            return f"Error: days must be an integer, got {days!r}"
        if not business_days:
            result = a + _dt.timedelta(days=n)
        else:
            step = 1 if n >= 0 else -1
            result = a
            left = abs(n)
            while left > 0:
                result = result + _dt.timedelta(days=step)
                if result.weekday() < 5:
                    left -= 1
        kind = (
            "business days (Mon-Fri; holidays not excluded)"
            if business_days
            else "calendar days"
        )
        return (
            f"{a.isoformat()} ({a.strftime('%A')}) {'+' if n >= 0 else '-'} {abs(n)} {kind} = "
            f"{result.isoformat()} ({result.strftime('%A')}) | MM/DD/YYYY: {result.strftime('%m/%d/%Y')}"
            + (f" | note: {na}" if na else "")
        )

    @classmethod
    def _eval_node(cls, node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return cls._eval_node(node.body)
        if (
            isinstance(node, ast.Constant)
            and isinstance(node.value, (int, float))
            and not isinstance(node.value, bool)
        ):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _BIN_OPS:
            left, right = cls._eval_node(node.left), cls._eval_node(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 64:
                raise ValueError("exponent too large")
            return _BIN_OPS[type(node.op)](left, right)
        if isinstance(node, ast.UnaryOp) and type(node.op) in _UN_OPS:
            return _UN_OPS[type(node.op)](cls._eval_node(node.operand))
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in _SAFE_FUNCS
            and not node.keywords
        ):
            return _SAFE_FUNCS[node.func.id](
                *[cls._eval_node(arg) for arg in node.args]
            )
        raise ValueError(f"unsupported expression element: {type(node).__name__}")

    @classmethod
    def _eval_single(cls, raw_expr: str) -> str:
        label = ""
        expr_src = (raw_expr or "").strip()
        if ":" in expr_src:
            head, tail = expr_src.split(":", 1)
            if head.strip() and not re.search(r"[+\-*/()]", head):
                label = head.strip() + ": "
                expr_src = tail.strip()
        expr = expr_src.replace("$", "")
        expr = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", expr)
        expr = re.sub(r"(\d+(?:\.\d+)?)\s*%", r"(\1/100)", expr)
        if not expr or len(expr) > 400:
            return f"{label}Error: empty or too-long expression"
        try:
            tree = ast.parse(expr, mode="eval")
            val = cls._eval_node(tree)
        except ZeroDivisionError:
            return f"{label}Error: division by zero"
        except (SyntaxError, ValueError, TypeError, OverflowError) as exc:
            return f"{label}Error: {exc}"
        if isinstance(val, float):
            fl = math.floor(val + 1e-9)
            return f"{label}{expr_src} = {val:.6f} (cents: {round(val + 1e-12, 2):.2f}, floor: {fl})"
        return f"{label}{expr_src} = {val}"

    @classmethod
    def calculate_report(cls, expression: str) -> str:
        raw = (expression or "").strip()
        if not raw:
            return "Error: empty expression"
        parts = [p.strip() for p in re.split(r"[\n;]+", raw) if p.strip()]
        if len(parts) == 1:
            return cls._eval_single(parts[0])
        if len(parts) > 60:
            return "Error: at most 60 batch expressions per call"
        return "\n".join(cls._eval_single(p) for p in parts)


# ---------------------------------------------------------------------------
# 3. Schema-Generic Deterministic Fact Sheet Extractor
# ---------------------------------------------------------------------------

_ISO_OR_US_DATE_PATTERNS = (
    ("%Y-%m-%d", re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")),
    ("%m/%d/%Y", re.compile(r"\b(\d{2}/\d{2}/\d{4})\b")),
)
_NUMERIC_METRIC_KEYS = (
    "price",
    "amount",
    "total",
    "balance",
    "cost",
    "fee",
    "amount_due",
    "rate",
)
_RATIO_NUMERATOR_KEYS = (
    "rewards_earned",
    "points_earned",
    "cashback",
    "cash_back",
    "points",
    "discount",
    "fee",
)
_AVAIL_KEYS = ("available", "in_stock", "is_available")


class DeterministicFactExtractor:
    """
    Schema-generic structured tool-output summarizer.
    Parses JSON objects/arrays and numbered key-value record lists without hardcoding
    benchmark-specific schemas or field names.
    """

    @staticmethod
    def _parse_date_inline(text: str) -> _dt.date | None:
        if not text:
            return None
        s = str(text).strip()
        for fmt, rx in _ISO_OR_US_DATE_PATTERNS:
            m = rx.search(s)
            if m:
                try:
                    return _dt.datetime.strptime(m.group(1), fmt).date()
                except ValueError:
                    continue
        return None

    @classmethod
    def extract_current_date(
        cls, policy_text: str, observed_time_str: str | None = None
    ) -> _dt.date | None:
        if observed_time_str:
            dt = cls._parse_date_inline(observed_time_str)
            if dt is not None:
                return dt
        m = re.search(
            r"current\s+(?:time|date)\s+is\s+([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}/[0-9]{2}/[0-9]{4})",
            policy_text or "",
            re.IGNORECASE,
        )
        return cls._parse_date_inline(m.group(1)) if m else None

    @staticmethod
    def try_parse_structured(text: str) -> Any | None:
        if not text:
            return None
        s = text.strip()
        if s.startswith(("{", "[")):
            try:
                return json.loads(s)
            except json.JSONDecodeError:
                pass
        if "Record ID:" in s or re.search(r"(?m)^\s*1\.\s+\S", s):
            blocks = re.split(r"(?m)^\s*\d+\.\s+", s)
            records: list[dict[str, Any]] = []
            for blk in blocks[1:]:
                rec: dict[str, Any] = {}
                for raw_ln in blk.splitlines():
                    ln = raw_ln.strip()
                    if ":" not in ln:
                        continue
                    k, v = ln.split(":", 1)
                    k = k.strip().lower().replace(" ", "_")
                    v = v.strip()
                    if not k or not v:
                        continue
                    m_money = re.match(r"^\$?(-?\d+(?:,\d{3})*(?:\.\d+)?)$", v)
                    if m_money:
                        try:
                            rec[k] = float(m_money.group(1).replace(",", ""))
                            continue
                        except ValueError:
                            pass
                    rec[k] = v
                if len(rec) >= 2:
                    records.append(rec)
            if len(records) >= 2:
                return records
        return None

    @staticmethod
    def _compact_attrs(obj: Any) -> str:
        if isinstance(obj, dict):
            parts = []
            for k, v in sorted(obj.items()):
                if isinstance(v, (str, int, float, bool)):
                    parts.append(f"{k}={v}")
            return ", ".join(parts[:8])
        return str(obj)[:120]

    @classmethod
    def _summarize_option_mapping(
        cls, name: str, mapping: dict[str, Any], out: list[str]
    ) -> bool:
        """Summarize any dict mapping option_id -> dict containing a numeric price/cost/balance."""
        if len(mapping) < 2:
            return False
        avail: list[tuple[float, str, str]] = []
        unavail_cnt = 0
        metric_name = "price"
        for opt_id, entry in mapping.items():
            if not isinstance(entry, dict):
                continue
            price_key = next(
                (
                    k
                    for k in _NUMERIC_METRIC_KEYS
                    if isinstance(entry.get(k), (int, float))
                    and not isinstance(entry.get(k), bool)
                ),
                None,
            )
            if price_key is None:
                continue
            metric_name = price_key
            price_val = float(entry[price_key])
            avail_key = next(
                (k for k in _AVAIL_KEYS if isinstance(entry.get(k), bool)), None
            )
            is_avail = entry[avail_key] if avail_key is not None else True
            attrs = (
                entry.get("options")
                if isinstance(entry.get("options"), dict)
                else {
                    k: v
                    for k, v in entry.items()
                    if k not in (price_key, avail_key)
                    and isinstance(v, (str, int, float, bool))
                }
            )
            desc = cls._compact_attrs(attrs)
            item_label = str(entry.get("item_id") or entry.get("id") or opt_id)
            if is_avail:
                avail.append((price_val, item_label, desc))
            else:
                unavail_cnt += 1
        if not avail and unavail_cnt == 0:
            return False
        avail.sort(key=lambda x: (x[0], x[1]))
        header = f"[OPTION CATALOG: {name}] total={len(avail) + unavail_cnt}, available={len(avail)}, unavailable={unavail_cnt}"
        if not avail:
            out.append(header + " | NONE AVAILABLE")
            return True
        lo_val = avail[0][0]
        lo_items = [x for x in avail if abs(x[0] - lo_val) < 1e-6][:5]
        lo_str = "; ".join(f"{iid} @ {v:.2f} ({d})" for v, iid, d in lo_items)
        lines = [f"{header}", f"  Min {metric_name} available ({lo_val:.2f}): {lo_str}"]
        if len(avail) > len(lo_items):
            next_items = [x for x in avail if x[0] > lo_val + 1e-6][:4]
            if next_items:
                lines.append(
                    "  Next lowest available: "
                    + "; ".join(f"{iid} @ {v:.2f} ({d})" for v, iid, d in next_items)
                )
            hi_val, hi_id, hi_desc = avail[-1]
            lines.append(
                f"  Max {metric_name} available ({hi_val:.2f}): {hi_id} ({hi_desc})"
            )
        out.append("\n".join(lines))
        return True

    @classmethod
    def _summarize_priced_tiers_list(
        cls, items: list[Any], label: str, out: list[str]
    ) -> bool:
        """Summarize any list of records (or 2-element itinerary pairs) containing a nested `prices` tier dict."""
        if not items:
            return False
        # Direct list of records with a `prices` dict (e.g. tiers/cabins/plans)
        if isinstance(items[0], dict) and isinstance(items[0].get("prices"), dict):
            by_tier: dict[str, list[tuple[float, str]]] = {}
            avail_cnt = 0
            for rec in items:
                if not isinstance(rec, dict):
                    continue
                status = str(rec.get("status") or "available").lower()
                if status not in ("available", "active", "open"):
                    continue
                avail_cnt += 1
                prices = rec.get("prices") or {}
                caps = rec.get("available_seats") or rec.get("capacity") or {}
                id_val = next(
                    (
                        str(rec[k])
                        for k in rec
                        if k.endswith(("_id", "_number", "code"))
                        and isinstance(rec[k], (str, int))
                    ),
                    f"row_{avail_cnt}",
                )
                meta = ", ".join(
                    f"{k}={v}"
                    for k, v in rec.items()
                    if isinstance(v, (str, int)) and k not in ("status",)
                )[:120]
                for tier, pr in prices.items():
                    if isinstance(pr, (int, float)) and not isinstance(pr, bool):
                        cap = caps.get(tier) if isinstance(caps, dict) else None
                        if isinstance(cap, int) and cap <= 0:
                            continue
                        cap_s = f", cap={cap}" if cap is not None else ""
                        by_tier.setdefault(str(tier), []).append(
                            (float(pr), f"{id_val} ({pr:.2f}{cap_s}; {meta})")
                        )
            if by_tier:
                lines = [f"[TIERED LIST ({label})]: {avail_cnt}/{len(items)} available"]
                for tier in sorted(by_tier.keys()):
                    ranked = sorted(by_tier[tier], key=lambda x: x[0])[:4]
                    lines.append(
                        f"  {tier} cheapest: " + "; ".join(desc for _, desc in ranked)
                    )
                out.append("\n".join(lines))
                return True

        # List of 2-leg pairs [rec1, rec2] where each leg has a `prices` dict
        if (
            isinstance(items[0], list)
            and len(items[0]) == 2
            and all(
                isinstance(x, dict) and isinstance(x.get("prices"), dict)
                for x in items[0]
            )
        ):
            by_tier = {}
            for pair in items:
                if not (
                    isinstance(pair, list)
                    and len(pair) == 2
                    and all(isinstance(x, dict) for x in pair)
                ):
                    continue
                r1, r2 = pair
                if (
                    str(r1.get("status", "available")).lower() != "available"
                    or str(r2.get("status", "available")).lower() != "available"
                ):
                    continue
                p1, p2 = r1.get("prices") or {}, r2.get("prices") or {}
                c1 = r1.get("available_seats") or r1.get("capacity") or {}
                c2 = r2.get("available_seats") or r2.get("capacity") or {}
                id1 = next(
                    (
                        str(r1[k])
                        for k in r1
                        if k.endswith(("_id", "_number"))
                        and isinstance(r1[k], (str, int))
                    ),
                    "leg1",
                )
                id2 = next(
                    (
                        str(r2[k])
                        for k in r2
                        if k.endswith(("_id", "_number"))
                        and isinstance(r2[k], (str, int))
                    ),
                    "leg2",
                )
                for tier in set(p1.keys()) & set(p2.keys()):
                    if isinstance(p1[tier], (int, float)) and isinstance(
                        p2[tier], (int, float)
                    ):
                        mcap = (
                            min(int(c1.get(tier, 99)), int(c2.get(tier, 99)))
                            if isinstance(c1, dict) and isinstance(c2, dict)
                            else 99
                        )
                        if mcap <= 0:
                            continue
                        tot = float(p1[tier]) + float(p2[tier])
                        by_tier.setdefault(str(tier), []).append(
                            (
                                tot,
                                f"{id1}+{id2} (total={tot:.2f} = {p1[tier]}+{p2[tier]}, min_cap={mcap})",
                            )
                        )
            if by_tier:
                lines = [f"[PAIRED TIERED LIST ({label})]: {len(items)} options"]
                for tier in sorted(by_tier.keys()):
                    ranked = sorted(by_tier[tier], key=lambda x: x[0])[:4]
                    lines.append(
                        f"  {tier} cheapest: " + "; ".join(desc for _, desc in ranked)
                    )
                out.append("\n".join(lines))
                return True
        return False

    @classmethod
    def _summarize_record_list(
        cls, items: list[Any], label: str, out: list[str]
    ) -> bool:
        """Generic summary for any list of dicts: exact count, numeric sum/min/max, and compact per-row audit."""
        if not items or not isinstance(items[0], dict):
            return False
        keys = set(items[0].keys())
        amt_key = next((k for k in _NUMERIC_METRIC_KEYS if k in keys), None)
        if amt_key is None and len(items) < 2:
            return False
        lines: list[str] = []
        if amt_key is not None:
            vals = [
                float(x[amt_key])
                for x in items
                if isinstance(x, dict)
                and isinstance(x.get(amt_key), (int, float))
                and not isinstance(x.get(amt_key), bool)
            ]
            if vals:
                lines.append(
                    f"[RECORD LIST ({label})]: count={len(items)} | exact_sum({amt_key})={sum(vals):.2f} | "
                    f"min={min(vals):.2f} | max={max(vals):.2f}"
                )
        else:
            lines.append(f"[RECORD LIST ({label})]: count={len(items)}")

        if len(items) <= 40:
            ratio_key = next((k for k in _RATIO_NUMERATOR_KEYS if k in keys), None)
            id_key = next(
                (
                    k
                    for k in sorted(keys)
                    if k == "id" or k.endswith(("_id", "_number"))
                ),
                None,
            )
            date_key = next(
                (k for k in sorted(keys) if "date" in k or k == "created_at"), None
            )
            for idx_i, row in enumerate(items, 1):
                if not isinstance(row, dict):
                    continue
                parts: list[str] = []
                if id_key and row.get(id_key) is not None:
                    parts.append(str(row[id_key]))
                if date_key and row.get(date_key) is not None:
                    parts.append(f"{date_key}={row[date_key]}")
                for extra_k in (
                    "status",
                    "category",
                    "type",
                    "name",
                    "merchant",
                    "merchant_name",
                ):
                    if (
                        extra_k in row
                        and extra_k not in (id_key, date_key)
                        and row[extra_k] is not None
                    ):
                        parts.append(f"{extra_k}={row[extra_k]}")
                amt_v = row.get(amt_key) if amt_key else None
                if isinstance(amt_v, (int, float)) and not isinstance(amt_v, bool):
                    parts.append(f"{amt_key}={amt_v:.2f}")
                if ratio_key and row.get(ratio_key) is not None:
                    rv = row[ratio_key]
                    parts.append(f"{ratio_key}={rv}")
                    m_num = re.search(r"([0-9]+(?:\.[0-9]+)?)", str(rv))
                    if m_num and isinstance(amt_v, (int, float)) and amt_v > 0:
                        parts.append(
                            f"ratio={float(m_num.group(1)) / float(amt_v):.4f}"
                        )
                if parts:
                    lines.append(f"  {idx_i}. " + " | ".join(parts))
        if lines:
            out.append("\n".join(lines))
            return True
        return False

    @classmethod
    def build_fact_sheet(
        cls,
        tool_outputs: Sequence[tuple[str, str]],
        policy_text: str = "",
        observed_current_time: str | None = None,
        max_chars: int = 12000,
    ) -> str:
        sections: list[str] = []
        seen: set[str] = set()

        for tname, raw in tool_outputs:
            parsed = cls.try_parse_structured(raw)
            if parsed is None:
                continue
            local_out: list[str] = []
            if isinstance(parsed, dict):
                # Inspect nested mappings (e.g. catalog of variants or balances) and nested lists
                for k, v in parsed.items():
                    if (
                        isinstance(v, dict)
                        and v
                        and all(isinstance(val, dict) for val in list(v.values())[:4])
                    ):
                        cls._summarize_option_mapping(f"{tname}.{k}", v, local_out)
                    elif (
                        isinstance(v, list)
                        and v
                        and isinstance(v[0], dict)
                        and not cls._summarize_priced_tiers_list(
                            v, f"{tname}.{k}", local_out
                        )
                    ):
                        cls._summarize_record_list(v, f"{tname}.{k}", local_out)
            elif isinstance(parsed, list) and not cls._summarize_priced_tiers_list(
                parsed, tname, local_out
            ):
                cls._summarize_record_list(parsed, tname, local_out)

            for blk in local_out:
                if blk not in seen:
                    seen.add(blk)
                    sections.append(blk)

        # Deterministic calendar & weekday deltas for observed dates
        cur_date = cls.extract_current_date(policy_text, observed_current_time)
        if cur_date is not None:
            all_text = "\n".join(raw[-3000:] for _, raw in tool_outputs[-12:])
            raw_dates: list[str] = []
            for _, rx in _ISO_OR_US_DATE_PATTERNS:
                raw_dates.extend(rx.findall(all_text))
            seen_d: set[str] = set()
            d_lines: list[str] = []
            for rd in raw_dates:
                if rd in seen_d:
                    continue
                seen_d.add(rd)
                dt_obj = cls._parse_date_inline(rd)
                if dt_obj is not None and dt_obj != cur_date:
                    cal = (cur_date - dt_obj).days
                    biz = DeterministicCalcTools.weekdays_between(dt_obj, cur_date)
                    d_lines.append(
                        f"  - {rd} ({dt_obj.isoformat()}, {dt_obj.strftime('%a')}): "
                        f"(today - date) = {cal} calendar days, {biz} Mon-Fri weekdays"
                    )
                if len(d_lines) >= 18:
                    break
            if d_lines:
                sections.append(
                    f"[DETERMINISTIC DATE DELTAS (today={cur_date.isoformat()} {cur_date.strftime('%a')})]\n"
                    + "\n".join(d_lines)
                )

        if not sections:
            return ""
        joined = "\n\n".join(sections)
        if len(joined) > max_chars:
            joined = joined[:max_chars] + "\n...[fact sheet truncated]..."
        return joined


# ---------------------------------------------------------------------------
# 4. Zero-Latency Deterministic Tool-Contract, ID-Grounding & Idempotency Guard
# ---------------------------------------------------------------------------

_ID_KEY_RE = re.compile(r"(?:^|_)(?:id|ids|number|code)$", re.IGNORECASE)
_NON_GROUNDED_ID_KEYS = {
    "zip",
    "zip_code",
    "postal_code",
    "phone_number",
    "country_code",
    "promo_code",
    "reason_code",
    "bypass_code",
    "recovery_code",
    "verification_code",
    "card_number",
    "routing_number",
    "account_number",
    "cvv",
    "pin",
    "confirmation_code",
}
_READ_PREFIXES = (
    "get_",
    "find_",
    "search_",
    "list_",
    "check_",
    "lookup_",
    "fetch_",
    "retrieve_",
    "read_",
    "inspect_",
    "query_",
    "kb_",
)


def canonical_json(obj: Any) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


class ToolContractGuard:
    """
    0ms deterministic contract validation for tool calls:
    1. Tool existence & JSON Schema validation (unknown keys, required fields, types, enums)
    2. Verbatim ID grounding for mutating tool arguments against observed outputs
    3. Exact write-idempotency guard against duplicate mutating invocations
    4. Optional read-before-act KB retrieval gate
    """

    def __init__(
        self,
        tool_schemas: dict[str, dict[str, Any]],
        mutating_tools: set[str],
        require_kb_read_before_write: bool = False,
    ) -> None:
        self.tool_schemas = tool_schemas
        self.mutating_tools = set(mutating_tools)
        self.require_kb_read_before_write = require_kb_read_before_write
        self.executed_writes: set[str] = set()
        self.kb_reads_count: int = 0

    @staticmethod
    def check_id_grounding(
        tool_name: str, arguments: dict[str, Any], observed_corpus: str
    ) -> str | None:
        if not arguments or not observed_corpus:
            return None
        tl = (tool_name or "").lower()
        if any(tl.startswith(p) for p in _READ_PREFIXES):
            return None

        def _walk(obj: Any, key_hint: str = "") -> str | None:
            if isinstance(obj, dict):
                for k, v in obj.items():
                    err = _walk(v, str(k))
                    if err:
                        return err
            elif isinstance(obj, list):
                for el in obj:
                    err = _walk(el, key_hint)
                    if err:
                        return err
            elif isinstance(obj, str):
                val = obj.strip()
                kl = key_hint.lower()
                if (
                    val
                    and len(val) >= 4
                    and kl not in _NON_GROUNDED_ID_KEYS
                    and _ID_KEY_RE.search(kl)
                    and not val.startswith("http")
                    and val not in observed_corpus
                    and val.lstrip("#") not in observed_corpus
                ):
                    return (
                        f"ID-grounding violation in `{tool_name}`: `{key_hint}={val!r}` has NOT appeared "
                        f"verbatim in observed tool outputs or user messages. Verify the exact ID first."
                    )
            return None

        return _walk(arguments)

    def validate(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        observed_corpus: str,
        *,
        is_mutating: bool | None = None,
        skip_id_grounding: bool = False,
    ) -> tuple[str | None, str]:
        if tool_name not in self.tool_schemas:
            valid = ", ".join(sorted(self.tool_schemas.keys()))
            return f"Unknown tool `{tool_name}`. Valid tools: {valid}", "schema"

        schema = (self.tool_schemas[tool_name].get("function") or {}).get(
            "parameters"
        ) or {}
        if schema:
            props = schema.get("properties")
            if isinstance(props, dict) and isinstance(arguments, dict):
                unknown = [k for k in arguments if k not in props]
                if unknown:
                    return (
                        f"Unknown argument(s) for `{tool_name}`: {unknown}. Allowed: {sorted(props.keys())}",
                        "schema",
                    )
            if jsonschema is not None:
                validator = jsonschema.Draft7Validator(schema)
                errs = list(validator.iter_errors(arguments))
                if errs:
                    msgs = "; ".join(
                        f"{'.'.join(str(p) for p in e.path) or 'input'}: {e.message}"
                        for e in errs[:4]
                    )
                    return (
                        f"Schema validation failed for `{tool_name}`: {msgs}",
                        "schema",
                    )

        mut = (
            self.mutating_tools.__contains__(tool_name)
            if is_mutating is None
            else is_mutating
        )
        if mut:
            if self.require_kb_read_before_write and self.kb_reads_count == 0:
                return (
                    (
                        f"Read-before-act KB gate: retrieve the governing policy/SOP document from the "
                        f"knowledge base before executing `{tool_name}`."
                    ),
                    "kb_gate",
                )
            if not skip_id_grounding:
                id_err = self.check_id_grounding(tool_name, arguments, observed_corpus)
                if id_err:
                    return id_err, "id_grounding"
            sig = f"{tool_name}:{canonical_json(arguments)}"
            if sig in self.executed_writes:
                return (
                    (
                        f"Write-idempotency guard: `{tool_name}` with identical arguments was already executed. "
                        f"Do not duplicate the mutation."
                    ),
                    "dedupe",
                )

        return None, ""

    def record_execution(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        is_mutating: bool,
        is_kb_read: bool = False,
    ) -> None:
        if is_kb_read:
            self.kb_reads_count += 1
        if is_mutating:
            self.executed_writes.add(f"{tool_name}:{canonical_json(arguments)}")


# ---------------------------------------------------------------------------
# 5. Verbatim-Evidence-Grounded Pre-Write & Selective Pre-Reply Verifier
# ---------------------------------------------------------------------------

PRE_WRITE_AUDITOR_PROMPT = """
You are an independent, high-precision POLICY & PARAMETER AUDITOR reviewing a proposed state-changing or escalation tool call BEFORE execution.

ANTI-OVERBLOCKING RULES:
1. NEVER block a valid tool call over style or redundant confirmation. If the policy does NOT require pre-action confirmation for this tool, OR the agent already stated concrete action details and the user gave an affirmative reply, confirmation passes.
2. Treat the provided tool schema / unlocked tool specification as authoritative. Never demand undocumented enum changes or parenthetical suffixes.
3. Never override an explicitly enumerated eligible/required rule in written policy using outside assumptions.
4. Never block a reversible precautionary step required by an SOP, nor block a post-user-tool backend update when the user already executed the documented tool with a confirmed success output (only block when the prior response explicitly returned `PENDING`/`SUBMITTED`/`queued`).
5. Never block a write solely to add conversational phrasing that belongs in the post-write reply.

AUDIT CRITERIA (against Policy, Deterministic Fact Sheet, Session Ledger, Tool Schema, and Observed Outputs):
1. POLICY ELIGIBILITY & PREREQUISITES: Does the call violate an explicit policy prohibition, cutoff, status precondition, rolling cap, or mandatory prerequisite step?
2. INITIAL CONFIRMATION (only when explicitly mandated by policy): Block only if policy requires listing details and obtaining explicit user confirmation first AND the user has not yet confirmed.
3. EXACT PARAMETER, ID, ENUM & ARITHMETIC GROUNDING: Verify verbatim IDs, exact count semantics (total vs incremental), valid/optimal option selection against the Fact Sheet, exact policy bracket/enum values, and exact arithmetic/date windows.
4. ONE-TIME COMPLETENESS: If a tool can only be called once per record, verify all confirmed items for that record are included.
5. NECESSITY & ESCALATION GOVERNANCE: Block unrequested mutations, unnecessary preparatory writes when another blocker prevents the primary goal, duplicate writes, or premature transfers when self-servable requests remain.

MANDATORY VERBATIM EVIDENCE RULE:
To output `BLOCK`, include at least one `EVIDENCE: "<verbatim quote >= 18 chars>"` line copied verbatim from the provided policy, tool spec, Fact Sheet, observed outputs, or conversation proving the indisputable violation.

Output format (plain text, no markdown bolding on final line):
Audit: <2-4 concise lines>
EVIDENCE: "<verbatim quote >= 18 chars>"   (ONLY when blocking)
Final line, exactly one of:
ALLOW
BLOCK: <single concrete indisputable violation and exact fix>
""".strip()

PRE_REPLY_AUDITOR_PROMPT = """
You are an independent, high-precision POLICY & FACTUAL-GROUNDING AUDITOR reviewing a draft assistant reply BEFORE delivery.

DEFAULT TO `ACCEPT`. Never refute a valid policy refusal after all relevant policy docs and live records were checked, a normal clarifying or verification question, or an accurate confirmation proposal.

Output `REFUTE: <concrete defect>` ONLY for an INDISPUTABLE defect in one of these categories:
1. FALSE IMPOSSIBILITY / MISSED OPTION / UNCHECKED FALLBACK: The draft claims a request is impossible, ineligible, or exceeds budget while the Deterministic Fact Sheet or observed outputs show a qualifying option exists, OR an obviously necessary read/search/KB lookup was skipped, OR written policy provides a documented exception/fallback path.
2. WRONG PROPOSAL / ARITHMETIC / ELIGIBILITY: Concrete proposed IDs, options, fees, refunds, totals, or eligibility directly contradict the Fact Sheet, observed tool outputs, or written policy.
3. BROKEN SELF-SERVICE TOOL INSTRUCTION: The draft instructs the user to invoke a self-service tool without granting it or with arguments contradicting the documented signature.
4. PARTIAL EXECUTION, PHANTOM CLAIM, OR OMITTED REQUIRED FIGURE: The draft claims completion while omitting a confirmed sub-request, claims a state change that was never executed, or omits an exact verified figure requested by the user or required by policy.
5. UNVERIFIED TROUBLESHOOTING CONCLUSION: In a troubleshooting flow, the draft declares resolution without verifying end-to-end success with the user.

MANDATORY VERBATIM EVIDENCE RULE:
To output `REFUTE`, include at least one `EVIDENCE: "<verbatim quote >= 18 chars>"` line copied verbatim from the provided policy, Fact Sheet, observed outputs, or conversation proving the defect.

Output format (plain text, no markdown bolding on final line):
Check: <2-3 concise lines>
EVIDENCE: "<verbatim quote >= 18 chars>"   (ONLY when refuting)
Final line, exactly one of:
ACCEPT
REFUTE: <single concrete indisputable defect and exact fix>
""".strip()

_REFUSAL_RE = re.compile(
    r"\b(?:I\s+(?:can(?:no|')?t|cannot|won'?t|will\s+not|am\s+unable\s+to|am\s+not\s+able\s+to|"
    r"'m\s+unable\s+to|'m\s+not\s+able\s+to|must\s+decline|refuse|decline)|I'?m\s+sorry,?\s+but|"
    r"unfortunately|not\s+eligible|ineligible|cannot\s+be\s+(?:modified|cancell?ed|exchanged|returned|refunded|changed|processed)|"
    r"exceeds?\s+(?:your\s+)?budget|no\s+(?:available|qualifying|eligible|matching)\s+options?|"
    r"out\s+of\s+stock|not\s+available|insufficient\s+balance)\b",
    re.IGNORECASE,
)
_CONFIRMATION_ASK_RE = re.compile(
    r"\b(?:please\s+confirm|would\s+you\s+like\s+me\s+to\s+(?:proceed|go\s+ahead|book|modify|update|cancel|exchange|return|process|submit)|"
    r"shall\s+I\s+(?:proceed|go\s+ahead|modify|update|cancel|exchange|return|submit)|"
    r"before\s+I\s+(?:proceed|make\s+this|cancel|modify|exchange|return|update|submit))\b",
    re.IGNORECASE,
)
_CONCRETE_PROPOSAL_RE = re.compile(
    r"(?:\$\s*\d+(?:,\d{3})*(?:\.\d{1,2})?|\b(?:item|order|reservation|account|record|transaction)\s*(?:id|#|:)?\s*[#A-Za-z0-9_\-]{4,})\b",
    re.IGNORECASE,
)
_CLOSING_OFFER_RE = re.compile(
    r"(?:^|[.!\n]\s*)(?:(?:is\s+there|do\s+you\s+(?:have|need)|can\s+I\s+help(?:\s+you)?\s+with)\s+anything\s+else|"
    r"anything\s+else\s+I\s+can\s+(?:help|assist|do)|you'?re\s+all\s+set|all\s+set\b)[^.!?\n]*[?!.]?\s*$",
    re.IGNORECASE,
)
_STATE_VERB = (
    r"(?:updated|changed|modified|cancell?ed|booked|rebooked|exchanged|refunded|processed|issued|"
    r"applied|added|removed|deleted|created|submitted|transferred|returned|swapped|rescheduled|"
    r"finali[sz]ed|reset|activated|deactivated|credited|charged|paid|waived|closed|opened|frozen|unfrozen|disputed)"
)
_STATE_CLAIM_RE = re.compile(
    rf"\bI(?:\s+have|'ve)?\s+(?:just\s+|now\s+|successfully\s+|already\s+)*{_STATE_VERB}\b|"
    rf"\b(?:has|have|had)\s+(?:just\s+|now\s+|successfully\s+)*been\s+{_STATE_VERB}\b",
    re.IGNORECASE,
)
_NEGATED_STATE_RE = re.compile(
    rf"\bI\s+(?:have\s+not|haven't|did\s+not|didn't)\s+(?:yet\s+)?{_STATE_VERB}\b|"
    rf"\b(?:has|have|had)(?:\s+not|n't)\s+(?:yet\s+)?been\s+{_STATE_VERB}\b",
    re.IGNORECASE,
)
_EVIDENCE_RE = re.compile(
    r"EVIDENCE\s*:\s*[\"\u201c']?(.+?)[\"\u201d']?\s*$", re.IGNORECASE | re.MULTILINE
)


class VerbatimEvidenceVerifier:
    """Deterministic verdict parser, selective reply-audit router, and verbatim EVIDENCE grounding checker."""

    @staticmethod
    def safe_parse_args(raw_args: Any) -> dict[str, Any]:
        if isinstance(raw_args, dict):
            return raw_args
        if not isinstance(raw_args, str):
            return {}
        s = raw_args.strip()
        if not s:
            return {}
        try:
            parsed = json.loads(s)
            return parsed if isinstance(parsed, dict) else {"value": parsed}
        except json.JSONDecodeError:
            start, end = s.find("{"), s.rfind("}")
            if start != -1 and end > start:
                try:
                    parsed = json.loads(s[start : end + 1])
                    return parsed if isinstance(parsed, dict) else {}
                except json.JSONDecodeError:
                    return {}
            return {}

    @staticmethod
    def extract_json_str(text: str) -> str:
        if not text:
            return "{}"
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text)
        if m:
            return m.group(1).strip()
        start, end = text.find("{"), text.rfind("}")
        if start != -1 and end > start:
            return text[start : end + 1]
        return text.strip()

    @staticmethod
    def unwrap_json_reply(text: str | None) -> str | None:
        if not text:
            return text
        st = text.strip()
        if not (st.startswith("{") and st.endswith("}")):
            return text
        try:
            obj = json.loads(st)
        except json.JSONDecodeError:
            return text
        if not isinstance(obj, dict) or not obj:
            return text
        conv_keys = {
            "message",
            "summary",
            "reply",
            "response",
            "next_step",
            "status",
            "answer",
        }
        if not (set(obj.keys()) & conv_keys):
            return text
        parts: list[str] = []
        for k, v in obj.items():
            if v is None or v == "":
                continue
            if isinstance(v, str):
                parts.append(v.strip() if k in conv_keys else f"{k}: {v.strip()}")
            elif isinstance(v, list):
                if k not in ("message", "summary"):
                    parts.append(f"{k}:")
                for item in v:
                    parts.append(
                        f"- {item}"
                        if isinstance(item, str)
                        else f"- {json.dumps(item, ensure_ascii=False)}"
                    )
            elif isinstance(v, dict):
                parts.append(f"{k}: {json.dumps(v, ensure_ascii=False)}")
            else:
                parts.append(f"{k}: {v}")
        return "\n\n".join(parts) if parts else text

    @staticmethod
    def norm_for_grounding(text: str) -> str:
        t = (
            (text or "")
            .replace("\u2019", "'")
            .replace("\u2018", "'")
            .replace("\u201c", '"')
            .replace("\u201d", '"')
        )
        t = t.replace("\\n", " ").replace('\\"', '"')
        t = re.sub(r"[*`_#>|]", " ", t)
        t = re.sub(r"\s+", " ", t)
        return t.strip().lower()

    @classmethod
    def evidence_grounded(
        cls, verdict_text: str, corpus_norm: str, min_len: int = 18
    ) -> tuple[bool, list[str]]:
        quotes = [
            q.strip().strip('"').strip("'").strip()
            for q in _EVIDENCE_RE.findall(verdict_text or "")
        ]
        found: list[str] = []
        for q in quotes:
            nq = cls.norm_for_grounding(q).strip(" .\"'")
            if len(nq) < min_len:
                continue
            if nq in corpus_norm:
                found.append(q)
                continue
            frags = [
                f.strip(" .\"'") for f in re.split(r"\.\.\.|\u2026", nq) if f.strip()
            ]
            if len(frags) > 1 and all(len(f) >= 12 and f in corpus_norm for f in frags):
                found.append(q)
        return bool(found), found

    @staticmethod
    def parse_prewrite_verdict(text: str) -> tuple[bool, str]:
        trimmed = (text or "").strip()
        if not trimmed:
            return True, "empty (fail-open)"
        lines = [
            re.sub(
                r"^(?:[-*•`#\s]+|(?:final\s+)?verdict\s*:\s*)+",
                "",
                ln,
                flags=re.IGNORECASE,
            )
            .rstrip("`* ")
            .strip()
            for ln in trimmed.splitlines()
        ]
        for ln in reversed([x for x in lines if x]):
            m = re.match(r"^BLOCK\s*:\s*(.+)$", ln, flags=re.IGNORECASE)
            if m and m.group(1).strip():
                return False, m.group(1).strip()[:700]
            if re.match(r"^BLOCK\b", ln, flags=re.IGNORECASE):
                rest = re.sub(r"^BLOCK\s*:?\s*", "", ln, flags=re.IGNORECASE).strip()
                return False, (
                    rest or "proposed action violates policy or parameter grounding"
                )[:700]
            if re.match(r"^ALLOW\b", ln, flags=re.IGNORECASE):
                return True, "allowed"
        return True, "allowed (default)"

    @staticmethod
    def parse_prereply_verdict(text: str) -> tuple[bool, str]:
        trimmed = (text or "").strip()
        if not trimmed:
            return True, "empty (fail-open)"
        lines = [
            re.sub(
                r"^(?:[-*•`#\s]+|(?:final\s+)?verdict\s*:\s*)+",
                "",
                ln,
                flags=re.IGNORECASE,
            )
            .rstrip("`* ")
            .strip()
            for ln in trimmed.splitlines()
        ]
        for ln in reversed([x for x in lines if x]):
            m = re.match(r"^REFUTE\s*:\s*(.+)$", ln, flags=re.IGNORECASE)
            if m and m.group(1).strip():
                return False, m.group(1).strip()[:700]
            if re.match(r"^REFUTE\b", ln, flags=re.IGNORECASE):
                rest = re.sub(r"^REFUTE\s*:?\s*", "", ln, flags=re.IGNORECASE).strip()
                return False, (
                    rest or "draft reply has a policy, factual, or completeness defect"
                )[:700]
            if re.match(r"^ACCEPT\b", ln, flags=re.IGNORECASE):
                return True, "accepted"
        return True, "accepted (default)"

    @staticmethod
    def classify_reply_audit_trigger(
        proposed_reply: str,
        *,
        has_mutating_calls_this_turn: bool,
        has_tool_evidence: bool,
        known_user_tools: set[str] | None = None,
    ) -> str | None:
        txt = (proposed_reply or "").strip()
        if not txt:
            return None
        if known_user_tools:
            for ut in known_user_tools:
                if re.search(rf"\b{re.escape(ut)}\b", txt):
                    return "user_tool_instruction"
        if re.search(r"`[a-z][a-z0-9_]+\([^)]*\)`", txt):
            return "user_tool_instruction"
        if has_tool_evidence and _REFUSAL_RE.search(txt[:1500]):
            return "refusal_or_impossibility"
        if (
            has_tool_evidence
            and _CONFIRMATION_ASK_RE.search(txt)
            and _CONCRETE_PROPOSAL_RE.search(txt)
        ):
            return "concrete_confirmation_proposal"
        stripped = _NEGATED_STATE_RE.sub(
            " ", re.sub(r"```[\s\S]*?```", "", txt).replace("\u2019", "'")
        )
        if has_mutating_calls_this_turn or bool(_STATE_CLAIM_RE.search(stripped)):
            return "post_action_or_state_claim"
        if has_tool_evidence and _CLOSING_OFFER_RE.search(txt):
            return "closing_claim"
        return None
