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
    r = _run("get-hashes", "--taxonomy-dir", str(taxonomy))
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert sorted(out) == ["acc-beliefs-001", "acc-beliefs-002"]
    d = "Scaling compute and data reliably improves capability."
    assert out["acc-beliefs-001"] == hashlib.sha256(d.encode()).hexdigest()[:16]


def test_get_prompts_runs_and_returns_prompts_for_the_requested_nodes(taxonomy):
    r = _run("get-prompts", "--taxonomy-dir", str(taxonomy), "--node-ids", "acc-beliefs-001,acc-beliefs-002")
    assert r.returncode == 0, r.stderr
    assert "ModuleNotFoundError" not in r.stderr
    out = json.loads(r.stdout)
    items = out["prompts"] if isinstance(out, dict) and "prompts" in out else out
    assert {p["node_id"] for p in items} == {"acc-beliefs-001", "acc-beliefs-002"}
    assert all(p["system"] and p["user"] and p["prompt_hash"] for p in items)


def test_the_assembler_module_sits_next_to_the_cli():
    assert (SCRIPT.parent / "_archetype_templates.py").is_file()
