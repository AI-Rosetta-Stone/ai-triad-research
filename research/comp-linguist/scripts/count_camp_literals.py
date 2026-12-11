"""Counting-mode count of AI camp literals in the Python under research/comp-linguist/scripts and tools (t/1977).

Counts, per file: the camp names (accelerationist, safetyist, skeptic, also plurals), the id prefixes used as camp
identifiers ('acc', 'saf', 'skp' as a whole string literal or as the start of a node id like acc-beliefs-012), and the
per-camp taxonomy file names (accelerationist.json etc.), each occurrence counted once, under 'file' and not also under 'name'.
Three kinds of occurrence are kept apart: CODE (inside a non-docstring string literal or an identifier the code reads),
DOCSTRING, COMMENT. Only CODE counts toward the baseline total; the others are reported so the reader can see prose.
Tests and fixtures are excluded (test_*, *_test.py, fixtures/). This script is excluded from its own count.

Counting mode (same rule as the TS and PowerShell counts): it reports and NEVER fails a build; the count may only go
down. Exit code is always 0. --write rewrites the baseline file; without it the script prints a comparison.

Usage: python count_camp_literals.py [--write] [--root <dir>]   (default root: the research/comp-linguist directory)
"""
import ast, io, json, os, re, sys, tokenize

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
BASELINE = os.path.join(ROOT, "docs", "camp-literal-baseline.json")
DIRS = ("scripts", "tools")
SELF = "count_camp_literals.py"

NAME = re.compile(r"\b(accelerationist|safetyist|skeptic)s?\b(?!\.json)", re.I)  # file names are counted once, under FILE
FILE = re.compile(r"\b(accelerationist|safetyist|skeptic)\.json\b", re.I)
PREFIX_WHOLE = re.compile(r"^(acc|saf|skp)$")
PREFIX_ID = re.compile(r"\b(acc|saf|skp)-(?:beliefs|desires|intentions|\d|\{|\*|%)", re.I)

def excluded(rel):
    b = os.path.basename(rel)
    p = rel.replace("\\", "/")
    return (b == SELF or b.startswith("test_") or b.endswith("_test.py") or b.startswith("conftest")
            or "/fixtures/" in "/" + p or "/__pycache__/" in p)

def hits(text):
    return {"name": len(NAME.findall(text)), "file": len(FILE.findall(text)),
            "prefix": len(PREFIX_ID.findall(text)) + (1 if PREFIX_WHOLE.match(text.strip()) else 0)}

def add(a, b):
    for k in b: a[k] = a.get(k, 0) + b[k]

def count_file(path):
    src = open(path, encoding="utf-8", errors="replace").read()
    out = {"code": {}, "docstring": {}, "comment": {}}
    try:
        tree = ast.parse(src)
    except SyntaxError as e:
        return None, f"SyntaxError {e.msg} line {e.lineno}"
    doc_nodes = set()
    for n in ast.walk(tree):
        if isinstance(n, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and n.body:
            f = n.body[0]
            if isinstance(f, ast.Expr) and isinstance(f.value, ast.Constant) and isinstance(f.value.value, str):
                doc_nodes.add(id(f.value))
    for n in ast.walk(tree):
        if isinstance(n, ast.Constant) and isinstance(n.value, str):
            add(out["docstring" if id(n) in doc_nodes else "code"], hits(n.value))
        elif isinstance(n, ast.Name) or isinstance(n, ast.Attribute) or isinstance(n, ast.arg):
            ident = n.id if isinstance(n, ast.Name) else (n.attr if isinstance(n, ast.Attribute) else n.arg)
            add(out["code"], {"name": len(NAME.findall(ident)), "file": 0, "prefix": 0})
    try:
        for t in tokenize.generate_tokens(io.StringIO(src).readline):
            if t.type == tokenize.COMMENT: add(out["comment"], hits(t.string))
    except tokenize.TokenError: pass
    return out, None

def run():
    files, errors = {}, []
    for d in DIRS:
        for dp, dn, fn in os.walk(os.path.join(ROOT, d)):
            for f in fn:
                if not f.endswith(".py"): continue
                full = os.path.join(dp, f); rel = os.path.relpath(full, ROOT).replace("\\", "/")
                if excluded(rel): continue
                r, err = count_file(full)
                if err: errors.append((rel, err)); continue
                tot = {k: sum(v.values()) for k, v in r.items()}
                if sum(tot.values()):
                    files[rel] = {"code": tot["code"], "docstring": tot["docstring"], "comment": tot["comment"],
                                  "code_by_kind": {k: v for k, v in r["code"].items() if v}}
    total = sum(v["code"] for v in files.values())
    return {"_doc": "t/1977 camp-literal baseline, counting mode: reports, never fails a build, the code count may only go down. "
                    "'code' = occurrences in non-docstring string literals and identifiers; docstring/comment are prose, reported not counted.",
            "scope": list(DIRS), "total_code": total,
            "total_docstring": sum(v["docstring"] for v in files.values()),
            "total_comment": sum(v["comment"] for v in files.values()),
            "files": dict(sorted(files.items()))}, errors

def main():
    cur, errors = run()
    for rel, err in errors: print(f"WARN could not parse {rel}: {err}")
    if "--write" in sys.argv:
        with open(BASELINE, "w", encoding="utf-8", newline="\n") as f: f.write(json.dumps(cur, indent=2) + "\n")
        print(f"baseline written: total_code={cur['total_code']} in {len(cur['files'])} files")
        return
    if os.path.exists(BASELINE):
        base = json.load(open(BASELINE, encoding="utf-8"))
        print(f"camp literals (code): {cur['total_code']} (baseline {base['total_code']}); " +
              ("UP: the count may only go down (counting mode, not failing)" if cur["total_code"] > base["total_code"] else "ok"))
        for rel, v in cur["files"].items():
            b = base["files"].get(rel, {}).get("code", 0)
            if v["code"] > b: print(f"  UP {rel}: {v['code']} (baseline {b})")
    else:
        print(f"camp literals (code): {cur['total_code']} (no baseline file)")

if __name__ == "__main__":
    main()
    sys.exit(0)
