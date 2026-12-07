#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""Tests for `embed_taxonomy.py update` (t/1458): re-encode only the named ids and patch embeddings.json.

A deterministic fake encoder replaces the sentence-transformers model, so these are hermetic and fast; they pin the recipe and the patching
rules, not the model's vectors: an edited node changes exactly its own entry; an update of an unchanged node leaves the file byte-identical;
update on every id equals a full generate (same keys, same order, float tolerance); a node that left the taxonomy is removed; a file built
with other weights is refused; the completeness check still runs. Runnable under pytest or standalone: `python test_embed_update.py`.
"""

import argparse
import hashlib
import importlib.util
import json
import shutil
import tempfile
from pathlib import Path

import numpy as np

_SPEC = importlib.util.spec_from_file_location("embed_taxonomy", Path(__file__).resolve().parent / "embed_taxonomy.py")
et = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(et)


class FakeModel:
    """Deterministic raw (unnormalised) 384-d vectors from each text's hash, so equal texts give equal vectors regardless of batching."""

    def encode(self, texts, normalize_embeddings=False, show_progress_bar=False):
        out = []
        for t in texts:
            seed = int.from_bytes(hashlib.sha256(t.encode("utf-8")).digest()[:8], "big")
            out.append(np.random.default_rng(seed).normal(size=384) * (1 + len(t) % 5))
        return np.array(out, dtype=np.float32).reshape(len(texts), 384)


def _node(nid, desc, **ga):
    return {"id": nid, "label": nid, "description": desc, "graph_attributes": ga}


def _fixture(tmp: Path):
    tax = tmp / "taxonomy"
    conf = tmp / "conflicts"
    tax.mkdir()
    conf.mkdir()
    (tax / "accelerationist.json").write_text(json.dumps({"nodes": [
        _node("acc-b-001", "Alpha belief about speed. Excludes: safety delay.", assumes=["a1", "a2"], epistemic_type="normative_prescription"),
        _node("acc-b-002", "Beta belief about markets."),
    ]}), encoding="utf-8")
    (tax / "safetyist.json").write_text(json.dumps({"nodes": [_node("saf-b-001", "Gamma belief about risk.", rhetorical_strategy="precautionary_framing")]}), encoding="utf-8")
    (tax / "skeptic.json").write_text(json.dumps({"nodes": [_node("skp-b-001", "Delta belief about hype.")]}), encoding="utf-8")
    (tax / "lineage_categories.json").write_text(json.dumps({"categories": [], "mapping": {}}), encoding="utf-8")
    (tax / "policy_actions.json").write_text(json.dumps({"policies": [{"id": "pol-001", "action": "Fund retraining."}]}), encoding="utf-8")
    (conf / "conflicts.json").write_text(json.dumps({"conflicts": [{"claim_id": "c-001", "claim_label": "Speed", "description": "Speed vs care."}]}), encoding="utf-8")
    return tax, conf


class _Env:
    def __enter__(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="embed-update-"))
        self.tax, self.conf = _fixture(self.tmp)
        self.saved = (et.TAXONOMY_DIR, et.EMBEDDINGS_FILE, et.CONFLICTS_DIR, et._load_model)
        et.TAXONOMY_DIR, et.EMBEDDINGS_FILE, et.CONFLICTS_DIR = self.tax, self.tax / "embeddings.json", self.conf
        et._load_model = lambda: FakeModel()
        return self

    def __exit__(self, *exc):
        et.TAXONOMY_DIR, et.EMBEDDINGS_FILE, et.CONFLICTS_DIR, et._load_model = self.saved
        shutil.rmtree(self.tmp, ignore_errors=True)

    def generate(self, output=None):
        et.cmd_generate(argparse.Namespace(field_weights=None, output=str(output) if output else None, allow_missing_conflicts=False))

    def update(self, ids, **kw):
        ns = dict(ids=",".join(ids), ids_from_file=None, embeddings=None, field_weights=None, allow_missing_conflicts=False)
        ns.update(kw)
        et.cmd_update(argparse.Namespace(**ns))

    def emb(self, path=None):
        return json.loads((path or et.EMBEDDINGS_FILE).read_text(encoding="utf-8"))


def _close(a, b):
    assert list(a["nodes"]) == list(b["nodes"]), "same keys in the same order"
    for k in a["nodes"]:
        x, y = a["nodes"][k], b["nodes"][k]
        assert x["pov"] == y["pov"] and bool(x.get("degenerate")) == bool(y.get("degenerate"))
        for f in ("vector", "exclusion_vector"):
            assert (x.get(f) is None) == (y.get(f) is None), (k, f)
            if x.get(f) is not None:
                assert np.allclose(x[f], y[f], atol=1e-6), (k, f)


def test_float_noise_below_tolerance_keeps_the_existing_entry():
    """A re-encode that differs only by float noise (CPU batch effects) must not rewrite the file: the old entry is kept."""
    with _Env() as e:
        e.generate()
        d = e.emb()
        d["nodes"]["skp-b-001"]["vector"][0] += 1e-8
        et.EMBEDDINGS_FILE.write_text(json.dumps(d, indent=2, ensure_ascii=False) + chr(10), encoding="utf-8")
        raw = et.EMBEDDINGS_FILE.read_bytes()
        e.update(["skp-b-001"])
        assert et.EMBEDDINGS_FILE.read_bytes() == raw


def test_a_change_above_tolerance_is_rewritten():
    with _Env() as e:
        e.generate()
        d = e.emb()
        d["nodes"]["skp-b-001"]["vector"][0] += 1e-3
        et.EMBEDDINGS_FILE.write_text(json.dumps(d, indent=2, ensure_ascii=False) + chr(10), encoding="utf-8")
        e.update(["skp-b-001"])
        assert abs(e.emb()["nodes"]["skp-b-001"]["vector"][0] - d["nodes"]["skp-b-001"]["vector"][0]) > 5e-4


def test_an_edit_changes_exactly_the_named_node():
    with _Env() as e:
        e.generate()
        before = e.emb()
        data = json.loads((e.tax / "skeptic.json").read_text(encoding="utf-8"))
        data["nodes"][0]["description"] = "Delta belief about hype, reworded."
        (e.tax / "skeptic.json").write_text(json.dumps(data), encoding="utf-8")
        e.update(["skp-b-001"])
        after = e.emb()
        assert after["nodes"]["skp-b-001"]["vector"] != before["nodes"]["skp-b-001"]["vector"]
        for k in before["nodes"]:
            if k != "skp-b-001":
                assert after["nodes"][k] == before["nodes"][k], k
        assert list(after["nodes"]) == list(before["nodes"])


def test_update_of_unchanged_nodes_leaves_the_file_byte_identical():
    with _Env() as e:
        e.generate()
        raw = et.EMBEDDINGS_FILE.read_bytes()
        e.update(["acc-b-001", "saf-b-001", "pol-001", "c-001"])
        assert et.EMBEDDINGS_FILE.read_bytes() == raw


def test_update_on_every_id_equals_generate_after_edits():
    with _Env() as e:
        e.generate()
        data = json.loads((e.tax / "accelerationist.json").read_text(encoding="utf-8"))
        data["nodes"][0]["description"] = "Alpha belief, new text. Excludes: other things."
        data["nodes"].append(_node("acc-b-003", "A brand new node."))
        (e.tax / "accelerationist.json").write_text(json.dumps(data), encoding="utf-8")
        e.update(["acc-b-001", "acc-b-002", "acc-b-003", "saf-b-001", "skp-b-001", "pol-001", "c-001"])
        patched = e.emb()
        full = e.tmp / "full.json"
        e.generate(output=full)
        _close(patched, e.emb(full))


def test_a_node_that_left_the_taxonomy_is_removed_and_nothing_else_moves():
    with _Env() as e:
        e.generate()
        before = e.emb()
        data = json.loads((e.tax / "accelerationist.json").read_text(encoding="utf-8"))
        data["nodes"] = data["nodes"][:1]
        (e.tax / "accelerationist.json").write_text(json.dumps(data), encoding="utf-8")
        e.update(["acc-b-002"])
        after = e.emb()
        assert "acc-b-002" not in after["nodes"]
        assert after["node_count"] == len(after["nodes"]) == before["node_count"] - 1
        assert {k: v for k, v in after["nodes"].items()} == {k: v for k, v in before["nodes"].items() if k != "acc-b-002"}


def test_a_new_id_raises_node_count_and_it_matches_a_full_generate():
    with _Env() as e:
        e.generate()
        data = json.loads((e.tax / "skeptic.json").read_text(encoding="utf-8"))
        data["nodes"].append(_node("skp-b-002", "Epsilon belief about regulation."))
        (e.tax / "skeptic.json").write_text(json.dumps(data), encoding="utf-8")
        before = e.emb()
        e.update(["skp-b-002"])
        after = e.emb()
        assert after["node_count"] == len(after["nodes"]) == before["node_count"] + 1
        full = e.tmp / "full.json"
        e.generate(output=full)
        assert e.emb(full)["node_count"] == after["node_count"]


def test_ids_from_file_with_comments():
    with _Env() as e:
        e.generate()
        f = e.tmp / "ids.txt"
        f.write_text("# changed nodes\nskp-b-001\n\nsaf-b-001  # reworded\n", encoding="utf-8")
        assert et._read_update_ids(argparse.Namespace(ids="acc-b-001,skp-b-001", ids_from_file=str(f))) == ["acc-b-001", "skp-b-001", "saf-b-001"]


def test_a_file_built_with_other_weights_is_refused():
    with _Env() as e:
        e.generate()
        d = e.emb()
        d["field_weights"]["description"] = 0.67
        d["field_weights"]["assumes"] = 0.33
        et.EMBEDDINGS_FILE.write_text(json.dumps(d), encoding="utf-8")
        try:
            e.update(["skp-b-001"])
        except SystemExit as exc:
            assert exc.code == 1
        else:
            raise AssertionError("expected a refusal")


def test_a_missing_embeddings_file_and_empty_ids_exit_1():
    with _Env() as e:
        for call in (lambda: e.update(["skp-b-001"]), lambda: e.update([])):
            try:
                call()
            except SystemExit as exc:
                assert exc.code == 1
            else:
                raise AssertionError("expected exit 1")


def test_the_completeness_check_still_runs():
    with _Env() as e:
        e.generate()
        (e.conf / "conflicts.json").unlink()
        try:
            e.update(["skp-b-001"])
        except SystemExit as exc:
            assert exc.code == 1
        else:
            raise AssertionError("conflicts source missing must stop the update")


if __name__ == "__main__":
    import sys
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print("FAIL", name, repr(exc))
    sys.exit(1 if failed else 0)
