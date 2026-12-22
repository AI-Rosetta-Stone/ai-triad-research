import random

import extract_coverage_cap as cap

_rng = random.Random(7)
WORDS = [f"w{_rng.randrange(10**6):06d}" for _ in range(400)]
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


def test_overlapping_claims_count_the_shared_span_once():
    a = " ".join(WORDS[:150])
    c = " ".join(WORDS[75:225])  # half of it repeats a
    assert cap.coverage_share(DOC, [a, a]) == cap.coverage_share(DOC, [a])
    union = cap.coverage_share(DOC, [" ".join(WORDS[:225])])
    assert abs(cap.coverage_share(DOC, [a, c]) - union) < 1e-9


def test_trim_ranks_judge_fail_before_flagged_before_clean():
    claims = [{"claim_id": f"c{i}", "proposition": p} for i, p in enumerate(sentences(400, 20))]
    claims[5]["judge"] = {"verdict": "fail"}
    claims[6]["flags"] = ["x"]
    _, dropped = cap.trim_to_cap(DOC, claims)
    assert [c["claim_id"] for c in dropped[:2]] == ["c5", "c6"]


def test_trim_order_is_independent_of_input_order():
    claims = [{"claim_id": f"c{i:02d}", "proposition": p} for i, p in enumerate(sentences(400, 20))]
    claims[5]["judge"] = {"verdict": "fail"}
    ids = lambda cs: [c["claim_id"] for c in cs]
    _, base = cap.trim_to_cap(DOC, claims)
    for seed in range(5):
        shuffled = claims[:]
        random.Random(seed).shuffle(shuffled)
        _, dropped = cap.trim_to_cap(DOC, shuffled)
        assert ids(dropped) == ids(base)
    # equal-size claims of one rank drop in claim_id order
    assert ids(base[1:]) == sorted(ids(base[1:]))


def test_trim_duplicate_span_needs_both_copies_dropped():
    dup = " ".join(WORDS[:240])  # 60% of the document, held by two claims
    unique = " ".join(WORDS[300:320])  # 5% of the document, disjoint from dup
    claims = [
        {"claim_id": "a1", "proposition": dup},
        {"claim_id": "a2", "proposition": dup},
        {"claim_id": "a3", "proposition": unique},
    ]
    kept, dropped = cap.trim_to_cap(DOC, claims)
    assert [c["claim_id"] for c in dropped] == ["a1", "a2"]
    assert [c["claim_id"] for c in kept] == ["a3"]


def test_trim_drops_largest_coverage_first_within_a_rank():
    claims = [
        {"claim_id": "z-big", "proposition": " ".join(WORDS[:200])},
        {"claim_id": "a-small", "proposition": " ".join(WORDS[200:250])},
        {"claim_id": "b-mid", "proposition": " ".join(WORDS[250:300])},
    ]
    kept, dropped = cap.trim_to_cap(DOC, claims)
    assert [c["claim_id"] for c in dropped] == ["z-big"]
    assert [c["claim_id"] for c in kept] == ["a-small", "b-mid"]


def test_trim_leaves_a_run_under_cap_untouched():
    claims = [{"claim_id": f"c{i}", "proposition": p} for i, p in enumerate(sentences(100, 20))]
    kept, dropped = cap.trim_to_cap(DOC, claims)
    assert dropped == [] and kept == claims


def test_trim_is_deterministic():
    claims = [{"claim_id": f"c{i}", "proposition": p} for i, p in enumerate(sentences(400, 20))]
    assert cap.trim_to_cap(DOC, claims) == cap.trim_to_cap(DOC, list(claims))
