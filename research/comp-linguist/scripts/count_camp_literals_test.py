"""Tests for count_camp_literals (t/2027, from Quality's review of #6770): what is counted, what is only reported, what is skipped,
and that the committed baseline equals a fresh count of the tree.

Run: python research/comp-linguist/scripts/count_camp_literals_test.py   (or under pytest)
"""
import json
import os
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import count_camp_literals as c  # noqa: E402


def _count(src):
    """Write `src` to a temp .py file and return (result, error) from count_file."""
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "m.py")
        with open(p, "w", encoding="utf-8", newline="\n") as f:
            f.write(src)
        return c.count_file(p)


def _code(src):
    out, err = _count(src)
    assert err is None
    return out["code"]


def test_each_kind_of_literal_counted_once():
    code = _code('x = "the skeptic view"\ny = "accelerationist.json"\nz = "acc-beliefs-012"\n')
    assert code == {"name": 1, "file": 1, "prefix": 1}


def test_plural_and_case_are_names():
    assert _code('x = "Safetyists and SKEPTICS"\n') == {"name": 2, "file": 0, "prefix": 0}


def test_file_name_is_not_also_a_name():
    # 'skeptic.json' is one FILE hit, never also a NAME hit
    assert _code('f = "skeptic.json"\n') == {"name": 0, "file": 1, "prefix": 0}


def test_whole_prefix_string_and_id_prefixes():
    assert _code('a = "acc"\nb = "saf"\nc = "skp"\n')["prefix"] == 3
    assert _code('n = "saf-desires-004"\nm = "skp-12"\n')["prefix"] == 2


def test_prefix_inside_an_ordinary_word_is_not_counted():
    # 'acc' as a substring of another word, and the bare words, are not camp ids
    code = _code('a = "account"\nb = "accuracy"\nc = "safe"\nd = "sk"\ne = "acc-other"\n')
    assert code == {"name": 0, "file": 0, "prefix": 0}


def test_unrelated_word_containing_acc_and_a_reducer_variable_are_not_counted():
    code = _code("acc = 0\nfor v in [1, 2]:\n    acc += v\ntotal_acc = acc\nprint(accuracy := acc)\n")
    assert sum(code.values()) == 0


def test_identifier_with_camp_name_is_counted_as_code():
    assert _code("skeptic = 1\n")["name"] == 1
    assert _code("def f(safetyist):\n    return safetyist\n")["name"] == 2  # the argument and the use
    assert _code("import os\nx = os.accelerationist\n")["name"] == 1  # an attribute


def test_prose_reported_apart_from_code():
    src = '"""Module doc about the skeptic."""\n# a comment on the safetyist\ndef f():\n    """Doc: accelerationist."""\n    return 1\n'
    out, err = _count(src)
    assert err is None
    assert sum(out["code"].values()) == 0
    assert out["docstring"]["name"] == 2  # module and function docstring
    assert out["comment"]["name"] == 1


def test_string_expression_that_is_not_the_first_statement_is_code():
    out, _ = _count('x = 1\n"skeptic note"\n')
    assert out["code"]["name"] == 1 and out["docstring"] == {}


def test_syntax_error_is_reported_not_raised():
    out, err = _count("def broken(:\n")
    assert out is None and err.startswith("SyntaxError")


def test_excluded_paths():
    assert c.excluded("scripts/count_camp_literals.py")
    assert c.excluded("scripts/test_thing.py")
    assert c.excluded("tools/thing_test.py")
    assert c.excluded("scripts/conftest.py")
    assert c.excluded("scripts/fixtures/camps.py")
    assert c.excluded("scripts/sub/__pycache__/x.py")
    assert not c.excluded("scripts/build_training_corpus.py")
    assert not c.excluded("tools/fixtures_loader.py")  # 'fixtures' only counts as a folder


def test_run_skips_excluded_and_out_of_scope_files():
    with tempfile.TemporaryDirectory() as root:
        for rel, text in {
            "scripts/a.py": 'x = "skeptic"\n',
            "scripts/test_a.py": 'x = "skeptic"\n',
            "scripts/fixtures/f.py": 'x = "skeptic"\n',
            "tools/b.py": "# the safetyist\n",
            "other/c.py": 'x = "skeptic"\n',
            "scripts/none.py": "x = 1\n",
        }.items():
            full = os.path.join(root, rel)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            with open(full, "w", encoding="utf-8", newline="\n") as f:
                f.write(text)
        saved = c.ROOT
        c.ROOT = root
        try:
            res, errors = c.run()
        finally:
            c.ROOT = saved
    assert errors == []
    assert list(res["files"]) == ["scripts/a.py", "tools/b.py"]
    assert res["files"]["scripts/a.py"]["code"] == 1
    assert res["files"]["tools/b.py"] == {"code": 0, "docstring": 0, "comment": 1, "code_by_kind": {}}
    assert res["total_code"] == 1 and res["total_comment"] == 1 and res["total_docstring"] == 0


def test_committed_baseline_equals_a_fresh_count():
    """The baseline cannot drift from the counter: a fresh count of the tree must equal the committed file."""
    base = json.load(open(c.BASELINE, encoding="utf-8"))
    cur, errors = c.run()
    assert errors == []
    assert cur == base, "baseline is stale: run `python research/comp-linguist/scripts/count_camp_literals.py --write` and review the diff"


def test_script_is_counting_mode_exit_zero():
    r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(os.path.abspath(__file__)), "count_camp_literals.py")],
                       capture_output=True, text=True, encoding="utf-8")
    assert r.returncode == 0
    assert "camp literals (code):" in r.stdout


if __name__ == "__main__":
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print("ok  ", name)
            except Exception as e:  # noqa: BLE001
                failed += 1
                print("FAIL", name, repr(e))
    sys.exit(1 if failed else 0)
