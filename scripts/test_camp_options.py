#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""t/2766: the platform scripts name no camp; the caller passes them.

1. Configured with the AI topic's values, the camp-dependent functions answer as they did before the change.
2. Another topic's camps and file names work the same way.
3. A script that needs a camp option and gets none stops with a message naming it.
4. None of the converted files names an AI camp key or prefix.

Runs under pytest or standalone: `python test_camp_options.py`.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import backfill_taxonomy_mappings as backfill  # noqa: E402
import calibrate_translation as calibrate  # noqa: E402
import consolidate_conflicts as consolidate  # noqa: E402
import enrich_conflicts_qbaf as enrich  # noqa: E402

AI = {"accelerationist": "acc", "safetyist": "saf", "skeptic": "skp"}
OTHER = {"builder": "bld", "steward": "stw"}


def _files(camps):
    return {key: f"{key}-camp.json" for key in camps}


def _taxonomy(directory, camps):
    for key, file_name in [*_files(camps).items(), ("situations", "situations.json")]:
        prefix = camps.get(key, "sit")
        node = {"id": f"{prefix}-beliefs-001", "label": key, "description": "d", "category": "Beliefs"}
        (directory / file_name).write_text(json.dumps({"nodes": [node]}), encoding="utf-8")
    (directory / "embeddings.json").write_text(json.dumps({"nodes": {}}), encoding="utf-8")


@pytest.mark.parametrize("camps", [AI, OTHER], ids=["ai", "other"])
def test_functions_follow_the_configured_camps(camps, monkeypatch):
    backfill.configure(camps, "sit")
    enrich.configure(_files(camps), camps, "situations.json", "sit")
    consolidate.configure(_files(camps), "situations.json")
    for key, prefix in camps.items():
        assert backfill.node_pov_from_id(f"{prefix}-beliefs-001") == key
        assert backfill.pov_prefix(key) == f"{prefix}-"
    assert backfill.node_pov_from_id("sit-001") == "situations"
    assert backfill.node_pov_from_id("cc-001") == "unknown"  # the alias is gone (t/2766#3)
    assert backfill.pov_prefix("situations") == ""

    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        _taxonomy(directory, camps)
        monkeypatch.setattr(enrich, "TAXONOMY_DIR", directory)
        meta = enrich._load_taxonomy_nodes()
        assert {v["pov"] for v in meta.values()} == {*camps, "situations"}
        first_key, first_prefix = next(iter(camps.items()))
        assert enrich._infer_pov({}, [f"{first_prefix}-unknown"], meta) == first_key
        assert enrich._infer_pov({}, ["sit-unknown"], meta) == "situations"
        assert enrich._infer_pov({}, [], meta) == "situations"
        monkeypatch.setattr(consolidate, "TAXONOMY_DIR", directory)
        monkeypatch.setattr(consolidate, "EMBEDDINGS_FILE", directory / "embeddings.json", raising=False)
        assert {v["pov"] for v in consolidate._load_taxonomy_embeddings()[2].values()} == {*camps, "situations"}

    keys = list(camps)
    matrix = calibrate.compute_camp_confusion(
        [{"gold_standardized_term": "a", "pipeline_resolved_to": "b"}], {"a": keys[0], "b": keys[1]}, keys
    )["matrix"]
    assert list(matrix) == keys
    assert matrix[keys[0]][keys[1]] == 1


@pytest.mark.parametrize(
    "script, flags",
    [
        ("backfill_taxonomy_mappings.py", ["--camp-prefix", "--situations-prefix"]),
        ("enrich_conflicts_qbaf.py", ["--camp-file", "--camp-prefix", "--situations-file", "--situations-prefix"]),
        ("consolidate_conflicts.py", ["--camp-file", "--situations-file"]),
        ("calibrate_translation.py", ["--camp-file"]),
    ],
)
def test_without_the_options_the_script_stops_and_says_which(script, flags):
    with tempfile.TemporaryDirectory() as tmp:  # an empty data root: nothing real is read if the check were missing
        env = {**os.environ, "AI_TRIAD_DATA_ROOT": tmp}
        run = subprocess.run([sys.executable, str(HERE / script)], capture_output=True, text=True, env=env, timeout=120)
    assert run.returncode == 2, run.stderr
    assert f"missing {', '.join(flags)}" in run.stderr
    assert "north" in run.stderr  # a neutral example


@pytest.mark.parametrize(
    "script",
    [
        "_archetype_templates.py", "generate_corpus.py",
        "camp_args.py", "backfill_taxonomy_mappings.py", "calibrate_translation.py", "consolidate_conflicts.py",
        "embed_taxonomy.py", "enrich_conflicts_qbaf.py", "evaluate_embeddings.py",
    ],
)
def test_no_ai_camp_is_named(script):
    text = (HERE / script).read_text(encoding="utf-8")
    assert re.findall(r"(?i)accelerationist|safetyist|skeptic|\bacc-|\bsaf-|\bskp-", text) == []


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-v"]))
