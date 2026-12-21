"""Tests for corpus_paths (t/2695, D-224): corpora resolve under the sources root, with a WARNed data-repo fallback.

Run: python -m pytest research/comp-linguist/scripts/corpus_paths_test.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus_paths as cp  # noqa: E402


def _make(root, name):
    d = root / cp.SOURCES_SUBDIR
    d.mkdir(parents=True)
    (d / name).write_text("{}", encoding="utf-8")
    return d / name


def test_read_prefers_sources_copy(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(cp.SOURCES_ENV, str(tmp_path))
    expected = _make(tmp_path, "training_corpus.json")
    assert cp.resolve_corpus_path("training_corpus.json") == expected
    assert "WARN" not in capsys.readouterr().err


def test_read_falls_back_to_data_repo_with_warn(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(cp.SOURCES_ENV, str(tmp_path))
    got = cp.resolve_corpus_path("training_corpus.json")
    assert got == cp.DATA_ARTIFACTS_DIR / "training_corpus.json"
    err = capsys.readouterr().err
    assert "WARN" in err and "falling back to the data repo" in err


def test_output_goes_to_sources_when_root_exists(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(cp.SOURCES_ENV, str(tmp_path))
    assert cp.resolve_corpus_output("training_corpus.json") == tmp_path / cp.SOURCES_SUBDIR / "training_corpus.json"
    assert "WARN" not in capsys.readouterr().err


def test_output_warns_when_sources_root_missing(tmp_path, monkeypatch, capsys):
    monkeypatch.setenv(cp.SOURCES_ENV, str(tmp_path / "absent"))
    assert cp.resolve_corpus_output("training_corpus.json") == cp.DATA_ARTIFACTS_DIR / "training_corpus.json"
    assert "WARN" in capsys.readouterr().err


def test_default_root_is_sibling_checkout(monkeypatch):
    monkeypatch.delenv(cp.SOURCES_ENV, raising=False)
    assert cp.sources_root() == cp.REPO_ROOT.parent / "ai-triad-sources"
