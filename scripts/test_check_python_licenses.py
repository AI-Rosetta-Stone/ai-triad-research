#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""Tests for scripts/check-python-licenses.py (t/2302). A fake metadata table only: nothing is installed and no network is used.

Runnable under pytest or standalone.
"""

import contextlib
import importlib.util
import io
import json
import tempfile
from pathlib import Path

_SCRIPTS = Path(__file__).resolve().parent
_SPEC = importlib.util.spec_from_file_location("check_python_licenses", _SCRIPTS / "check-python-licenses.py")
cpl = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(cpl)


def _rec(name, version="1.0", expression=None, license=None, classifiers=()):
    return {"name": name, "version": version, "license_expression": expression, "license": license, "classifiers": list(classifiers)}


def test_allowed_licences():
    for raw in ("MIT", "MIT License", "BSD-3-Clause", "BSD License", "BSD-2-Clause", "Apache-2.0", "Apache Software License", "Apache License, Version 2.0",
                "ISC", "ISC License (ISCL)", "0BSD", "Unlicense", "CC0-1.0", "PSF-2.0", "Python Software Foundation License", "Python-2.0", "MIT-CMU",
                "CNRI-Python", "HPND", "MPL-2.0", "Mozilla Public License 2.0 (MPL 2.0)", "Public Domain", "BlueOak-1.0.0", "CC-BY-4.0", "WTFPL"):
        assert cpl.classify_license(raw) == cpl.ALLOW, raw


def test_banned_licences():
    for raw in ("GPL-3.0-only", "GPL-2.0-only", "GPL-3.0", "GPL-3.0-or-later", "GNU General Public License v3 (GPLv3)", "AGPL-3.0-only", "AGPL-3.0",
                "SSPL-1.0", "BUSL-1.1", "UNLICENSED", "None"):
        assert cpl.classify_license(raw) == cpl.BANNED, raw


def test_review_licences():
    for raw in ("", "   ", "UNKNOWN", "LGPL-2.1-only", "GNU Lesser General Public License v3 (LGPLv3)", "Some Custom Licence 1.0", "Proprietary"):
        assert cpl.classify_license(raw) == cpl.REVIEW, raw
    assert cpl.classify_license(None) == cpl.REVIEW


def test_expressions():
    assert cpl.classify_license("MIT OR Apache-2.0") == cpl.ALLOW           # every alternative is allowed
    assert cpl.classify_license("MIT OR GPL-3.0-only") == cpl.REVIEW        # dual with a banned side: say which side is used
    assert cpl.classify_license("Apache-2.0 AND MIT") == cpl.ALLOW
    assert cpl.classify_license("MIT AND GPL-3.0-only") == cpl.BANNED       # an AND makes both apply
    assert cpl.classify_license("MIT AND Some-Custom") == cpl.REVIEW
    assert cpl.classify_license("(MIT OR Apache-2.0)") == cpl.ALLOW
    assert cpl.classify_license("Apache-2.0 WITH LLVM-exception") == cpl.ALLOW  # an exception clause does not change the base licence


def test_a_pasted_licence_text_is_judged_by_its_first_line():
    assert cpl.classify_license("MIT License\n\nCopyright (c) 2026 Someone\n\nPermission is hereby granted...") == cpl.ALLOW
    assert cpl.classify_license("Some unusual preamble\nMIT License") == cpl.REVIEW


def test_a_pasted_text_with_a_permissive_signature_and_no_copyleft_wording_is_allowed():
    bsd = "Copyright (c) 2021, Someone\nAll rights reserved.\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted provided that..."
    mit = "Copyright (c) 2021 Someone\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software..."
    assert cpl.classify_license(bsd) == cpl.ALLOW
    assert cpl.classify_license(mit) == cpl.ALLOW
    # the same text with bundled-copyleft wording in it is for a person to read
    assert cpl.classify_license(bsd + "\n\nBundled: GNU General Public License v3 applies to libfoo.") == cpl.REVIEW
    assert cpl.classify_license("Copyright (c) 2021 Someone\nAll rights reserved.\nNo grant of rights is stated here.") == cpl.REVIEW


def test_apache_2_0_license_spelling():
    assert cpl.classify_license("Apache 2.0 License") == cpl.ALLOW


def test_pick_license_order():
    assert cpl.pick_license(_rec("a", expression="MIT", license="BSD", classifiers=["License :: OSI Approved :: Apache Software License"])) == "MIT"
    assert cpl.pick_license(_rec("a", license="BSD License", classifiers=["License :: OSI Approved :: Apache Software License"])) == "BSD License"
    assert cpl.pick_license(_rec("a", classifiers=["Programming Language :: Python", "License :: OSI Approved :: MIT License"])) == "MIT License"
    assert cpl.pick_license(_rec("a", expression="UNKNOWN", license="UNKNOWN")) == ""
    assert cpl.pick_license(_rec("a")) == ""


def test_classify_records_buckets_and_skips():
    records = [
        _rec("zeta", "2.0", expression="MIT"),
        _rec("alpha", "1.2", license="Apache Software License"),
        _rec("certifi", "2026.1", expression="MPL-2.0"),
        _rec("badpkg", "0.1", expression="AGPL-3.0-only"),
        _rec("blank", "3.0"),
        _rec("pip", "25.0", expression="MIT"),
        _rec("nvidia-cublas-cu12", "12.1", license="Proprietary"),
        _rec("triton", "3.0", license="MIT"),
    ]
    r = cpl.classify_records(records)
    assert [x["name"] for x in r[cpl.ALLOW]] == ["alpha", "certifi", "zeta"]   # sorted by name
    assert [x["name"] for x in r[cpl.BANNED]] == ["badpkg"]
    assert [x["name"] for x in r[cpl.REVIEW]] == ["blank"]
    assert r["skipped"] == ["nvidia-cublas-cu12", "pip", "triton"] or sorted(r["skipped"]) == ["nvidia-cublas-cu12", "pip", "triton"]
    assert r[cpl.REVIEW][0] == {"name": "blank", "version": "3.0", "license": ""}


def test_report_lists_review_and_banned_with_counts_and_no_allow_lines():
    r = cpl.classify_records([_rec("good", expression="MIT"), _rec("odd", "9.9", license="Custom"), _rec("bad", "1.1", expression="SSPL-1.0"), _rec("pip")])
    text = cpl.format_report(r)
    lines = text.splitlines()
    assert lines[0] == "BANNED bad 1.1 SSPL-1.0"
    assert lines[1] == "REVIEW odd 9.9 Custom"
    assert lines[-1].startswith("scanned 3: ALLOW 1, REVIEW 1, BANNED 1")
    assert "skipped" in lines[-1] and "pip" in lines[-1]
    assert "good" not in text


def test_report_cuts_a_long_raw_string_and_shows_an_empty_one():
    r = cpl.classify_records([_rec("long", license="X" * 500), _rec("empty")])
    text = cpl.format_report(r)
    assert "REVIEW long 1.0 " + "X" * 100 in text and "X" * 101 not in text
    assert "REVIEW empty 1.0 (empty)" in text


def _main(argv):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cpl.main(argv)
    return code, out.getvalue(), err.getvalue()


def _saved(records):
    d = tempfile.mkdtemp(prefix="licscan-test-")
    p = Path(d) / "collected.json"
    p.write_text(json.dumps(records), encoding="utf-8")
    return str(p)


def test_exit_codes_from_a_saved_collection():
    ok = _saved([_rec("a", expression="MIT")])
    review = _saved([_rec("a", expression="MIT"), _rec("b")])
    banned = _saved([_rec("a", expression="MIT"), _rec("c", expression="GPL-3.0-only")])
    assert _main(["--from-json", ok])[0] == 0
    assert _main(["--from-json", review])[0] == 0                          # REVIEW alone does not fail
    assert _main(["--from-json", review, "--fail-on-review"])[0] == 1
    code, out, _ = _main(["--from-json", banned])
    assert code == 1 and "BANNED c 1.0 GPL-3.0-only" in out
    assert _main(["--from-json", ok, "--fail-on-review"])[0] == 0


def test_refuses_a_missing_requirements_file_and_a_non_empty_work_dir():
    code, _, err = _main(["--requirements", str(_SCRIPTS / "no-such-requirements.txt")])
    assert code == 2 and "requirements file not found" in err
    busy = tempfile.mkdtemp(prefix="licscan-test-")
    (Path(busy) / "x.txt").write_text("x", encoding="utf-8")
    code, _, err = _main(["--work-dir", busy])
    assert code == 2 and "existing empty directory" in err


def test_refuses_a_work_dir_under_c_tmp():
    for bad in ("C:\\tmp\\x", "c:/tmp", "/c/tmp/licscan", "C:\\TMP"):
        assert cpl._is_under_scratch(Path(bad)), bad
    for ok in ("C:\\tmpfoo", "C:\\Users\\x\\tmp", "D:\\work"):
        assert not cpl._is_under_scratch(Path(ok)), ok
    code, _, err = _main(["--work-dir", "C:/tmp/licscan-nope"])
    assert code == 2 and "C:\\tmp" in err and "t/1595" in err


def _reviews(entries):
    d = tempfile.mkdtemp(prefix="licscan-test-")
    p = Path(d) / "reviews.json"
    p.write_text(json.dumps(entries), encoding="utf-8")
    return str(p)


_REVIEW_ENTRY = {"name": "Text_Unidecode", "version": "1.3", "reason": "Artistic option", "date": "2026-12-16"}


def test_reviewed_review_entry_is_listed_not_reported():
    recs = [_rec("text-unidecode", "1.3", license="LGPL-2.1"), _rec("ok", expression="MIT")]
    code, out, _ = _main(["--from-json", _saved(recs), "--reviewed", _reviews([_REVIEW_ENTRY]), "--fail-on-review"])
    assert code == 0
    assert "REVIEWED text-unidecode 1.3 (2026-12-16): Artistic option" in out
    assert "REVIEW text-unidecode" not in out
    assert out.strip().splitlines()[-1].startswith("scanned 2: ALLOW 1, REVIEW 0, BANNED 0, already reviewed 1")


def test_a_new_version_or_a_banned_entry_is_not_excused():
    recs = [_rec("text-unidecode", "1.4", license="LGPL-2.1")]
    code, out, _ = _main(["--from-json", _saved(recs), "--reviewed", _reviews([_REVIEW_ENTRY]), "--fail-on-review"])
    assert code == 1 and "REVIEW text-unidecode 1.4" in out
    banned = [_rec("bad", "1.0", expression="GPL-3.0-only")]
    code, out, _ = _main(["--from-json", _saved(banned), "--reviewed", _reviews([{**_REVIEW_ENTRY, "name": "bad", "version": "1.0"}])])
    assert code == 1 and "BANNED bad 1.0" in out


def test_a_malformed_reviewed_list_is_refused():
    code, _, err = _main(["--from-json", _saved([]), "--reviewed", _reviews([{"name": "x", "version": "1"}])])
    assert code == 2 and "missing reason, date" in err
    code, _, err = _main(["--from-json", _saved([]), "--reviewed", _reviews({"name": "x"})])
    assert code == 2 and "JSON list" in err


def test_the_shipped_reviewed_list_loads():
    reviewed = cpl.load_reviewed(cpl._DEFAULT_REVIEWED)
    assert ("scipy", "1.18.1") in reviewed and ("text-unidecode", "1.3") in reviewed


def test_refuses_a_default_temp_directory_under_c_tmp():
    made = []
    real = cpl.tempfile.mkdtemp

    def fake(prefix=""):
        d = real(prefix=prefix)
        made.append(d)
        return d

    saved = cpl._SCRATCH_RE
    cpl.tempfile.mkdtemp, cpl._SCRATCH_RE = fake, cpl.re.compile(r".*licscan-")  # any directory mkdtemp makes counts as "under scratch"
    try:
        code, _, err = _main(["--requirements", str(_SCRIPTS / "requirements.txt")])
    finally:
        cpl.tempfile.mkdtemp, cpl._SCRATCH_RE = real, saved
    assert code == 2 and "TMP/TEMP" in err and "t/1595" in err
    assert made and not Path(made[0]).exists()  # removed before anything was built


if __name__ == "__main__":
    import sys
    failed = 0
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"ok    {name}")
            except AssertionError as e:
                failed += 1
                print(f"FAIL  {name}: {e}")
    sys.exit(1 if failed else 0)
