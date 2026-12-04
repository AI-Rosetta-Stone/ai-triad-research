# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
# Reads Python source (bytes, so the file own encoding declaration and non-ASCII text survive -I on Windows) on stdin; prints a JSON array of function extents: [{"name": qualname, "startLine": n, "endLine": n}].
# Run as `python -I py-extents.py`. Exit 2 with the SyntaxError on stderr when the source does not parse.
import ast
import json
import sys


def walk(node, prefix, out):
    for child in ast.iter_child_nodes(node):
        if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
            name = prefix + child.name
            start = min([child.lineno] + [d.lineno for d in child.decorator_list])
            out.append({"name": name, "startLine": start, "endLine": child.end_lineno})
            walk(child, name + ".", out)
        elif isinstance(child, ast.ClassDef):
            walk(child, prefix + child.name + ".", out)
        else:
            walk(child, prefix, out)


try:
    tree = ast.parse(sys.stdin.buffer.read())
except SyntaxError as e:
    sys.stderr.write("SyntaxError: %s (line %s)\n" % (e.msg, e.lineno))
    sys.exit(2)
rows = []
walk(tree, "", rows)
rows.sort(key=lambda r: (r["startLine"], r["endLine"], r["name"]))
sys.stdout.write(json.dumps(rows))
