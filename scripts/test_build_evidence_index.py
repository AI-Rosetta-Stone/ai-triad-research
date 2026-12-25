#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""Tests for scripts/build-evidence-index.py (t/231). Synthetic data only; no data repo needed.

The spec 7 functions assert the shared fixture tests/fixtures/evidence-union-cases.json, the
same one the PowerShell and TypeScript implementations assert. Runnable under pytest or standalone.
"""

import contextlib
import importlib.util
import io
import json
import tempfile
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
_SPEC = importlib.util.spec_from_file_location("build_evidence_index", _SCRIPTS / "build-evidence-index.py")
bei = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(bei)
_FIXTURE = json.loads((_SCRIPTS.parent / "tests" / "fixtures" / "evidence-union-cases.json").read_text(encoding="utf-8"))


def _summary(kps=(), fcs=(), ucs=()):
    return {"pov_summaries": {"safetyist": {"key_points": list(kps)}}, "factual_claims": list(fcs), "unmapped_concepts": list(ucs)}


def _kp(node, verbatim, point="A point.", stance="aligned"):
    return {"taxonomy_node_id": node, "verbatim": verbatim, "point": point, "stance": stance}


def _fc(nodes, claim, label="L", spec="precise", tb=None):
    return {"claim": claim, "claim_label": label, "linked_taxonomy_nodes": nodes,
            "evidence_criteria": {"specificity": spec}, "temporal_bound": tb}


def _corpus(tmp, summaries, metadata):
    data, src = Path(tmp) / "data", Path(tmp) / "sources"
    (data / "summaries").mkdir(parents=True)
    for doc, s in summaries.items():
        (data / "summaries" / f"{doc}.json").write_text(json.dumps(s), encoding="utf-8")
    for doc, m in metadata.items():
        (src / doc).mkdir(parents=True)
        if m is not None:
            (src / doc / "metadata.json").write_text(json.dumps(m), encoding="utf-8")
    return data, src


def _run(*args):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        rc = bei.main(list(args))
    return rc, err.getvalue()


# ── Shared spec 7 fixture ─────────────────────────────────────────────────────

def test_key_cases_match_the_shared_fixture():
    for c in _FIXTURE["key_cases"]:
        assert bei.evidence_key(c["quote"]) == c["expected_key"], c["name"]


def test_near_cases_match_the_shared_fixture():
    for c in _FIXTURE["near_cases"]:
        assert bei.near_equal(c["a"], c["b"]) is c["expected"], c["name"]


def test_link_cases_match_the_shared_fixture():
    for c in _FIXTURE["link_cases"]:
        got = [{k: l[k] for k in ("node", "field", "quote")} for l in bei.summary_links(c["summary"])]
        assert got == c["expected_links"], c["name"]


def test_union_cases_match_the_shared_fixture():
    for c in _FIXTURE["union_cases"]:
        members = {m["id"]: [dict(l, record=None) for l in m["links"]] for m in c["members"]}
        got = {n: [{k: v for k, v in l.items() if k != "record"} for l in ls]
               for n, ls in bei.union_group(c["canonical"], members).items()}
        assert got == c["expected"], c["name"]


# ── Shared fixture v3: summary-only chunks (t/355) ────────────────────────────

def _v3(docs):
    """Fixture docs -> (marks, known ids). A mark is valid when it names another doc (6.1)."""
    marks = {d: v["mark"] for d, v in docs.items() if v.get("mark") and v["mark"] != d and v["mark"] in docs}
    return marks, set(docs)


def _v3_union(case):
    docs, canonical = case["docs"], case["canonical"]
    marks, known = _v3(docs)
    order = bei.group_members(canonical, list(docs), marks, case["manifest"], known)
    for m in order:
        for f in bei.N2_FIELDS:
            if docs[m["id"]].get(f):
                m[f] = docs[m["id"]][f]
    members = {d: bei.summary_links(v["summary"]) for d, v in docs.items() if "summary" in v}
    got = bei.union_group(canonical, members, order)
    return {n: [{k: v for k, v in l.items() if k != "record"} for l in ls] for n, ls in got.items()}


def test_resolve_cases_match_the_shared_fixture():
    assert len(_FIXTURE["resolve_cases"]) > 5
    for c in _FIXTURE["resolve_cases"]:
        marks, known = _v3(c["docs"])
        if "expected_error" in c:
            try:
                bei.resolve_doc(c["id"], marks, c["manifest"], known)
            except SystemExit as exc:
                assert c["id"] in str(exc) and "does not exist" in str(exc), c["name"]
                continue
            raise AssertionError(f"expected a refusal: {c['name']}")
        assert bei.resolve_doc(c["id"], marks, c["manifest"], known) == c["expected"], c["name"]


def test_chunk_union_cases_match_the_shared_fixture():
    assert _FIXTURE["chunk_union_cases"]
    for c in _FIXTURE["chunk_union_cases"]:
        assert _v3_union(c) == c["expected"], c["name"]
        # 7.6 as amended (t/373): extraction reads every kept fact, so the two sets are equal.
        assert _v3_union(c) == c["expected_extracted"], c["name"]


def test_each_chunk_case_is_one_document():
    for c in _FIXTURE["chunk_union_cases"]:
        marks, known = _v3(c["docs"])
        group = [c["canonical"]] + [m["id"] for m in bei.group_members(c["canonical"], list(c["docs"]), marks, c["manifest"], known)]
        assert len({bei.resolve_doc(d, marks, c["manifest"], known) for d in group}) == c["expected_documents"], c["name"]


def test_group_order_is_copies_then_own_chunks_then_copy_chunks_by_n():
    manifest = {"b-2026-1": "b-2026", "d-2026-10": "d-2026", "a-2026-2": "a-2026", "d-2026-2": "d-2026", "a-2026-1": "a-2026"}
    marks = {"b-2026": "d-2026", "a-2026": "d-2026"}
    docs = ["b-2026-1", "d-2026-10", "a-2026-2", "d-2026-2", "b-2026", "a-2026", "d-2026", "a-2026-1", "other-2026"]
    got = [(m["id"], m["kind"], m["via"]) for m in bei.group_members("d-2026", docs, marks, manifest)]
    assert got == [("a-2026", "copy", None), ("b-2026", "copy", None),
                   ("d-2026-2", "chunk_D", None), ("d-2026-10", "chunk_D", None),
                   ("a-2026-1", "chunk_copy", "a-2026"), ("a-2026-2", "chunk_copy", "a-2026"),
                   ("b-2026-1", "chunk_copy", "b-2026")]


def test_a_mark_loop_is_refused():
    try:
        bei.resolve_doc("a", {"a": "b", "b": "a"}, {})
    except SystemExit as exc:
        assert "loops back" in str(exc) and "Next Steps:" in str(exc)
        return
    raise AssertionError("expected SystemExit for a mark loop")


def _manifest_file(tmp, chunks):
    path = Path(tmp) / "legacy-chunks.json"
    path.write_text(json.dumps({"version": 1, "chunks": chunks}), encoding="utf-8")
    return path


def test_cli_folds_a_listed_chunk_into_its_base_as_one_document():
    """t/355: before the fold, d-2026-1 was indexed as its own doc_id."""
    canon = _summary(kps=[_kp("n1", "The model refused the request.")])
    chunk = dict(_summary(kps=[_kp("n1", "The model refused the request!"), _kp("n1", "A passage only the chunk cited.")],
                          fcs=[_fc(["n2"], "A fact only the chunk found.")]),
                 generated_at="2026-03-26T10:00:00Z", ai_model="gemini-3.5-flash-lite")
    orphan = _summary(kps=[_kp("n3", "An orphan passage.")])
    with tempfile.TemporaryDirectory() as tmp:
        data, src = _corpus(tmp, {"d-2026": canon, "d-2026-1": chunk, "x-2026-1": orphan}, {"d-2026": {}})
        out = Path(tmp) / "out" / "sei.json"
        rc, err = _run("--data-root", str(data), "--sources-root", str(src), "--out", str(out),
                       "--legacy-chunks", str(_manifest_file(tmp, {"d-2026-1": "d-2026"})))
        idx = json.loads(out.read_text(encoding="utf-8"))
    assert rc == 0
    kps = idx["n1"]["keyPoints"]
    assert [k["verbatim"] for k in kps] == ["The model refused the request.", "A passage only the chunk cited."]
    assert {k["doc_id"] for k in kps} == {"d-2026"} and "chunk_of" not in kps[0]
    assert kps[1]["chunk_of"] == "d-2026-1" and "via" not in kps[1]
    assert kps[1]["chunk_generated_at"] == "2026-03-26T10:00:00Z" and kps[1]["chunk_model"] == "gemini-3.5-flash-lite"
    fact = idx["n2"]["facts"][0]
    assert fact["doc_id"] == "d-2026" and fact["chunk_of"] == "d-2026-1"
    # Not a listed chunk and no source dir: the orphan stays its own document and is reported (t/355#9).
    assert idx["n3"]["keyPoints"][0]["doc_id"] == "x-2026-1"
    assert "WARN: source_missing: 1 summaries" in err and "x-2026-1" in err
    assert "1 listed chunks folded, 2 chunk_of-tagged entries" in err


def test_cli_does_not_fold_an_unlisted_document_whose_source_dir_is_missing():
    """t/355#31: a real document r-2026-1 whose source dir is absent from the checkout. The old
    folder-only rule folded it into r-2026. Not in the manifest, it stays its own document."""
    base = _summary(kps=[_kp("n1", "The report sets out four options.")])
    other = _summary(kps=[_kp("n1", "A different document that shares the stem.")])
    with tempfile.TemporaryDirectory() as tmp:
        data, src = _corpus(tmp, {"r-2026": base, "r-2026-1": other}, {"r-2026": {}})
        out = Path(tmp) / "out" / "sei.json"
        rc, err = _run("--data-root", str(data), "--sources-root", str(src), "--out", str(out),
                       "--legacy-chunks", str(_manifest_file(tmp, {})))
        idx = json.loads(out.read_text(encoding="utf-8"))
    assert rc == 0
    assert [k["doc_id"] for k in idx["n1"]["keyPoints"]] == ["r-2026", "r-2026-1"]
    assert all("chunk_of" not in k for k in idx["n1"]["keyPoints"])
    assert "WARN: not_in_manifest: 1 summaries" in err and "r-2026-1" in err
    assert "0 listed chunks folded" in err


def test_cli_refuses_a_listed_chunk_whose_base_does_not_exist():
    with tempfile.TemporaryDirectory() as tmp:
        data, src = _corpus(tmp, {"d-2026-1": _summary(kps=[_kp("n1", "Q")])}, {"z-2026": {}})
        out = Path(tmp) / "out" / "sei.json"
        try:
            _run("--data-root", str(data), "--sources-root", str(src), "--out", str(out),
                 "--legacy-chunks", str(_manifest_file(tmp, {"d-2026-1": "d-2026"})))
        except SystemExit as exc:
            assert "d-2026-1" in str(exc) and "does not exist" in str(exc) and "Next Steps:" in str(exc)
            assert not out.exists()
            return
    raise AssertionError("expected a refusal")


def test_a_missing_manifest_file_folds_nothing_and_warns():
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        got = bei.load_manifest(Path(tempfile.gettempdir()) / "no-such-legacy-chunks.json")
    assert got == {} and "no summary is treated as a chunk" in err.getvalue()


def test_the_default_manifest_is_the_file_beside_the_spec():
    """The same file the PowerShell and TypeScript readers load: 16 chunks, each named <base>-N."""
    got = bei.load_manifest()
    assert len(got) == 16
    assert all(k.startswith(v + "-") and k[len(v) + 1:].isdigit() for k, v in got.items())


# ── Index records ─────────────────────────────────────────────────────────────

def test_records_have_the_reader_contract_shape_and_truncation():
    s = _summary(kps=[_kp("saf-beliefs-001", "v" * 300, point="p" * 300)],
                 fcs=[_fc(["saf-beliefs-001"], "A claim.", tb="2025")])
    idx = bei.build_index({"d-2026": s}, {})
    kp = idx["saf-beliefs-001"]["keyPoints"][0]
    assert kp == {"stance": "aligned", "pov": "safetyist", "point": "p" * 300, "verbatim": "v" * 200, "doc_id": "d-2026"}
    assert idx["saf-beliefs-001"]["facts"][0] == {"claim": "A claim.", "label": "L", "doc_id": "d-2026",
                                                   "specificity": "precise", "temporal_bound": "2025"}


def test_a_long_key_point_is_clipped_at_a_sentence_or_word_end():
    """t/2934: the drafter shows a key point as a source line."""
    assert bei._clip_point("x" * 1000) == "x" * 1000
    assert bei._clip_point(None) == ""
    first = "The first sentence ends here (e.g. with an example)."
    assert bei._clip_point(first + " A second " + "word " * 300) == first
    got = bei._clip_point("word " * 300)
    assert got.endswith("word\u2026") and len(got) <= 1000
    assert bei._clip_point("x" * 1500) == "x" * 999 + "\u2026"


def test_a_copied_key_point_keeps_its_quote_and_point_whole_and_carries_its_reason():
    quote = ["It fell by 22% in the first year. " * 10, "However, it later returned to the earlier level. " * 10]
    reading = "For the builder camp, this could be a reason to test charges before expanding them."
    point = " ".join(quote) * 2 + " (Section: London) " + reading
    copied = {"taxonomy_node_id": "n-1", "point": point, "verbatim": quote, "sentence_ids": ["S1", "S4"],
              "camp_reading": reading, "excerpt_context": "Effects > London"}
    bare = {"taxonomy_node_id": "n-1", "point": point, "verbatim": quote, "sentence_ids": ["S1"]}
    old = {"taxonomy_node_id": "n-1", "point": point, "verbatim": quote, "excerpt_context": "Page 2"}
    links = bei.summary_links({"pov_summaries": {"builder": {"key_points": [copied, bare, old]}}})
    rec = links[0]["record"]
    assert (rec["point"], rec["verbatim"], rec["sentence_ids"], rec["camp_reading"], rec["section"]) == (
        point, quote, ["S1", "S4"], reading, "Effects > London")
    assert "camp_reading" not in links[1]["record"] and "section" not in links[1]["record"]
    # A point without sentence_ids is built as before: clipped, with no new fields.
    assert sorted(links[2]["record"]) == ["point", "pov", "stance", "verbatim"]
    assert len(links[2]["record"]["point"]) <= bei.POINT_MAX
    assert [len(v) for v in links[2]["record"]["verbatim"]] == [bei.VERBATIM_MAX] * 2


def test_a_fact_carries_the_claims_doc_position_and_omits_it_when_the_summary_has_none():
    """t/2354: 0 of 6065 indexed facts carried doc_position although the summaries do, so the retrieval's dispute bonus never fired."""
    with_pos = dict(_fc(["saf-beliefs-001"], "Disputed.", tb="2025"), doc_position="disputes")
    no_pos = _fc(["saf-beliefs-001"], "Unstated.")
    empty = dict(_fc(["saf-beliefs-001"], "Blank."), doc_position="")
    wrong_type = dict(_fc(["saf-beliefs-001"], "Odd."), doc_position=3)
    idx = bei.build_index({"d-2026": _summary(fcs=[with_pos, no_pos, empty, wrong_type])}, {})
    facts = {f["claim"]: f for f in idx["saf-beliefs-001"]["facts"]}
    assert facts["Disputed."]["doc_position"] == "disputes"
    assert facts["Disputed."] == {"claim": "Disputed.", "label": "L", "doc_id": "d-2026", "specificity": "precise",
                                  "temporal_bound": "2025", "doc_position": "disputes"}
    for name in ("Unstated.", "Blank.", "Odd."):
        assert "doc_position" not in facts[name], name


def test_doc_position_reaches_every_linked_node_of_a_claim_and_survives_a_marked_copy():
    fc = dict(_fc(["saf-beliefs-001", "acc-beliefs-002"], "Both."), doc_position="qualifies")
    idx = bei.build_index({"d-1": _summary(fcs=[fc]), "d-1b": _summary(fcs=[dict(_fc(["skp-beliefs-003"], "From a copy."), doc_position="supports")])},
                          {"d-1b": "d-1"})
    assert idx["saf-beliefs-001"]["facts"][0]["doc_position"] == "qualifies"
    assert idx["acc-beliefs-002"]["facts"][0]["doc_position"] == "qualifies"
    copy_fact = idx["skp-beliefs-003"]["facts"][0]
    assert copy_fact["doc_position"] == "supports" and copy_fact["via"] == "d-1b" and copy_fact["doc_id"] == "d-1"


def test_missing_specificity_is_unknown_and_non_string_nodes_are_not_links():
    """The 2026-05 index filed 11 facts under a literal "null" node; a null id isn't a 7.1 link."""
    fc = _fc([None, "acc-beliefs-002"], "C.")
    del fc["evidence_criteria"]
    idx = bei.build_index({"d": _summary(fcs=[fc])}, {})
    assert list(idx) == ["acc-beliefs-002"] and idx["acc-beliefs-002"]["facts"][0]["specificity"] == "unknown"


def test_unmapped_concepts_dedupe_but_are_not_emitted():
    s = _summary(ucs=[{"resolved_node_id": "n1", "verbatim": "Only an unmapped concept."}])
    assert bei.build_index({"d": s}, {}) == {}


# ── Spec 6.3 / 7: marked copies ───────────────────────────────────────────────

def test_a_marked_copy_folds_into_its_canonical_with_via_and_near_duplicates_dropped():
    canon = _summary(kps=[_kp("n1", "The model refused the request.")])
    copy = _summary(kps=[_kp("n1", "The model refused the request!"), _kp("n1", "A passage only the copy cited.")],
                    fcs=[_fc(["n2"], "A fact only the copy found.")])
    idx = bei.build_index({"c-2026": canon, "c-2026-1": copy}, {"c-2026-1": "c-2026"})
    kps = idx["n1"]["keyPoints"]
    assert [k["verbatim"] for k in kps] == ["The model refused the request.", "A passage only the copy cited."]
    assert "via" not in kps[0] and kps[1]["via"] == "c-2026-1" and kps[1]["doc_id"] == "c-2026"
    assert idx["n2"]["facts"][0]["doc_id"] == "c-2026" and idx["n2"]["facts"][0]["via"] == "c-2026-1"


def test_invalid_marks_are_logged_and_treated_as_absent():
    with tempfile.TemporaryDirectory() as tmp:
        _, src = _corpus(tmp, {}, {"a": {"duplicate_of": "a"}, "b": {"duplicate_of": "nope"},
                                   "c": {"duplicate_of": "d"}, "d": {"duplicate_of": "e"}, "e": {}, "f": None})
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            marks, _ids, errors = bei.load_marks(src)
    assert marks == {"d": "e"}
    assert [(x, k) for x, _t, k in errors] == [("a", "self"), ("b", "missing_target"), ("c", "chain")]
    assert err.getvalue().count("WARN: duplicate_of_error") == 3 and "check 4 (conflict) not evaluated" in err.getvalue()


# ── CLI: read-only, deterministic ─────────────────────────────────────────────

def test_cli_is_deterministic_and_writes_only_to_out():
    with tempfile.TemporaryDirectory() as tmp:
        data, src = _corpus(tmp, {"z-2026": _summary(kps=[_kp("n2", "Q2")]), "a-2026": _summary(kps=[_kp("n2", "Q1"), _kp("n1", "Q0")])},
                            {"z-2026": {}, "a-2026": {}})
        before = sorted((p.relative_to(tmp).as_posix(), p.read_bytes()) for p in Path(tmp).rglob("*") if p.is_file())
        o1, o2 = Path(tmp) / "out" / "a.json", Path(tmp) / "out" / "b.json"
        assert _run("--data-root", str(data), "--sources-root", str(src), "--out", str(o1))[0] == 0
        assert _run("--data-root", str(data), "--sources-root", str(src), "--out", str(o2))[0] == 0
        after = sorted((p.relative_to(tmp).as_posix(), p.read_bytes()) for p in Path(tmp).rglob("*") if p.is_file() and "out" not in p.parts)
        assert before == after
        assert o1.read_bytes() == o2.read_bytes()
        idx = json.loads(o1.read_text(encoding="utf-8"))
        assert list(idx) == ["n1", "n2"] and [k["doc_id"] for k in idx["n2"]["keyPoints"]] == ["a-2026", "z-2026"]


def test_cli_refuses_an_out_path_inside_the_data_or_sources_root():
    with tempfile.TemporaryDirectory() as tmp:
        data, src = _corpus(tmp, {}, {"d": {}})
        for target in (data / "taxonomy" / "Origin" / "source_evidence_index.json", src / "d" / "sei.json"):
            try:
                _run("--data-root", str(data), "--sources-root", str(src), "--out", str(target))
            except SystemExit as exc:
                assert "data-mutation" in str(exc) and "Next Steps:" in str(exc)
                assert not target.exists()
                continue
            raise AssertionError(f"expected SystemExit for --out {target}")


def test_array_verbatim_record_clips_each_span_not_the_list():
    long = "x" * 300
    assert bei._clip_verbatim([long, "short", long]) == ["x" * 200, "short", "x" * 200]
    assert bei._clip_verbatim(long) == "x" * 200
    assert bei._clip_verbatim(None) == ""
    many = [f"s{i}" for i in range(250)]
    assert bei._clip_verbatim(many) == many, "a list of 250 spans is not cut to 200 elements"


def test_fixture_generator_reproduces_the_committed_fixture():
    """t/1112: regenerate tests/fixtures/evidence-union-cases.json in a scratch cwd and diff it, so a change to the
    generator (for instance the span join separator) cannot leave the committed fixture stale."""
    import os
    import subprocess
    import sys
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "tests" / "fixtures").mkdir(parents=True)
        subprocess.run([sys.executable, "-I", str(_SCRIPTS / "new_evidence_union_fixture.py")], cwd=tmp, check=True,
                       capture_output=True, env={**os.environ, "PYTHONUTF8": "1"})
        regenerated = (Path(tmp) / "tests" / "fixtures" / "evidence-union-cases.json").read_bytes()
    committed = (_SCRIPTS.parent / "tests" / "fixtures" / "evidence-union-cases.json").read_bytes()
    assert regenerated == committed, "the committed fixture differs from the generator output; regenerate it"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print(f"ok {name}")
