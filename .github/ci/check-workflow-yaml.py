#!/usr/bin/env python3
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
"""t/1003: every .github/workflows/*.yml (and *.yaml) must pass a REAL YAML parse.

Why: workflow-lint.py is text-based and parses no YAML, and the Pester text checks do not either. #5801 merged
deploy-infra.yml with a plain scalar `run: echo "apply=false: ..."`; the `: ` made it a mapping, so GitHub refused
the file (dispatch 422 'no workflow_dispatch trigger', 'workflow file issue' on push, 0 jobs). Four reviewers read
it and none parsed it.

What it checks, per file:
  1. it loads with yaml.safe_load semantics (a SafeLoader subclass, so it is exactly as safe); a failure names the
     file, line and column;
  2. one document only, and the top level is a mapping;
  3. it has a NON-EMPTY `on:` trigger (YAML 1.1 reads the key `on` as the boolean True, so both are accepted);
  4. no mapping has a duplicate key (safe_load silently keeps the last one; GitHub refuses the file).

Fail closed, never pass by accident: a missing PyYAML exits 2 (it does NOT skip), no workflow files at all exits 2
(a gate that checks nothing), an unreadable file or bad encoding is a finding. Exit codes: 0 all files pass,
1 at least one finding, 2 the check could not run.

Run it as `python3 -I .github/ci/check-workflow-yaml.py` (isolated: no cwd or PYTHONPATH import, so a planted
yaml.py cannot fake a pass).

Usage:
  check-workflow-yaml.py                       every .github/workflows/*.y*ml under the repo root (this file's repo)
  check-workflow-yaml.py --root DIR            the same under DIR
  check-workflow-yaml.py FILE [FILE ...]       exactly these files (the pre-push hook passes the pushed blobs)
"""
import glob
import os
import re
import sys

try:
    import yaml
except ImportError as exc:  # fail closed: a missing parser is a failure, never a pass
    sys.stderr.write(
        "check-workflow-yaml: PyYAML is not importable (%s), so NO workflow was checked. "
        "Install it (pip install 'PyYAML==6.0.3') and run again. This is a failure on purpose (t/1003).\n" % exc
    )
    sys.exit(2)


class _NoDuplicateKeysLoader(yaml.SafeLoader):
    """yaml.SafeLoader that refuses a mapping with a repeated key (safe_load keeps the last silently)."""


def _construct_mapping(loader, node, deep=False):
    seen = set()
    for key_node, _value_node in node.value:
        try:
            key = loader.construct_object(key_node, deep=True)
        except Exception:  # an unhashable or odd key: let the normal path report it
            continue
        try:
            hash(key)
        except TypeError:
            continue
        if key in seen:
            raise yaml.constructor.ConstructorError(
                "while constructing a mapping", node.start_mark,
                "found a duplicate key %r (GitHub refuses a workflow with one)" % (key,), key_node.start_mark)
        seen.add(key)
    return yaml.SafeLoader.construct_mapping(loader, node, deep=deep)


_NoDuplicateKeysLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _construct_mapping)


def _trigger(doc):
    """The `on:` value of a workflow mapping, or a sentinel when absent. YAML 1.1 turns the key `on` into True."""
    for key in ("on", True):
        if key in doc:
            return doc[key]
    return KeyError


def check_file(path):
    """Returns a list of (line, col, message); line/col are 1-based, or (None, None) when there is no position."""
    try:
        with open(path, "rb") as handle:
            raw = handle.read()
    except OSError as exc:
        return [(None, None, "cannot read the file: %s" % exc)]
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        return [(None, None, "not valid UTF-8: %s" % exc)]
    try:
        doc = yaml.load(text, Loader=_NoDuplicateKeysLoader)  # noqa: S506 - SafeLoader subclass; no python/object tags
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None) or getattr(exc, "context_mark", None)
        problem = getattr(exc, "problem", None) or str(exc)
        context = getattr(exc, "context", None)
        message = "%s%s" % (problem, (" (%s)" % context) if context else "")
        if mark is not None:
            return [(mark.line + 1, mark.column + 1, "YAML does not parse: %s" % message)]
        return [(None, None, "YAML does not parse: %s" % message)]
    if not isinstance(doc, dict):
        return [(1, 1, "the top level is not a mapping (got %s); GitHub needs a workflow mapping" % type(doc).__name__)]
    trigger = _trigger(doc)
    if trigger is KeyError:
        return [(1, 1, "no `on:` trigger: GitHub would show 'no workflow_dispatch trigger' / 'workflow file issue' (the #5801 failure)")]
    if trigger is None or trigger == "" or trigger == [] or trigger == {}:
        return [(1, 1, "the `on:` trigger is empty: GitHub would refuse or never run this workflow")]
    return _empty_expressions(text)


_EMPTY_EXPRESSION = re.compile(r"\$\{\{\s*\}\}")
_EMPTY_MESSAGE = ("an empty expression marker inside a value (a run script's comment counts): GitHub refuses the workflow "
                  "at dispatch ('workflow file issue'); the #5807 failure")


def _scalar_nodes(node):
    stack = [node]
    while stack:
        n = stack.pop()
        if isinstance(n, yaml.ScalarNode):
            yield n
        elif isinstance(n, yaml.SequenceNode):
            stack.extend(n.value)
        elif isinstance(n, yaml.MappingNode):
            for key_node, value_node in n.value:
                stack.append(key_node)
                stack.append(value_node)


def _empty_expressions(text):
    """t/1003 (#5807): an EMPTY expression marker inside a scalar VALUE (a run script's comment included) is refused by
    GitHub at dispatch while PyYAML parses the file fine. A marker in a real YAML comment (outside every value) is not part
    of any value and is ignored, as GitHub ignores it. A cheap, parse-aware complement to the pinned actionlint, so the
    pre-push hook (which does not run actionlint) catches this class too. Reported at the first line at or after the
    scalar's start that holds the marker."""
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    lines = text.splitlines()
    found = []
    for node in _scalar_nodes(root):
        if not _EMPTY_EXPRESSION.search(node.value):
            continue
        for number in range(node.start_mark.line, len(lines)):
            match = _EMPTY_EXPRESSION.search(lines[number])
            if match:
                found.append((number + 1, match.start() + 1, _EMPTY_MESSAGE))
                break
        else:
            found.append((node.start_mark.line + 1, 1, _EMPTY_MESSAGE))
    return found


def _workflow_files(root):
    found = []
    for pattern in ("*.yml", "*.yaml"):
        found.extend(glob.glob(os.path.join(root, ".github", "workflows", pattern)))
    return sorted(set(found))


def main(argv):
    args = list(argv)
    root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
    if "--root" in args:
        i = args.index("--root")
        if i + 1 >= len(args):
            sys.stderr.write("check-workflow-yaml: --root needs a directory\n")
            return 2
        root = os.path.abspath(args[i + 1])
        del args[i:i + 2]
    if any(a.startswith("-") for a in args):
        sys.stderr.write("check-workflow-yaml: unknown option %r (usage: see the file header)\n" % [a for a in args if a.startswith("-")][0])
        return 2
    files = args if args else _workflow_files(root)
    if not files:
        sys.stderr.write("check-workflow-yaml: no workflow files found under %s: a check that looks at nothing must not pass (t/1003).\n" % root)
        return 2
    failed = 0
    for path in files:
        shown = os.path.relpath(path, root).replace(os.sep, "/") if not args and os.path.isabs(path) else path.replace(os.sep, "/")
        for line, col, message in check_file(path):
            failed += 1
            where = "%s:%s:%s" % (shown, line, col) if line else shown
            sys.stdout.write("%s: error: %s\n" % (where, message))
            if line:  # a GitHub annotation, so the PR shows it on the file
                sys.stdout.write("::error file=%s,line=%d,col=%d::%s\n" % (shown, line, col, message))
            else:
                sys.stdout.write("::error file=%s::%s\n" % (shown, message))
    if failed:
        sys.stdout.write("check-workflow-yaml: %d problem(s) in %d file(s) checked. GitHub refuses a workflow that does not parse.\n" % (failed, len(files)))
        return 1
    sys.stdout.write("check-workflow-yaml: %d workflow file(s) parse and have a trigger.\n" % len(files))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
