"""t/3555#35 point 2: the sheet of added entries from saved list-of-changes replies. No model call.

Usage: python -I -X utf8 adds.py <out dir> <calls dir> [<calls dir> ...]

Writes <out>/counts/sheet.json (one row per different node text and entry; no debate shown), third.json and
<out>/key.json (sheet id -> how many times the entry was added, and where).
"""
import json
import pathlib
import random
import re
import sys

SEED = 35553
out = pathlib.Path(sys.argv[1])
fold = lambda s: re.sub(r"\s+", " ", s).strip().rstrip(".").lower()
pairs = {}
for calls in map(pathlib.Path, sys.argv[2:]):
    for edit in json.loads((calls / "counts" / "edits.json").read_text(encoding="utf-8")):
        refused = sum(r["op"] == "add_entry" for r in edit["p1"]["refused"])
        added = []
        for op in edit["operations"]:
            if op["op"] != "add_entry":
                continue
            # The applier refuses only an entry already there word for word.
            if refused and re.search(r"(?<![\w-])" + re.escape(op["text"].strip().rstrip(".")) + r"(?=[,.;\n]|$)", edit["old_text"]):
                refused -= 1
                continue
            added.append(op["text"].strip())
        if refused:
            raise SystemExit(f"refused add_entry not matched in {calls.name} {edit['node_id']}")
        for text in added:
            pair = pairs.setdefault((edit["old_text"], fold(text)), {"node_text": edit["old_text"], "added_entry": text, "uses": []})
            pair["uses"].append(f"{calls.name}:{edit['debate']}:{edit['run']}:{edit['node_id']}")

rows = sorted(pairs.values(), key=lambda p: (p["node_text"], p["added_entry"]))
random.Random(SEED).shuffle(rows)
sheet = [{"id": f"A{n:03d}", "node_text": p["node_text"], "added_entry": p["added_entry"]} for n, p in enumerate(rows, 1)]
(out / "counts").mkdir(parents=True, exist_ok=True)
for path, value in ((out / "counts" / "sheet.json", sheet), (out / "counts" / "third.json", [r["id"] for r in sheet]),
                    (out / "key.json", {s["id"]: p["uses"] for s, p in zip(sheet, rows)})):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
print(f"{len(sheet)} different entries, {sum(len(p['uses']) for p in rows)} additions")
