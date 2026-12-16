#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""Repeatable licence scan over scripts/requirements.txt (t/2302, t/2298).

docs/security/dependency-policy.md scans the npm side's licences; for Python it said "not scanned". This installs the FULL closure of
scripts/requirements.txt into a throwaway virtual environment, reads each installed distribution's licence from its metadata, and sorts
every one into ALLOW, BANNED or REVIEW against the policy:

  ALLOW   a permissive licence the policy allows (MIT, BSD-*, Apache-2.0, ISC, PSF, MPL-2.0 file-level, HPND, CC0, ... see _ALLOWED).
  BANNED  a licence the policy bans: GPL (sole licence), AGPL, SSPL, BUSL, UNLICENSED, or the literal "none".
  REVIEW  anything else, including an EMPTY licence field, LGPL, and a dual licence with a banned alternative. Reported with the raw string.

Licence = License-Expression, else License, else the first "License ::" classifier (a "UNKNOWN" value counts as empty).

Exit code: 0 when nothing is BANNED; 1 when something is BANNED (or REVIEW with --fail-on-review); 2 when the environment could not be built.
Prints the counts and the REVIEW and BANNED lines (name, version, the raw licence string cut to 100 characters); never a package's contents.

Safety (the repo's rules for running code that comes from the network): the venv lives in a NEW EMPTY directory made by tempfile (or the
empty one named by --work-dir), every python and pip call runs with -I and with that directory as the working directory, nothing is run
from the repo directory, and the directory is removed at the end. The collector that reads the metadata is passed to the venv's python
as a string, so no file of this repo is executed there.

Skip list (documented, not silent): distributions named nvidia-* and triton are CUDA-only wheels; if pip brings them in they are NOT scanned
and the count of skipped names is printed. On Linux the CPU build of torch is installed first (index https://download.pytorch.org/whl/cpu),
the way the CI python jobs do, so the CUDA wheels are not pulled in at all. pip, setuptools and wheel belong to the venv, not to the
requirements, and are not scanned either. --only-binary=:all: keeps any build script from running during the install.

Usage:
    python scripts/check-python-licenses.py
    python scripts/check-python-licenses.py --requirements scripts/requirements.txt --fail-on-review
    python scripts/check-python-licenses.py --from-json collected.json     # classify a saved collection; installs nothing
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ALLOW, BANNED, REVIEW = "ALLOW", "BANNED", "REVIEW"

# SPDX ids (lower case) the policy allows. Prefix entries end with '*'.
_ALLOWED = {
    "mit", "mit-0", "mit-cmu", "bsd-2-clause", "bsd-3-clause", "bsd-3-clause-clear", "bsd-4-clause", "bsd-1-clause", "bsd*",
    "apache-2.0", "isc", "0bsd", "unlicense", "cc0-1.0", "blueoak-1.0.0", "psf-2.0", "psfl", "python-2.0", "cnri-python",
    "hpnd", "mpl-2.0", "cc-by-3.0", "cc-by-4.0", "wtfpl", "zlib", "bsl-1.0", "public domain", "ofl-1.1",
}

# Free-form strings (the old `License` field and the trove classifiers) -> an SPDX-style id. Matched on the lower-cased, trimmed string.
_ALIASES = {
    "mit license": "mit", "the mit license": "mit", "mit/x11": "mit", "expat": "mit", "mit-cmu license": "mit-cmu",
    "bsd": "bsd-3-clause", "bsd license": "bsd-3-clause", "new bsd license": "bsd-3-clause", "new bsd": "bsd-3-clause", "bsd 3-clause": "bsd-3-clause",
    "bsd-3": "bsd-3-clause", "3-clause bsd license": "bsd-3-clause", "bsd 2-clause": "bsd-2-clause", "simplified bsd": "bsd-2-clause",
    "apache software license": "apache-2.0", "apache license 2.0": "apache-2.0", "apache license, version 2.0": "apache-2.0", "apache 2.0": "apache-2.0", "apache 2.0 license": "apache-2.0",
    "apache 2": "apache-2.0", "apache-2": "apache-2.0", "apache2": "apache-2.0", "asl 2.0": "apache-2.0",
    "isc license (iscl)": "isc", "isc license": "isc", "iscl": "isc",
    "python software foundation license": "psf-2.0", "psf": "psf-2.0", "psf license": "psf-2.0", "psfl": "psf-2.0", "python license": "python-2.0",
    "mozilla public license 2.0 (mpl 2.0)": "mpl-2.0", "mozilla public license 2.0": "mpl-2.0", "mpl 2.0": "mpl-2.0", "mpl-2.0": "mpl-2.0",
    "the unlicense (unlicense)": "unlicense", "public domain": "public domain", "cc0 1.0 universal (cc0 1.0) public domain dedication": "cc0-1.0",
    "historical permission notice and disclaimer (hpnd)": "hpnd",
}

# Banned (policy): sole GPL, AGPL, SSPL, BUSL, UNLICENSED, "none". LGPL is review-required, never banned. Checked on the normalised id.
_BANNED_RE = re.compile(r"^(?:a?gpl-[0-9.]+(?:-only)?|a?gpl|sspl(?:-1\.0)?|busl(?:-1\.1)?|unlicensed?|none)$")
_LGPL_RE = re.compile(r"lgpl|lesser general public")
_GPL_WORDS = re.compile(r"\b(?:gnu general public license|gnu affero|affero general public|\bgpl\b|\bagpl\b)")

# Distributions that are not part of the requirements' closure, or are CUDA-only wheels (printed as skipped, never silently).
_VENV_OWN = {"pip", "setuptools", "wheel"}
_CUDA_RE = re.compile(r"^(?:nvidia-.*|triton)$")


def _normalise(raw: str) -> str:
    return re.sub(r"\s+", " ", raw.strip().lower())


def _atom(token: str) -> str:
    """One licence token -> ALLOW / BANNED / REVIEW."""
    t = _normalise(token)
    m = re.fullmatch(r"\((.*)\)", t)  # "(mit)" -> "mit"; the trailing "(iscl)" of "isc license (iscl)" is part of the name
    if m and "(" not in m.group(1):
        t = m.group(1).strip()
    t = _ALIASES.get(t, t)
    if t in _ALLOWED or (t.startswith("bsd-") and "bsd*" in _ALLOWED):
        return ALLOW
    if _LGPL_RE.search(t):
        return REVIEW
    if _BANNED_RE.match(t) or (_GPL_WORDS.search(t) and "lesser" not in t):
        return BANNED
    if "gpl" in t:  # e.g. "gpl-3.0-or-later": GPL as the sole licence is banned
        return BANNED
    return REVIEW


_TEXT_SIGNATURES = (
    re.compile(r"permission is hereby granted, free of charge, to any person obtaining a copy", re.I),                    # MIT
    re.compile(r"redistribution and use in source and binary forms, with or without\s+modification, are permitted", re.I),  # BSD
    re.compile(r"apache license\s+version 2\.0", re.I),                                                                    # Apache-2.0
)
_COPYLEFT_WORDS = re.compile(r"general public license|\bgpl\b|lgpl|affero|copyleft|server side public|business source", re.I)


def _from_text(text: str) -> str:
    """A pasted licence text whose first line is not a licence name: ALLOW only when it carries a known permissive signature AND no copyleft wording
    anywhere (a project that bundles other code puts those texts in the same field); otherwise REVIEW, with the raw start shown in the report."""
    if _COPYLEFT_WORDS.search(text):
        return REVIEW
    return ALLOW if any(sig.search(text) for sig in _TEXT_SIGNATURES) else REVIEW


def classify_license(raw: str) -> str:
    """The bucket for one licence string. An SPDX expression is split on AND / OR (parentheses ignored):
    OR: ALLOW only if every alternative is ALLOW (a dual licence with a non-allowed side is REVIEW: we must say which side we use);
    AND: BANNED if any part is BANNED, ALLOW if all are ALLOW, else REVIEW. An empty string is REVIEW."""
    if raw is None or not raw.strip() or _normalise(raw) in ("unknown", "n/a"):
        return REVIEW
    text = raw.strip()
    if "\n" in text or len(text) > 200:  # a whole licence text pasted into the field
        first = _atom(_normalise(text.splitlines()[0]))  # "MIT License" on the first line decides
        return first if first != REVIEW else _from_text(text)
    expr = re.sub(r"\s+with\s+[\w.\-]+", "", text, flags=re.IGNORECASE)  # an exception clause does not change the base licence's bucket
    if re.search(r"\s(?:or|and)\s|[()]", expr, flags=re.IGNORECASE) and not _ALIASES.get(_normalise(expr)):
        if re.search(r"\sor\s", expr, flags=re.IGNORECASE):
            parts = [classify_license(p) for p in re.split(r"\s+or\s+", expr.strip("() "), flags=re.IGNORECASE)]
            return ALLOW if all(p == ALLOW for p in parts) else REVIEW
        if re.search(r"\sand\s", expr, flags=re.IGNORECASE):
            parts = [classify_license(p) for p in re.split(r"\s+and\s+", expr.strip("() "), flags=re.IGNORECASE)]
            if BANNED in parts:
                return BANNED
            return ALLOW if all(p == ALLOW for p in parts) else REVIEW
    return _atom(expr)


def pick_license(rec: dict) -> str:
    """The licence string of one collected record: License-Expression, else License, else the first License classifier's last segment."""
    for key in ("license_expression", "license"):
        v = (rec.get(key) or "").strip()
        if v and _normalise(v) != "unknown":
            return v
    for c in rec.get("classifiers") or []:
        if c.startswith("License ::"):
            last = c.split("::")[-1].strip()
            if last and last.lower() != "unknown":
                return last
    return ""


def classify_records(records: list[dict]) -> dict:
    """{'ALLOW': [...], 'REVIEW': [...], 'BANNED': [...], 'skipped': [names]} over the collected records."""
    out: dict = {ALLOW: [], REVIEW: [], BANNED: [], "skipped": []}
    for rec in sorted(records, key=lambda r: (r.get("name") or "").lower()):
        name = rec.get("name") or "?"
        if _normalise(name) in _VENV_OWN or _CUDA_RE.match(_normalise(name)):
            out["skipped"].append(name)
            continue
        raw = pick_license(rec)
        out[classify_license(raw)].append({"name": name, "version": rec.get("version") or "?", "license": raw})
    return out


def format_report(result: dict) -> str:
    lines = []
    for bucket in (BANNED, REVIEW):
        for r in result[bucket]:
            shown = (r["license"] or "(empty)").replace("\n", " ")[:100]
            lines.append(f"{bucket} {r['name']} {r['version']} {shown}")
    counts = f"scanned {sum(len(result[b]) for b in (ALLOW, REVIEW, BANNED))}: ALLOW {len(result[ALLOW])}, REVIEW {len(result[REVIEW])}, BANNED {len(result[BANNED])}"
    if result["skipped"]:
        counts += f"; skipped (venv's own or CUDA-only wheels): {', '.join(result['skipped'])}"
    return "\n".join(lines + [counts])


# The collector runs INSIDE the venv's python (-I -c), so nothing of this repo is executed there.
_COLLECTOR = r"""
import importlib.metadata as m, json
out = []
for d in m.distributions():
    md = d.metadata
    out.append({"name": md.get("Name"), "version": md.get("Version"), "license_expression": md.get("License-Expression"),
                "license": md.get("License"), "classifiers": md.get_all("Classifier") or []})
print(json.dumps(out))
"""


def _run(cmd: list[str], cwd: Path, what: str) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        tail = "\n".join((proc.stderr or proc.stdout or "").strip().splitlines()[-8:])
        raise RuntimeError(f"{what} failed (exit {proc.returncode}):\n{tail}")
    return proc


def collect_in_venv(requirements: Path, work: Path) -> list[dict]:
    venv = work / "venv"
    _run([sys.executable, "-I", "-m", "venv", str(venv)], work, "creating the virtual environment")
    py = venv / ("Scripts" if sys.platform == "win32" else "bin") / ("python.exe" if sys.platform == "win32" else "python")
    pip = [str(py), "-I", "-m", "pip", "install", "--disable-pip-version-check", "--no-input", "--only-binary=:all:"]
    if sys.platform.startswith("linux"):
        _run(pip + ["torch", "--index-url", "https://download.pytorch.org/whl/cpu"], work, "installing the CPU build of torch")
    _run(pip + ["-r", str(requirements)], work, "installing scripts/requirements.txt")
    proc = _run([str(py), "-I", "-c", _COLLECTOR], work, "reading the installed distributions' metadata")
    return json.loads(proc.stdout)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Licence scan over scripts/requirements.txt in a throwaway venv (t/2302).")
    ap.add_argument("--requirements", type=Path, default=Path(__file__).resolve().parent / "requirements.txt")
    ap.add_argument("--work-dir", type=Path, default=None, help="an existing EMPTY directory to build the venv in (default: a new temp directory)")
    ap.add_argument("--from-json", type=Path, default=None, help="classify a saved collection (a JSON list of records); installs nothing")
    ap.add_argument("--fail-on-review", action="store_true", help="exit 1 for REVIEW entries too")
    args = ap.parse_args(argv)

    if args.from_json:
        records = json.loads(args.from_json.read_text(encoding="utf-8"))
    else:
        if not args.requirements.is_file():
            print(f"ERROR: requirements file not found: {args.requirements}", file=sys.stderr)
            return 2
        if args.work_dir is not None:
            if not args.work_dir.is_dir() or any(args.work_dir.iterdir()):
                print(f"ERROR: --work-dir must be an existing empty directory: {args.work_dir}", file=sys.stderr)
                return 2
            work, owned = args.work_dir.resolve(), False
        else:
            work, owned = Path(tempfile.mkdtemp(prefix="licscan-")).resolve(), True
        try:
            records = collect_in_venv(args.requirements.resolve(), work)
        except (RuntimeError, OSError, json.JSONDecodeError) as e:
            print(f"ERROR: {e}", file=sys.stderr)
            return 2
        finally:
            shutil.rmtree(work if owned else work / "venv", ignore_errors=True)

    result = classify_records(records)
    print(format_report(result))
    if result[BANNED] or (args.fail_on_review and result[REVIEW]):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
