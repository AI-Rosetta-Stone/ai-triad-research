"""Per-document extract-coverage cap (D-228, t/2716).

A claims.jsonl line carries the claim's `proposition`, which is close to a verbatim sentence of the
source document. The share of one source document that the propositions of a run reproduce must not
exceed CAP. Provenance of CAP: stipulated by the PI (D-228, t/2686#12), not derived.

Measure (`coverage_share`): normalize whitespace in the document and each proposition, take every
WINDOW-character window of the document (stride 1), and mark the document positions covered by a
window that also occurs verbatim inside any proposition. Share = marked characters / document characters.
The scoping run (t/2686#10) used stride 8 on the document side, so it is a lower bound of this value.
"""
from __future__ import annotations

import re
from collections import defaultdict
from typing import Iterable, Mapping, Sequence

import numpy as np

WINDOW = 40
CAP = 0.50

_WS = re.compile(r"\s+")


def _norm(text: str) -> str:
    return _WS.sub(" ", text)


def _index(doc: str, window: int) -> dict[str, list[int]]:
    idx: dict[str, list[int]] = defaultdict(list)
    for o in range(len(doc) - window + 1):
        idx[doc[o:o + window]].append(o)
    return idx


def _mask(idx: Mapping[str, Sequence[int]], doc_len: int, text: str, window: int) -> np.ndarray:
    m = np.zeros(doc_len, dtype=bool)
    for i in range(len(text) - window + 1):
        for o in idx.get(text[i:i + window], ()):
            m[o:o + window] = True
    return m


def coverage_share(doc_text: str, propositions: Iterable[str], window: int = WINDOW) -> float:
    """Share of `doc_text` (0..1) reproduced verbatim, in windows of `window` characters, by `propositions`."""
    doc = _norm(doc_text)
    if not doc:
        return 0.0
    idx = _index(doc, window)
    covered = np.zeros(len(doc), dtype=bool)
    for p in propositions:
        covered |= _mask(idx, len(doc), _norm(p), window)
    return float(covered.sum()) / len(doc)


def _rank(claim: Mapping) -> int:
    # Drop order: claims the judge rejected, then flagged or unresolved ones, then the rest.
    if claim.get("status") == "rejected" or (claim.get("judge") or {}).get("verdict") == "fail":
        return 0
    if claim.get("flags") or claim.get("unresolved") or claim.get("hard_check_failures"):
        return 1
    return 2


def trim_to_cap(doc_text: str, claims: Sequence[Mapping], cap: float = CAP, window: int = WINDOW) -> tuple[list[Mapping], list[Mapping]]:
    """Return (kept, dropped) claims so that the kept claims cover at most `cap` of the document.

    Claims are dropped in the order (rank, largest own coverage first, claim_id) until the share is
    at most `cap`. The order is deterministic, so the trim is reproducible.
    """
    doc = _norm(doc_text)
    if not doc or not claims:
        return list(claims), []
    idx = _index(doc, window)
    masks = [_mask(idx, len(doc), _norm(c.get("proposition", "")), window) for c in claims]
    counts = np.zeros(len(doc), dtype=np.int32)
    for m in masks:
        counts += m
    covered = int((counts > 0).sum())
    limit = cap * len(doc)
    order = sorted(range(len(claims)), key=lambda i: (_rank(claims[i]), -int(masks[i].sum()), str(claims[i].get("claim_id", ""))))
    dropped: set[int] = set()
    for i in order:
        if covered <= limit:
            break
        covered -= int((masks[i] & (counts == 1)).sum())
        counts -= masks[i]
        dropped.add(i)
    kept = [c for i, c in enumerate(claims) if i not in dropped]
    gone = [claims[i] for i in order if i in dropped]
    return kept, gone


def exceeds_cap(doc_text: str, propositions: Iterable[str], cap: float = CAP, window: int = WINDOW) -> bool:
    return coverage_share(doc_text, propositions, window) > cap
