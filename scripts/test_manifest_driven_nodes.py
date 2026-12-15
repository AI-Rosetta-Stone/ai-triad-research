#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""t/2223: embed_taxonomy reads the camp files the topic manifest names, not whatever node-shaped JSON sits in the directory.

  1. Over a directory that also holds stray node-shaped files, the manifest-driven form reads ONLY the named files and
     the glob form reads the strays too (so the form is what makes the difference).
  2. For the AI pack's own files both forms give the SAME list, in the same order (byte-identical output).
  3. A camp's nodes are recorded under the manifest KEY and the situations file's under 'situations', whatever the files are called.
  4. Without options the loader globs and says so once, naming the directory.
  5. The policy file is the named one, and is not read when the policy module is off.
  6. A named file that is absent or is not a taxonomy file is an error (fail closed).

Runnable under pytest or standalone: `python test_manifest_driven_nodes.py`.
"""

import codecs
import contextlib
import importlib.util
import io
import json
import tempfile
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location("embed_taxonomy", Path(__file__).resolve().parent / "embed_taxonomy.py")
embed_taxonomy = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(embed_taxonomy)


def _write(d: Path, name: str, obj) -> None:
    (d / name).write_text(json.dumps(obj), encoding="utf-8")


def _nodes(prefix: str, n: int):
    return {"nodes": [{"id": f"{prefix}-beliefs-{i:03d}", "label": f"{prefix}{i}"} for i in range(1, n + 1)]}


def _ai_dir(d: Path) -> None:
    for name, prefix, n in (("accelerationist.json", "acc", 2), ("safetyist.json", "saf", 3), ("skeptic.json", "skp", 2), ("situations.json", "sit", 2)):
        _write(d, name, _nodes(prefix, n))
    # strays: node-shaped (empty nodes), and one that would be taken as a camp if it gained nodes
    _write(d, "organizations.json", {"nodes": []})
    _write(d, "stray_camp.json", _nodes("stx", 1))
    _write(d, "policy_actions.json", {"policies": [{"id": "pol-001"}]})


AI_CAMPS = ["accelerationist=accelerationist.json", "safetyist=safetyist.json", "skeptic=skeptic.json"]


def _load(d: Path, camps=None, situations=None, policy=None, no_policy=False):
    saved = (embed_taxonomy.TAXONOMY_DIR, embed_taxonomy.CAMP_FILES, embed_taxonomy.SITUATIONS_FILE, embed_taxonomy.POLICY_FILE, embed_taxonomy.POLICY_ENABLED)
    embed_taxonomy.TAXONOMY_DIR = Path(d)
    embed_taxonomy._set_manifest_files(camps, situations, policy, no_policy)
    try:
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            nodes = embed_taxonomy._load_taxonomy_nodes()
            policies = embed_taxonomy._load_policy_registry()
        return nodes, policies, buf.getvalue()
    finally:
        (embed_taxonomy.TAXONOMY_DIR, embed_taxonomy.CAMP_FILES, embed_taxonomy.SITUATIONS_FILE, embed_taxonomy.POLICY_FILE, embed_taxonomy.POLICY_ENABLED) = saved


def test_named_files_ignore_strays_and_the_glob_does_not():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        named, _, _ = _load(d, AI_CAMPS, "situations.json")
        globbed, _, _ = _load(d)
        assert {p for p, _ in named} == {"accelerationist", "safetyist", "skeptic", "situations"}
        assert len(named) == 9
        assert "stray_camp" in {p for p, _ in globbed}, "the glob form reads the stray file (that is what this removes)"
        assert len(globbed) == 10


def test_ai_pack_output_is_the_same_list_in_the_same_order():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        (d / "stray_camp.json").unlink()  # the AI pack's own directory holds no stray that gains nodes
        named, _, _ = _load(d, AI_CAMPS, "situations.json")
        globbed, _, _ = _load(d)
        assert named == globbed
        # file-name order, as the glob gave: situations sorts before skeptic
        order = [p for i, (p, _) in enumerate(named) if i == 0 or named[i - 1][0] != p]
        assert order == ["accelerationist", "safetyist", "situations", "skeptic"]


def test_pov_names_come_from_the_manifest_not_the_file_stem():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _write(d, "red_file.json", _nodes("rd", 2))
        _write(d, "blue.json", _nodes("bl", 1))
        _write(d, "places.json", _nodes("sit", 1))
        nodes, _, _ = _load(d, ["red=red_file.json", "blue=blue.json"], "places.json")
        assert sorted({p for p, _ in nodes}) == ["blue", "red", "situations"]
        assert [p for p, n in nodes if n["id"].startswith("rd")] == ["red", "red"]
        assert [p for p, n in nodes if n["id"].startswith("sit")] == ["situations"]


def test_without_options_the_glob_runs_and_warns_once_naming_the_directory():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        _, _, err = _load(d)
        assert err.count("no camp files were named") == 1
        assert str(d) in err
        _, _, err2 = _load(d, AI_CAMPS, "situations.json")
        assert "no camp files were named" not in err2


def test_policy_file_is_the_named_one_and_is_skipped_when_the_module_is_off():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        _write(d, "acts.json", {"policies": [{"id": "pol-x"}, {"id": "pol-y"}]})
        _, default, _ = _load(d, AI_CAMPS, "situations.json")
        _, named, _ = _load(d, AI_CAMPS, "situations.json", policy="acts.json")
        _, off, _ = _load(d, AI_CAMPS, "situations.json", no_policy=True)
        assert [p["id"] for p in default] == ["pol-001"]
        assert [p["id"] for p in named] == ["pol-x", "pol-y"]
        assert off == []


def test_a_named_file_that_is_absent_or_not_a_taxonomy_file_is_an_error():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        _write(d, "log.json", {"nodes": [{"node_id": "x"}]})
        for camps, sit, word in ((["skeptic=missing.json"], None, "Cannot read"), (["skeptic=log.json"], None, "without an 'id'")):
            try:
                _load(d, camps, sit)
            except SystemExit as exc:
                assert word in str(exc)
            else:
                raise AssertionError("expected SystemExit")


def test_bad_camp_file_option_is_refused():
    for bad in ("nokey", "=file.json", "key="):
        try:
            embed_taxonomy._set_manifest_files([bad], None, None, False)
        except SystemExit as exc:
            assert "KEY=FILE" in str(exc)
        else:
            raise AssertionError("expected SystemExit")
    embed_taxonomy._set_manifest_files(None, None, None, False)


def test_a_path_a_shared_file_and_a_policy_conflict_are_refused():
    cases = [
        (["red=../x.json"], None, None, False, "not a path"),
        (["red=sub/x.json"], None, None, False, "not a path"),
        (["red=/etc/x.json"], None, None, False, "not a path"),
        (["red=C:\\x.json"], None, None, False, "not a path"),
        (["red=x.json", "blue=x.json"], None, None, False, "same file"),
        (["red=x.json"], "X.json", None, False, "same file"),
        (["red=x.json"], "s.json", "x.json", False, "same file"),
        (["red=x.json"], "s.json", "p.json", True, "cannot be used together"),
    ]
    for camps, sit, pol, nopol, word in cases:
        try:
            embed_taxonomy._set_manifest_files(camps, sit, pol, nopol)
        except SystemExit as exc:
            assert word in str(exc), (camps, sit, pol, str(exc))
        else:
            raise AssertionError(f"expected SystemExit for {camps} {sit} {pol}")
    embed_taxonomy._set_manifest_files(["red=x.json", "blue=y.json"], "s.json", "p.json", False)
    embed_taxonomy._set_manifest_files(None, None, None, False)


def test_malformed_json_a_utf8_bom_and_a_situations_file_alone():
    with tempfile.TemporaryDirectory() as t:
        d = Path(t)
        _ai_dir(d)
        (d / "bom.json").write_bytes(codecs.BOM_UTF8 + json.dumps(_nodes("bm", 2)).encode("utf-8"))
        (d / "broken.json").write_text("{ not json", encoding="utf-8")
        nodes, _, _ = _load(d, ["bom=bom.json"], None)
        assert [p for p, _ in nodes] == ["bom", "bom"], "a BOM file is read"
        try:
            _load(d, ["broken=broken.json"], None)
        except SystemExit as exc:
            assert "Cannot read" in str(exc) and "broken" in str(exc)
        else:
            raise AssertionError("expected SystemExit for malformed JSON")
        only, _, err = _load(d, None, "situations.json")
        assert {p for p, _ in only} == {"situations"} and len(only) == 2
        assert "no camp files were named" not in err, "a situations file alone is a named form, not the glob"


if __name__ == "__main__":
    import sys
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"PASS {name}")
            except Exception as exc:  # noqa: BLE001
                failed += 1
                print(f"FAIL {name}: {exc!r}")
    sys.exit(1 if failed else 0)
