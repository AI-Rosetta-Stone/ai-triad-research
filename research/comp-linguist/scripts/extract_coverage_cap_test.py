import random

import extract_coverage_cap as cap

random.seed(7)
WORDS = [f"w{random.randrange(10**6):06d}" for _ in range(400)]
DOC = " ".join(WORDS)  # 400 distinct 8-char words: every 40-char window is unique


def sentences(n_words, step):
    return [" ".join(WORDS[i:i + step]) for i in range(0, n_words, step)]


def test_full_copy_is_share_one():
    assert cap.coverage_share(DOC, [DOC]) == 1.0


def test_unrelated_text_is_zero():
    assert cap.coverage_share(DOC, ["completely different text " * 20]) == 0.0


def test_short_quote_below_window_is_zero():
    assert cap.coverage_share(DOC, [" ".join(WORDS[:3])]) == 0.0


def test_half_copy_is_about_half():
    share = cap.coverage_share(DOC, [" ".join(WORDS[:200])])
    assert 0.49 < share < 0.51


def test_whitespace_is_normalized():
    assert cap.coverage_share(DOC, [DOC.replace(" ", "\n  ")]) == 1.0


def test_exceeds_cap_flags_over_half_only():
    assert cap.exceeds_cap(DOC, [" ".join(WORDS[:300])])
    assert not cap.exceeds_cap(DOC, [" ".join(WORDS[:150])])


def test_trim_brings_run_under_cap_and_drops_rejected_first():
    claims = [{"claim_id": f"c{i}", "proposition": p, "status": "accepted"} for i, p in enumerate(sentences(400, 20))]
    claims[3]["status"] = "rejected"
    claims[9]["flags"] = ["x"]
    kept, dropped = cap.trim_to_cap(DOC, claims)
    assert cap.coverage_share(DOC, [c["proposition"] for c in kept]) <= cap.CAP
    assert dropped[0]["claim_id"] == "c3"
    assert dropped[1]["claim_id"] == "c9"
    assert len(kept) + len(dropped) == len(claims)


def test_trim_leaves_a_run_under_cap_untouched():
    claims = [{"claim_id": f"c{i}", "proposition": p} for i, p in enumerate(sentences(100, 20))]
    kept, dropped = cap.trim_to_cap(DOC, claims)
    assert dropped == [] and kept == claims


def test_trim_is_deterministic():
    claims = [{"claim_id": f"c{i}", "proposition": p} for i, p in enumerate(sentences(400, 20))]
    assert cap.trim_to_cap(DOC, claims) == cap.trim_to_cap(DOC, list(claims))
