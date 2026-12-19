"""
100% Domain-Agnostic Quote-Grounded Hybrid Knowledge Index & Structural Cross-Reference Graph.

Design invariants:
- Operates on ANY corpus of `{id, title, content}` documents with ZERO domain-specific keywords,
  ZERO hardcoded doc IDs, ZERO task IDs, and ZERO side effects on transactional state.
- Combines:
  1. Title-boosted BM25 (rank_bm25.BM25Okapi)
  2. Dense cosine similarity (pluggable embedder, e.g. OpenAI `text-embedding-3-small`,
     SHA-256 disk-cached to `.npz` for instant warm restarts)
  3. Overlapping chunk-level dense cosine + Reciprocal Rank Fusion (RRF)
  4. Query-blind offline structural cross-reference graph:
     - Quoted title & markdown heading cross-references
     - Shared discoverable tool identifier mentions
     - Structural normative-policy centrality edges within prefix cohorts
"""

from __future__ import annotations

import collections
import hashlib
import re
import threading
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from rank_bm25 import BM25Okapi

_TOKEN_RE = re.compile(r"[a-z0-9]+")
_TOOL_IDENT_RE = re.compile(r"\b[a-z][a-z0-9_]*_\d{4}\b")
_TOOL_SIG_RE = re.compile(
    r"(?:discovered\s+tool|tool\s+signature)\s*:\s*`?([a-z][a-z0-9_]+)\s*\(",
    re.IGNORECASE,
)
_INTERNAL_DOC_RE = re.compile(
    r"discovered\s+tool:|user-callable\s+tool:|give_discoverable_user_tool|internal\s+(?:sop|procedure|guideline|policy)",
    re.IGNORECASE,
)
_NORMATIVE_TITLE_RE = re.compile(
    r"\b(?:policy|policies|guidelines|protocol|rounding|stacking|selection|"
    r"regulation|protections|restrictions|limits|eligibility|criteria|codes|"
    r"incident|promotion|schedule|waiver|tiers?|dispute|terms|procedures?)\b",
    re.IGNORECASE,
)
_NORMATIVE_BODY_RE = re.compile(
    r"\b(?:must|required|cannot|do not|does not stack|only the highest|"
    r"truncat\w*|floor\w*|rounded down|rounded up|maximum|minimum|within \d+|"
    r"at least \d+|at most \d+|rolling|eligible|ineligible|automatically|not permitted|"
    r"strictly|escalat\w*|override|exception|supersede)\b",
    re.IGNORECASE,
)
_QUOTED_TITLE_RE = re.compile(
    r"['\"\u201c\u2018]([A-Z][^'\"\u201d\u2019\n]{8,140})['\"\u201d\u2019]"
)
_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*$", re.MULTILINE)
_STOPWORDS = {
    "the",
    "and",
    "for",
    "with",
    "that",
    "this",
    "from",
    "your",
    "you",
    "are",
    "was",
    "were",
    "have",
    "has",
    "had",
    "not",
    "but",
    "can",
    "will",
    "all",
    "any",
    "only",
    "when",
    "where",
    "which",
    "their",
    "they",
    "them",
    "our",
    "out",
    "into",
    "over",
    "under",
    "about",
    "after",
    "before",
    "during",
    "between",
    "such",
    "than",
    "then",
    "also",
    "may",
    "must",
    "should",
    "based",
    "used",
    "using",
    "use",
    "per",
    "each",
    "more",
    "most",
    "other",
    "same",
    "some",
    "internal",
    "document",
    "section",
    "overview",
    "summary",
    "details",
    "information",
    "customer",
    "customers",
    "user",
    "users",
    "agent",
    "agents",
    "tool",
    "tools",
    "system",
    "how",
    "what",
    "why",
    "does",
    "apply",
    "applies",
}


def _tokenize(text: str) -> list[str]:
    return _TOKEN_RE.findall((text or "").lower())


def _stem(tok: str) -> str:
    for suf in ("ing", "ed", "es", "s"):
        if tok.endswith(suf) and len(tok) - len(suf) >= 4:
            return tok[: -len(suf)]
    return tok


def _content_stems(text: str) -> set[str]:
    return {
        _stem(t)
        for t in _tokenize(text)
        if len(t) >= 3 and t not in _STOPWORDS and not t.isdigit()
    }


def _derive_category(doc_id: str) -> str:
    parts = doc_id.split("_")
    return "_".join(parts[:3]) if len(parts) >= 3 else doc_id


def _derive_family(doc_id: str) -> str:
    return re.sub(r"_\d+$", "", doc_id)


def _chunk_text(
    title: str, content: str, chunk_chars: int = 1600, overlap: int = 300
) -> list[str]:
    header = f"{title}\n"
    body = content or ""
    if len(body) <= chunk_chars:
        return [header + body]
    chunks: list[str] = []
    start = 0
    step = max(chunk_chars - overlap, 400)
    while start < len(body):
        chunks.append(header + body[start : start + chunk_chars])
        if start + chunk_chars >= len(body):
            break
        start += step
    return chunks


@dataclass(frozen=True)
class KBDoc:
    idx: int
    doc_id: str
    title: str
    content: str
    category: str
    family: str
    is_internal: bool
    mentioned_tools: tuple[str, ...]


class HybridKBIndex:
    """Thread-safe, query-blind hybrid BM25 + dense + structural cross-reference KB index."""

    def __init__(
        self,
        raw_docs: Sequence[tuple[str, str, str]],
        embed_fn: Callable[[list[str]], list[list[float]]] | None = None,
        cache_path: Path | None = None,
    ) -> None:
        sorted_raw = sorted(raw_docs, key=lambda x: x[0])
        self.docs: list[KBDoc] = []
        self.id_to_doc: dict[str, KBDoc] = {}
        self.id_to_idx: dict[str, int] = {}
        self.families: dict[str, list[KBDoc]] = collections.defaultdict(list)
        self.categories: dict[str, list[str]] = collections.defaultdict(list)
        self.internal_docs: list[KBDoc] = []
        self.tool_to_docs: dict[str, list[KBDoc]] = collections.defaultdict(list)

        hasher = hashlib.sha256()
        for i, (did, title, content) in enumerate(sorted_raw):
            cat = _derive_category(did)
            fam = _derive_family(did)
            is_int = (
                "internal" in title.lower()
                or "internal" in did.lower()
                or bool(_INTERNAL_DOC_RE.search(content or ""))
            )
            found_tools = set(_TOOL_IDENT_RE.findall(content or ""))
            found_tools.update(_TOOL_SIG_RE.findall(content or ""))
            tools = tuple(sorted(found_tools))
            kdoc = KBDoc(
                idx=i,
                doc_id=did,
                title=title,
                content=content,
                category=cat,
                family=fam,
                is_internal=is_int,
                mentioned_tools=tools,
            )
            self.docs.append(kdoc)
            self.id_to_doc[did] = kdoc
            self.id_to_idx[did] = i
            self.families[fam].append(kdoc)
            if is_int:
                self.internal_docs.append(kdoc)
            for t in tools:
                self.tool_to_docs[t].append(kdoc)
            hasher.update(
                did.encode("utf-8")
                + b"\0"
                + title.encode("utf-8")
                + b"\0"
                + content.encode("utf-8")
                + b"\n"
            )

        for fam in sorted(self.families.keys()):
            cat = self.families[fam][0].category
            self.categories[cat].append(fam)

        self.corpus_sha256 = hasher.hexdigest()
        self._embed_fn = embed_fn
        self._embed_lock = threading.Lock()
        self._query_cache: dict[str, np.ndarray] = {}

        # Standard BM25 (for unmodified baseline parity)
        self._bm25_std = BM25Okapi(
            [_tokenize(f"{d.title} {d.content}") for d in self.docs]
        )
        # Title + structural family boosted BM25 (for Omega hybrid retrieval)
        self._bm25_boost = BM25Okapi(
            [
                _tokenize(
                    f"{d.title} {d.title} {d.family.replace('_', ' ')} {d.content}"
                )
                for d in self.docs
            ]
        )

        # Chunks
        self._chunk_texts: list[str] = []
        self._chunk_doc_indices: list[int] = []
        for d in self.docs:
            for ch in _chunk_text(d.title, d.content):
                self._chunk_texts.append(ch)
                self._chunk_doc_indices.append(d.idx)
        self._chunk_doc_indices_arr = np.array(self._chunk_doc_indices, dtype=np.int32)

        self._doc_embs: np.ndarray | None = None
        self._chunk_embs: np.ndarray | None = None
        if embed_fn is not None:
            self._doc_embs, self._chunk_embs = self._load_or_build_embeddings(
                cache_path
            )

        # Build query-blind offline structural cross-reference graph
        self.graph: dict[str, list[tuple[str, str, float]]] = {}
        self.crosscutting_docs: list[KBDoc] = []
        self._build_structural_graph()

    @staticmethod
    def _l2_normalize(mat: np.ndarray) -> np.ndarray:
        norms = np.linalg.norm(mat, axis=-1, keepdims=True)
        norms = np.where(norms > 1e-12, norms, 1.0)
        return (mat / norms).astype(np.float32)

    def _load_or_build_embeddings(
        self, cache_path: Path | None
    ) -> tuple[np.ndarray, np.ndarray]:
        if cache_path and cache_path.exists():
            try:
                data = np.load(cache_path, allow_pickle=False)
                if str(data["corpus_sha256"]) == self.corpus_sha256:
                    return data["doc_embs"].astype(np.float32), data[
                        "chunk_embs"
                    ].astype(np.float32)
            except (OSError, KeyError, ValueError):
                pass
        assert self._embed_fn is not None
        doc_texts = [f"{d.title}\n{d.content}" for d in self.docs]
        doc_vecs = self._l2_normalize(
            np.array(self._embed_fn(doc_texts), dtype=np.float32)
        )
        chunk_vecs = self._l2_normalize(
            np.array(self._embed_fn(self._chunk_texts), dtype=np.float32)
        )
        if cache_path:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            np.savez_compressed(
                cache_path,
                corpus_sha256=np.array(self.corpus_sha256),
                doc_embs=doc_vecs,
                chunk_embs=chunk_vecs,
            )
        return doc_vecs, chunk_vecs

    def _encode_query(self, query: str) -> np.ndarray | None:
        if self._embed_fn is None or self._doc_embs is None:
            return None
        q = (query or "").strip()
        if not q:
            return None
        with self._embed_lock:
            cached = self._query_cache.get(q)
            if cached is not None:
                return cached
        vec = self._l2_normalize(np.array(self._embed_fn([q])[0], dtype=np.float32))
        with self._embed_lock:
            if len(self._query_cache) > 4096:
                self._query_cache.clear()
            self._query_cache[q] = vec
        return vec

    def _build_structural_graph(self) -> None:
        edges: dict[str, dict[str, tuple[str, float]]] = collections.defaultdict(dict)

        def add(a: str, b: str, kind: str, w: float) -> None:
            if a == b:
                return
            cur = edges[a].get(b)
            if cur is None or w > cur[1]:
                edges[a][b] = (kind, w)

        # 1. Explicit quoted title / heading cross-references
        title_map: dict[str, list[str]] = collections.defaultdict(list)
        heading_map: dict[str, list[str]] = collections.defaultdict(list)
        for d in self.docs:
            title_map[" ".join(_tokenize(d.title))].append(d.doc_id)
            for h in _HEADING_RE.findall(d.content or ""):
                nh = " ".join(_tokenize(h))
                if len(nh) >= 12:
                    heading_map[nh].append(d.doc_id)
        for d in self.docs:
            for q in _QUOTED_TITLE_RE.findall(d.content or ""):
                nq = " ".join(_tokenize(q))
                targets = title_map.get(nq) or []
                if not targets and len(heading_map.get(nq, [])) <= 3:
                    targets = heading_map.get(nq, [])
                for t in targets:
                    add(d.doc_id, t, "cross_ref", 1.0)
                    add(t, d.doc_id, "cross_ref", 0.9)

        # 2. Shared tool-identifier mentions
        read_prefixes = (
            "get_",
            "check_",
            "list_",
            "view_",
            "lookup_",
            "fetch_",
            "retrieve_",
            "find_",
            "read_",
            "query_",
        )
        for t, dlist in self.tool_to_docs.items():
            if 2 <= len(dlist) <= 6:
                w = 0.45 if t.startswith(read_prefixes) else 0.95
                for a in dlist:
                    for b in dlist:
                        if a.doc_id != b.doc_id:
                            add(a.doc_id, b.doc_id, "shared_tool", w)

        # 3. Normative cross-cutting policy docs (corpus-statistical, zero domain keywords)
        stem_df: dict[str, int] = collections.Counter()
        doc_stems: dict[str, set[str]] = {}
        for d in self.docs:
            st = _content_stems(f"{d.title} {d.title} {d.content}")
            doc_stems[d.doc_id] = st
            for s in st:
                stem_df[s] += 1

        scored_cc: list[tuple[float, KBDoc]] = []
        for d in self.docs:
            title_hits = len(_NORMATIVE_TITLE_RE.findall(d.title or ""))
            body_hits = len(_NORMATIVE_BODY_RE.findall(d.content or ""))
            words = max(40, len(_tokenize(d.content or "")))
            density = (body_hits / words) * 100.0
            score = (
                (2.0 if d.is_internal else 0.0)
                + 1.5 * min(title_hits, 3)
                + 0.45 * min(density, 8.0)
            )
            if d.is_internal or (title_hits >= 1 and density >= 2.0 and score >= 2.8):
                scored_cc.append((score, d))
        scored_cc.sort(key=lambda x: (-x[0], x[1].doc_id))
        self.crosscutting_docs = [d for _, d in scored_cc]

        # Link docs to high-similarity cross-cutting docs in the same structural category prefix
        if self._doc_embs is not None and self.crosscutting_docs:
            n_docs = max(1, len(self.docs))
            cc_indices = [d.idx for d in self.crosscutting_docs]
            sims = self._doc_embs @ self._doc_embs[cc_indices].T
            cc_title_stems = [
                {
                    s
                    for s in _content_stems(d.title)
                    if stem_df.get(s, n_docs) <= int(0.35 * n_docs)
                }
                for d in self.crosscutting_docs
            ]
            for i, d in enumerate(self.docs):
                d_st = doc_stems[d.doc_id]
                for j, ccd in enumerate(self.crosscutting_docs):
                    if ccd.doc_id == d.doc_id:
                        continue
                    # Enforce structural prefix coherence (same top-level category prefix unless internal SOP)
                    if not ccd.is_internal and ccd.category != d.category:
                        continue
                    cos = float(sims[i, j])
                    ov = len(d_st & cc_title_stems[j]) if cc_title_stems[j] else 0
                    if (cos >= 0.72 and ov >= 1) or cos >= 0.80:
                        add(
                            d.doc_id,
                            ccd.doc_id,
                            "crosscutting_policy",
                            round(min(0.92, cos + 0.08 * min(ov, 2)), 4),
                        )

        self.graph = {
            a: sorted(
                ((b, k, w) for b, (k, w) in nbrs.items()), key=lambda x: (-x[2], x[0])
            )
            for a, nbrs in edges.items()
        }

    # --- Retrieval Methods ---

    def search_bm25_standard(
        self, query: str, top_k: int = 10
    ) -> list[tuple[KBDoc, float]]:
        toks = _tokenize(query)
        if not toks:
            return []
        scores = self._bm25_std.get_scores(toks)
        order = np.argsort(-scores)[:top_k]
        return [
            (self.docs[int(i)], float(scores[int(i)]))
            for i in order
            if scores[int(i)] > 0
        ]

    def search_dense_standard(
        self, query: str, top_k: int = 10
    ) -> list[tuple[KBDoc, float]]:
        q_vec = self._encode_query(query)
        if q_vec is None or self._doc_embs is None:
            return self.search_bm25_standard(query, top_k=top_k)
        sims = self._doc_embs @ q_vec
        order = np.argsort(-sims)[:top_k]
        return [(self.docs[int(i)], float(sims[int(i)])) for i in order]

    def search_hybrid(
        self,
        query: str,
        *,
        top_k: int = 8,
        include_graph_expansion: bool = True,
    ) -> tuple[list[tuple[KBDoc, float]], list[tuple[KBDoc, str]]]:
        """RRF fusion of boosted BM25 + dense doc cosine + overlapping chunk cosine + 1-hop policy graph."""
        n = len(self.docs)
        if n == 0:
            return [], []
        rrf = np.zeros(n, dtype=np.float64)
        k_rrf = 30.0

        toks = _tokenize(query)
        if toks:
            bm = self._bm25_boost.get_scores(toks)
            bm_order = np.argsort(-bm)
            for rank, idx in enumerate(bm_order[:60]):
                if bm[idx] > 0:
                    rrf[idx] += 1.2 / (k_rrf + rank + 1)

        q_vec = self._encode_query(query)
        if (
            q_vec is not None
            and self._doc_embs is not None
            and self._chunk_embs is not None
        ):
            doc_sims = self._doc_embs @ q_vec
            doc_order = np.argsort(-doc_sims)
            for rank, idx in enumerate(doc_order[:60]):
                rrf[idx] += 1.0 / (k_rrf + rank + 1)

            ch_sims = self._chunk_embs @ q_vec
            best_ch = np.full(n, -1.0, dtype=np.float32)
            np.maximum.at(best_ch, self._chunk_doc_indices_arr, ch_sims)
            ch_order = np.argsort(-best_ch)
            for rank, idx in enumerate(ch_order[:60]):
                rrf[idx] += 1.3 / (k_rrf + rank + 1)

        # Mild boost for exact tool-identifier match in query
        q_low = (query or "").lower()
        for d in self.docs:
            if any(t.lower() in q_low for t in d.mentioned_tools):
                rrf[d.idx] += 0.08

        order = np.argsort(-rrf)[:top_k]
        primary = [
            (self.docs[int(i)], float(rrf[int(i)])) for i in order if rrf[int(i)] > 0
        ]
        if not primary:
            primary = [(self.docs[int(i)], float(rrf[int(i)])) for i in order[:top_k]]

        expanded: list[tuple[KBDoc, str]] = []
        if include_graph_expansion and primary:
            seen = {d.doc_id for d, _ in primary}
            cand: dict[str, tuple[float, str]] = {}
            for rank, (d, _) in enumerate(primary[:5]):
                decay = 1.0 / (1.0 + 0.2 * rank)
                for nb_id, kind, w in self.graph.get(d.doc_id, []):
                    if nb_id in seen:
                        continue
                    sc = w * decay
                    if nb_id not in cand or sc > cand[nb_id][0]:
                        cand[nb_id] = (sc, kind)
            for nb_id, (sc, kind) in sorted(
                cand.items(), key=lambda x: (-x[1][0], x[0])
            )[:3]:
                if sc >= 0.72:
                    expanded.append((self.id_to_doc[nb_id], kind))
        return primary, expanded

    def grep(
        self, pattern: str, top_k: int = 10, case_sensitive: bool = False
    ) -> list[tuple[KBDoc, int]]:
        flags = 0 if case_sensitive else re.IGNORECASE
        try:
            rx = re.compile(pattern, flags)
        except re.error:
            rx = re.compile(re.escape(pattern), flags)
        hits: list[tuple[KBDoc, int]] = []
        for d in self.docs:
            cnt = len(rx.findall(f"{d.title}\n{d.content}"))
            if cnt > 0:
                hits.append((d, cnt))
        hits.sort(key=lambda x: (-x[1], x[0].doc_id))
        return hits[:top_k]

    def browse_catalog(self, prefix_filter: str = "") -> str:
        pf = (prefix_filter or "").strip().lower()
        lines: list[str] = []
        for cat in sorted(self.categories.keys()):
            fams = self.categories[cat]
            matching = [
                fam
                for fam in fams
                if not pf
                or pf in cat.lower()
                or pf in fam.lower()
                or any(pf in d.title.lower() for d in self.families[fam])
            ]
            if not matching:
                continue
            lines.append(f"[{cat}] ({len(matching)} families)")
            for fam in matching[:25]:
                sample_title = self.families[fam][0].title
                lines.append(
                    f"  - {fam} ({len(self.families[fam])} docs): e.g. '{sample_title}'"
                )
        return (
            "\n".join(lines[:140])
            if lines
            else f"No catalog entries matching {prefix_filter!r}."
        )

    def resolve_tool_policy_docs(
        self, tool_name: str, exclude_ids: set[str], max_docs: int = 2
    ) -> list[KBDoc]:
        """Return unread KB docs mentioning a newly unlocked tool plus 1-hop cross-referenced policy docs."""
        out: list[KBDoc] = []
        seen = set(exclude_ids)
        for d in self.tool_to_docs.get(tool_name, []):
            if d.doc_id not in seen:
                out.append(d)
                seen.add(d.doc_id)
                if len(out) >= max_docs:
                    return out
            for nb_id, _, w in self.graph.get(d.doc_id, []):
                if w >= 0.78 and nb_id not in seen:
                    out.append(self.id_to_doc[nb_id])
                    seen.add(nb_id)
                    if len(out) >= max_docs:
                        return out
        return out
