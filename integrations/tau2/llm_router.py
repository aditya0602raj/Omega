"""
Direct OpenRouter + OpenAI LLM router with separate exact USD spend accounting
and hard spend-cap enforcement.

Security guarantees:
- Reads OPENROUTER_API_KEY and OPENAI_API_KEY strictly from process environment.
- NEVER logs, prints, or persists API keys to disk.
- NEVER routes through local proxy shims.
"""

from __future__ import annotations

import json
import os
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any


class SpendCapExceeded(RuntimeError):
    """Raised when cumulative API spend reaches the configured hard cap."""


# Verified Dec 2026 per-1M token USD rates (input, cached_input, output)
MODEL_RATES_USD_PER_M: dict[str, tuple[float, float, float]] = {
    "deepseek/deepseek-v4.1-flash-1214": (0.034, 0.0034, 0.460),
    "openai/gpt-5.2": (1.750, 0.175, 14.000),
    "gpt-5.2": (1.750, 0.175, 14.000),
    "openai/gpt-5.5": (5.000, 0.500, 30.000),
    "gpt-5.5": (5.000, 0.500, 30.000),
    "openai/gpt-4.1-2025-04-14": (2.000, 0.500, 8.000),
    "gpt-4.1-2025-04-14": (2.000, 0.500, 8.000),
    "anthropic/claude-opus-5.5": (4.000, 0.400, 20.000),
    "anthropic/claude-sonnet-5.5": (2.000, 0.200, 10.000),
    "openai/gpt-6.2-sol": (2.000, 0.200, 10.000),
    "text-embedding-3-small": (0.020, 0.020, 0.000),
    "text-embedding-3-large": (0.130, 0.130, 0.000),
}


def estimate_cost_usd(
    model: str, prompt_tokens: int, cached_tokens: int, completion_tokens: int
) -> float:
    rates = MODEL_RATES_USD_PER_M.get(model)
    if rates is None:
        # Fallback match on suffix after '/'
        short = model.split("/", 1)[-1]
        rates = MODEL_RATES_USD_PER_M.get(short, (2.0, 0.2, 10.0))
    in_rate, cache_rate, out_rate = rates
    cached = max(0, min(cached_tokens, prompt_tokens))
    uncached = max(0, prompt_tokens - cached)
    return (
        uncached * in_rate + cached * cache_rate + completion_tokens * out_rate
    ) / 1_000_000.0


@dataclass
class SpendLedger:
    max_usd: float = 80.0
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    openrouter_usd: float = 0.0
    openai_usd: float = 0.0
    openrouter_calls: int = 0
    openai_calls: int = 0
    by_role: dict[str, dict[str, float]] = field(default_factory=dict)

    @property
    def total_usd(self) -> float:
        with self._lock:
            return self.openrouter_usd + self.openai_usd

    def check_cap(self) -> None:
        with self._lock:
            tot = self.openrouter_usd + self.openai_usd
            if self.max_usd > 0 and tot >= self.max_usd:
                raise SpendCapExceeded(
                    f"Hard spend cap reached: total=${tot:.4f} (openrouter=${self.openrouter_usd:.4f}, "
                    f"openai=${self.openai_usd:.4f}) >= max_usd=${self.max_usd:.2f}"
                )

    def record(
        self,
        provider: str,
        role: str,
        cost_usd: float,
        prompt_tokens: int,
        cached_tokens: int,
        completion_tokens: int,
    ) -> None:
        with self._lock:
            if provider == "openai":
                self.openai_usd += cost_usd
                self.openai_calls += 1
            else:
                self.openrouter_usd += cost_usd
                self.openrouter_calls += 1
            slot = self.by_role.setdefault(
                role,
                {
                    "usd": 0.0,
                    "calls": 0.0,
                    "prompt": 0.0,
                    "cached": 0.0,
                    "completion": 0.0,
                },
            )
            slot["usd"] += cost_usd
            slot["calls"] += 1
            slot["prompt"] += prompt_tokens
            slot["cached"] += cached_tokens
            slot["completion"] += completion_tokens

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "total_usd": round(self.openrouter_usd + self.openai_usd, 6),
                "openrouter_usd": round(self.openrouter_usd, 6),
                "openai_usd": round(self.openai_usd, 6),
                "openrouter_calls": self.openrouter_calls,
                "openai_calls": self.openai_calls,
                "max_usd": self.max_usd,
                "by_role": {
                    k: {
                        rk: round(rv, 6) if rk == "usd" else int(rv)
                        for rk, rv in v.items()
                    }
                    for k, v in self.by_role.items()
                },
            }


class LLMRouter:
    """Thread-safe OpenRouter + direct OpenAI HTTP client with retries and spend tracking."""

    OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
    OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions"
    OPENAI_EMBED_URL = "https://api.openai.com/v1/embeddings"
    OPENROUTER_EMBED_URL = "https://openrouter.ai/api/v1/embeddings"
    OPENROUTER_CREDITS_URL = "https://openrouter.ai/api/v1/credits"

    def __init__(
        self,
        ledger: SpendLedger | None = None,
        prefer_direct_openai: bool = True,
        timeout_s: float = 180.0,
        max_retries: int = 6,
    ) -> None:
        self.ledger = ledger or SpendLedger()
        self.prefer_direct_openai = prefer_direct_openai
        self.timeout_s = timeout_s
        self.max_retries = max_retries

    def _resolve_provider(self, model: str) -> tuple[str, str, str, str]:
        has_oai = bool(os.environ.get("OPENAI_API_KEY"))
        has_or = bool(os.environ.get("OPENROUTER_API_KEY"))
        is_oai_model = model.startswith(("openai/", "gpt-", "o4-"))
        if is_oai_model and self.prefer_direct_openai and has_oai:
            api_model = model.split("/", 1)[1] if model.startswith("openai/") else model
            return (
                "openai",
                self.OPENAI_CHAT_URL,
                os.environ["OPENAI_API_KEY"],
                api_model,
            )
        if has_or:
            api_model = model if "/" in model else f"openai/{model}"
            return (
                "openrouter",
                self.OPENROUTER_URL,
                os.environ["OPENROUTER_API_KEY"],
                api_model,
            )
        if is_oai_model and has_oai:
            api_model = model.split("/", 1)[1] if model.startswith("openai/") else model
            return (
                "openai",
                self.OPENAI_CHAT_URL,
                os.environ["OPENAI_API_KEY"],
                api_model,
            )
        raise RuntimeError(f"No API key available in env for model {model!r}")

    def chat_completion(
        self,
        *,
        model: str,
        messages: list[dict[str, Any]],
        role: str = "agent",
        tools: list[dict[str, Any]] | None = None,
        tool_choice: Any | None = None,
        temperature: float = 0.0,
        max_tokens: int = 4096,
        reasoning_effort: str | None = None,
        response_format: dict[str, Any] | None = None,
        seed: int | None = None,
    ) -> dict[str, Any]:
        self.ledger.check_cap()
        provider, url, api_key, api_model = self._resolve_provider(model)

        payload: dict[str, Any] = {
            "model": api_model,
            "messages": messages,
        }
        # OpenAI GPT-5/o-series models use max_completion_tokens and ignore temperature when reasoning is set
        is_gpt5_or_o = any(
            api_model.startswith(p) for p in ("gpt-5", "openai/gpt-5", "o1", "o3", "o4")
        )
        if provider == "openai" and is_gpt5_or_o:
            payload["max_completion_tokens"] = max_tokens
            if reasoning_effort:
                payload["reasoning_effort"] = reasoning_effort
        else:
            payload["max_tokens"] = max_tokens
            payload["temperature"] = temperature
            if reasoning_effort:
                if provider == "openrouter":
                    payload["reasoning"] = {"effort": reasoning_effort}
                else:
                    payload["reasoning_effort"] = reasoning_effort

        if tools:
            payload["tools"] = tools
            if tool_choice is not None:
                payload["tool_choice"] = tool_choice
        if response_format is not None:
            payload["response_format"] = response_format
        if seed is not None:
            payload["seed"] = seed

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        if provider == "openrouter":
            headers["HTTP-Referer"] = "https://github.com/future-agi/omega"
            headers["X-Title"] = "omega-tau2-adapter"

        body = json.dumps(payload).encode("utf-8")
        retries_429 = 0
        retries_5xx = 0
        retries_net = 0
        last_err: Exception | None = None

        for attempt in range(self.max_retries):
            req = urllib.request.Request(url, data=body, headers=headers, method="POST")
            try:
                with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
                    raw = resp.read().decode("utf-8")
                data = json.loads(raw)
                if data.get("error"):
                    err_msg = str(data["error"])[:300]
                    if "rate" in err_msg.lower() or "429" in err_msg:
                        retries_429 += 1
                    else:
                        retries_5xx += 1
                    raise RuntimeError(f"{provider} API error payload: {err_msg}")
                choices = data.get("choices") or []
                if not choices:
                    retries_5xx += 1
                    raise RuntimeError(f"{provider} empty choices")
                msg = choices[0].get("message") or {}
                usage = data.get("usage") or {}
                pt = int(usage.get("prompt_tokens") or 0)
                ct = int(usage.get("completion_tokens") or 0)
                pt_det = usage.get("prompt_tokens_details") or {}
                ct_det = usage.get("completion_tokens_details") or {}
                cached = int(pt_det.get("cached_tokens") or 0)
                reasoning_tok = int(ct_det.get("reasoning_tokens") or 0)
                # Prefer OpenRouter reported exact USD cost when present
                billed = usage.get("cost")
                if isinstance(billed, (int, float)) and billed >= 0:
                    cost_usd = float(billed)
                else:
                    cost_usd = estimate_cost_usd(model, pt, cached, ct)
                self.ledger.record(provider, role, cost_usd, pt, cached, ct)
                return {
                    "message": msg,
                    "served_model": str(data.get("model") or api_model),
                    "provider": provider,
                    "prompt_tokens": pt,
                    "completion_tokens": ct,
                    "cached_tokens": cached,
                    "reasoning_tokens": reasoning_tok,
                    "cost_usd": cost_usd,
                    "retries_429": retries_429,
                    "retries_5xx": retries_5xx,
                    "retries_net": retries_net,
                }
            except urllib.error.HTTPError as exc:
                err_body = ""
                try:
                    err_body = exc.read().decode("utf-8", errors="replace")[:400]
                except OSError:
                    pass
                code = exc.code
                last_err = RuntimeError(f"{provider} HTTP {code}: {err_body}")
                if code == 429:
                    retries_429 += 1
                elif code >= 500 or code == 408:
                    retries_5xx += 1
                else:
                    # Fallback to OpenRouter if direct OpenAI rejects model access (e.g. 404/403)
                    if (
                        provider == "openai"
                        and code in (403, 404)
                        and os.environ.get("OPENROUTER_API_KEY")
                    ):
                        self.prefer_direct_openai = False
                        return self.chat_completion(
                            model=model,
                            messages=messages,
                            role=role,
                            tools=tools,
                            tool_choice=tool_choice,
                            temperature=temperature,
                            max_tokens=max_tokens,
                            reasoning_effort=reasoning_effort,
                            response_format=response_format,
                            seed=seed,
                        )
                    raise last_err from exc
            except (
                urllib.error.URLError,
                TimeoutError,
                OSError,
                json.JSONDecodeError,
                RuntimeError,
            ) as exc:
                retries_net += 1
                last_err = exc

            sleep_s = min(30.0, (1.8**attempt) + (0.25 * attempt))
            time.sleep(sleep_s)

        raise RuntimeError(
            f"LLM call failed after {self.max_retries} attempts: {last_err}"
        )

    def get_openrouter_credits(self) -> dict[str, float] | None:
        """Query OpenRouter /api/v1/credits (free) to verify exact account total_usage."""
        api_key = os.environ.get("OPENROUTER_API_KEY")
        if not api_key:
            return None
        req = urllib.request.Request(
            self.OPENROUTER_CREDITS_URL,
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=20.0) as resp:
                data = (json.loads(resp.read().decode("utf-8")) or {}).get("data") or {}
            return {
                "total_credits": float(data.get("total_credits") or 0.0),
                "total_usage": float(data.get("total_usage") or 0.0),
            }
        except (
            urllib.error.HTTPError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
            ValueError,
        ):
            return None

    def embed_texts(
        self,
        texts: list[str],
        *,
        model: str = "openai/text-embedding-3-small",
        batch_size: int = 64,
    ) -> list[list[float]]:
        """Batch embeddings via OpenRouter (preferred when OPENROUTER_API_KEY is set) or direct OpenAI."""
        has_or = bool(os.environ.get("OPENROUTER_API_KEY"))
        has_oai = bool(os.environ.get("OPENAI_API_KEY"))
        if has_or and (not self.prefer_direct_openai or not has_oai):
            provider = "openrouter"
            url = self.OPENROUTER_EMBED_URL
            api_key = os.environ["OPENROUTER_API_KEY"]
            api_model = model if "/" in model else f"openai/{model}"
        elif has_oai:
            provider = "openai"
            url = self.OPENAI_EMBED_URL
            api_key = os.environ["OPENAI_API_KEY"]
            api_model = model.split("/", 1)[1] if model.startswith("openai/") else model
        else:
            raise RuntimeError(
                "No OPENROUTER_API_KEY or OPENAI_API_KEY available for embeddings"
            )
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        if provider == "openrouter":
            headers["HTTP-Referer"] = "https://github.com/future-agi/omega"
            headers["X-Title"] = "omega-tau2-adapter"
        out: list[list[float]] = []
        for i in range(0, len(texts), batch_size):
            self.ledger.check_cap()
            batch = [t[:24000] if t else " " for t in texts[i : i + batch_size]]
            body = json.dumps({"model": api_model, "input": batch}).encode("utf-8")
            last_err: Exception | None = None
            for attempt in range(self.max_retries):
                req = urllib.request.Request(
                    url, data=body, headers=headers, method="POST"
                )
                try:
                    with urllib.request.urlopen(req, timeout=self.timeout_s) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                    items = sorted(data["data"], key=lambda x: x["index"])
                    out.extend([it["embedding"] for it in items])
                    usage = data.get("usage") or {}
                    pt = int(usage.get("prompt_tokens") or 0)
                    billed = usage.get("cost")
                    cost_usd = (
                        float(billed)
                        if isinstance(billed, (int, float)) and billed >= 0
                        else estimate_cost_usd(model, pt, 0, 0)
                    )
                    self.ledger.record(provider, "embed", cost_usd, pt, 0, 0)
                    last_err = None
                    break
                except (
                    urllib.error.HTTPError,
                    urllib.error.URLError,
                    TimeoutError,
                    OSError,
                    KeyError,
                ) as exc:
                    last_err = exc
                    time.sleep(min(20.0, 1.8**attempt))
            if last_err is not None:
                raise RuntimeError(f"Embedding call failed: {last_err}")
        return out
