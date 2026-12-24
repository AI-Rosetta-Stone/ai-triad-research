# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
"""Regression test for t/1416: generate_corpus.py imports _archetype_templates, which the 2026-07-02 archive sweep moved
out of reach, so `get-hashes` and `get-prompts` died with ModuleNotFoundError and no synthetic phrases were generated for
191 new nodes. These run the real CLI as a subprocess on a two-node fixture taxonomy, the way New-SyntheticCorpus does."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent / "generate_corpus.py"
sys.path.insert(0, str(SCRIPT.parent))

from _archetype_templates import PromptAssembler  # noqa: E402

AI = {"accelerationist": ("acc", "Accelerationist"), "safetyist": ("saf", "Safetyist"), "skeptic": ("skp", "Skeptic")}
# Another topic whose first camp has the AI prefix: it must get no AI name and no AI exemplar (t/2766#3).
OTHER = {"builder": ("acc", "Builder"), "steward": ("stw", "Steward")}
# sha256 of every prompt the assembler built from the fixture below BEFORE the camps became options (bf531987d).
AI_PROMPTS_PIN = "c05a50a36f61951befa9405469e8974854304e5c1aaaf29fa923b4c6a150e7ee"


def _options(camps, *names):
    values = {"file": lambda k, v: f"{k}.json", "prefix": lambda k, v: v[0], "label": lambda k, v: v[1]}
    return [x for n in names for k, v in camps.items() for x in (f"--camp-{n}", f"{k}={values[n](k, v)}")]


AI_FILES = _options(AI, "file")
AI_PROMPT_OPTIONS = _options(AI, "file", "prefix", "label")


def _node(nid, label, desc):
    return {
        "id": nid, "label": label, "description": desc, "category": "Beliefs",
        "plain_description": "plain " + desc, "interpretations": {}, "graph_attributes": {},
    }


@pytest.fixture()
def taxonomy(tmp_path):
    nodes = [
        _node("acc-beliefs-001", "Scaling works", "Scaling compute and data reliably improves capability."),
        _node("acc-beliefs-002", "Markets self-correct", "Competitive markets correct unsafe deployments faster than regulators."),
    ]
    files = {"accelerationist.json": nodes, "safetyist.json": [], "skeptic.json": []}
    for name, ns in files.items():
        (tmp_path / name).write_text(json.dumps({"nodes": ns}), encoding="utf-8")
    return tmp_path


def _run(*args):
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=120)


def test_get_hashes_runs_and_hashes_each_description(taxonomy):
    r = _run("get-hashes", "--taxonomy-dir", str(taxonomy), *AI_FILES)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert sorted(out) == ["acc-beliefs-001", "acc-beliefs-002"]
    d = "Scaling compute and data reliably improves capability."
    assert out["acc-beliefs-001"] == hashlib.sha256(d.encode()).hexdigest()[:16]


def test_get_prompts_runs_and_returns_prompts_for_the_requested_nodes(taxonomy):
    r = _run("get-prompts", "--taxonomy-dir", str(taxonomy), "--node-ids", "acc-beliefs-001,acc-beliefs-002",
             *AI_PROMPT_OPTIONS)
    assert r.returncode == 0, r.stderr
    assert "ModuleNotFoundError" not in r.stderr
    out = json.loads(r.stdout)
    items = out["prompts"] if isinstance(out, dict) and "prompts" in out else out
    assert {p["node_id"] for p in items} == {"acc-beliefs-001", "acc-beliefs-002"}
    assert all(p["system"] and p["user"] and p["prompt_hash"] for p in items)


def _pin_fixture(tmp_path, camps):
    tax, prof = tmp_path / "tax", tmp_path / "prof"
    tax.mkdir()
    prof.mkdir()
    for key, (prefix, _) in camps.items():
        nid = f"{prefix}-beliefs-001"
        node = {"id": nid, "label": f"Label {nid}", "category": "Beliefs",
                "description": f"Description of {nid}. Excludes: other things.",
                "graph_attributes": {"epistemic_type": "empirical", "assumes": ["one assumption"]}}
        (tax / f"{key}.json").write_text(json.dumps({"nodes": [node]}), encoding="utf-8")
        (prof / f"_pov_profile_{prefix}.json").write_text(
            json.dumps({"profile": {"exemplar_claims": [{"claim": f"Exemplar claim of {prefix}."}]}}), encoding="utf-8")
    return tax, prof


def _all_prompts(tax, prof):
    assembler = PromptAssembler(str(tax), [f"{k}.json" for k in AI], dict(AI.values()), str(prof))
    out = []
    for prefix, _ in AI.values():
        for p in assembler.generate_all_prompts(f"{prefix}-beliefs-001")[0]:
            out.append((p["node_id"], p["archetype"], p["audience"], p["count"], p["system"], p["user"]))
    return out


def test_the_ai_topic_gets_byte_identical_prompts(tmp_path, monkeypatch):
    tax, prof = _pin_fixture(tmp_path, AI)
    # The pin was taken with no confusable neighbors; they are computed from the taxonomy now (t/3123), so they are held out of it.
    with monkeypatch.context() as m:
        m.setattr(PromptAssembler, "neighbors", lambda self, node_id: [])
        out = _all_prompts(tax, prof)
    assert len(out) == 57
    assert hashlib.sha256(json.dumps(out).encode()).hexdigest() == AI_PROMPTS_PIN

    r = _run("get-prompts", "--taxonomy-dir", str(tax), "--pov", "all", "--profile-dir", str(prof), *AI_PROMPT_OPTIONS)
    assert r.returncode == 0, r.stderr
    cli = json.loads(r.stdout)["prompts"]
    assert sorted((p["system"], p["user"]) for p in cli) == sorted((o[4], o[5]) for o in _all_prompts(tax, prof))


def test_another_topic_gets_its_own_names_and_no_ai_exemplar(tmp_path):
    tax, _ = _pin_fixture(tmp_path, OTHER)
    r = _run("get-prompts", "--taxonomy-dir", str(tax), "--pov", "all", *_options(OTHER, "file", "prefix", "label"))
    assert r.returncode == 0, r.stderr
    text = " ".join(p["system"] + p["user"] for p in json.loads(r.stdout)["prompts"])
    assert "Builder" in text
    for absent in ("Accelerationist", "Safetyist", "Skeptic", "Exemplar claim"):
        assert absent not in text
    assert "(No exemplar claims available for this POV.)" in text
    assert "WARN: no --profile-dir" in r.stderr


@pytest.mark.parametrize("command, flags", [
    ("get-prompts", "--camp-file, --camp-prefix, --camp-label"),
    ("get-hashes", "--camp-file"),
    ("filter-statements", "--camp-file"),
    ("export-embeddings", "--camp-prefix"),
])
def test_without_the_camp_options_the_subcommand_stops_and_says_which(command, flags, taxonomy):
    r = _run(command, "--taxonomy-dir", str(taxonomy))
    assert r.returncode == 2, r.stderr
    assert f"missing {flags}" in r.stderr
    assert "north" in r.stderr


def test_a_pov_that_is_no_camp_of_the_topic_is_refused(taxonomy):
    r = _run("get-prompts", "--taxonomy-dir", str(taxonomy), "--pov", "zzz", *AI_PROMPT_OPTIONS)
    assert r.returncode == 2
    assert "--pov takes all or one of acc, saf, skp" in r.stderr


def test_the_assembler_module_sits_next_to_the_cli():
    assert (SCRIPT.parent / "_archetype_templates.py").is_file()


def test_confusable_neighbors_come_from_the_taxonomy_with_no_stored_file(taxonomy):
    r = _run("get-prompts", "--taxonomy-dir", str(taxonomy), "--node-ids", "acc-beliefs-001", *AI_PROMPT_OPTIONS)
    assert r.returncode == 0, r.stderr
    user = json.loads(r.stdout)["prompts"][0]["user"]
    assert "acc-beliefs-002" in user and "Markets self-correct" in user
    assert "No close neighbors identified." not in user


def test_a_statement_whose_rationale_points_at_a_neighbor_is_filtered(taxonomy):
    stdin = json.dumps({"node_id": "acc-beliefs-001", "statements": [
        {"statement": "Markets fix unsafe deployments faster than any regulator ever could.", "rationale": "This is closer to acc-beliefs-002."},
        {"statement": "Adding compute and data keeps making these models more capable.", "rationale": "Names the node."}]})
    r = subprocess.run([sys.executable, str(SCRIPT), "filter-statements", "--taxonomy-dir", str(taxonomy), *AI_FILES],
                       input=stdin, capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert (out["kept_count"], out["filtered_count"]) == (1, 1)


def test_a_node_alone_in_the_taxonomy_is_counted_in_a_warning():
    from _confusable_neighbors import confusable_neighbors
    assert confusable_neighbors({"acc-beliefs-001": _node("acc-beliefs-001", "A", "Only one.")}) == {"acc-beliefs-001": []}
