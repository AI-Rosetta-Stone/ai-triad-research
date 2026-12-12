"""Synthetic in-memory inputs for reconcile_grounding.py --selftest (t/2071). Lives under fixtures/ so the camp-literal counter
does not count the camp names and node ids used as test data (count_camp_literals.py excludes fixtures/)."""

def make_fixtures(np):
    """Synthetic in-memory inputs for a HERMETIC selftest — zero data-repo reads (t/3189), so the
    contract gate runs on any host / CI runner without an ai-triad-data checkout. Fresh objects each
    call (selftest mutates them). Exercises: surface links, an embedding-proposed ref, an entity ref,
    a node:* mention, a situation mention, and preserved sei:*/summary:* containers."""
    terms = [
        {"cf": "adaptive_governance", "phrases": ["adaptive governance"], "file": None},
        {"cf": "strict_liability", "phrases": ["strict liability"], "file": None},
        {"cf": "human_oversight", "phrases": ["human oversight"], "file": None},
    ]
    ents = [("ent-001", [("exact", "Manhattan Project"), ("alias", "Manhattan")])]
    mk = lambda nid, desc: {"id": nid, "label": nid, "description": desc}
    pov = {
        "accelerationist": {"nodes": [mk("acc-1", "adaptive governance is the priority"),
                                      mk("acc-2", "markets favor rapid deployment")]},
        "safetyist": {"nodes": [mk("saf-1", "human oversight, unlike the Manhattan Project, is essential"),
                                mk("saf-2", "precaution over speed")]},
        "skeptic": {"nodes": [mk("skp-1", "the hype exceeds reality")]},
    }
    ms = {"containers": {
        "sei:doc-1#e1": {"text_sha256": "x", "extracted_at": "t", "mentions": []},
        "summary:doc-1#acc-kp-1": {"text_sha256": "y", "extracted_at": "t", "mentions": []},
    }}
    # one embedding-proposed case: acc-1's (already unit-norm) vector aligns with the human_oversight sense vector
    v = [1.0, 0.0, 0.0, 0.0]
    nv = {"acc-1": np.array(v, dtype=np.float64)}
    sense = {"human_oversight": {"embedding": v}}
    sit = [("sit-001", "a debate invoking the Manhattan Project as precedent")]
    return terms, ents, pov, ms, nv, sense, sit
