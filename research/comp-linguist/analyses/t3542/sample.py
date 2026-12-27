"""t/3542: draw the hand-reading sample and write it WITHOUT the checks' results.

30 past changes that some text check flagged, 30 that none flagged (debate saved, so the topic is known),
plus every remaining change to a node with children. Order is shuffled; the sheet shows no flag.
Usage: python -I -X utf8 sample.py
"""
import json
import pathlib
import random

HERE = pathlib.Path(__file__).parent
rows = {r["row"]: r for r in map(json.loads, (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines())}
checked = {c["row"]: c for c in map(json.loads, (HERE / "checked.jsonl").read_text(encoding="utf-8").splitlines())}

rng = random.Random(3542)
past = [i for i, r in rows.items() if r["kind"] == "past" and r["debate_found"]]
flagged = [i for i in past if any(checked[i][c]["flag"] for c in ("subject", "scope", "parent"))]
clean = [i for i in past if i not in set(flagged)]
picked = set(rng.sample(flagged, 30)) | set(rng.sample(clean, 30))
picked |= {i for i in past if rows[i]["children"]}
order = sorted(picked)
rng.shuffle(order)

lines = ["# t/3542 hand sample (flags hidden)\n"]
for n, i in enumerate(order, 1):
    r = rows[i]
    lines.append(f"## S{n:03d}  [{r['node_id']}]  {r['date']}")
    lines.append(f"DEBATE TOPIC: {r['topic']}")
    if r["children"]:
        lines.append(f"CHILDREN ({len(r['children'])}): " + " | ".join(r["children"][:12]))
    lines.append(f"OLD: {r['prev_label']}\n{r['prev_desc']}")
    lines.append(f"NEW: {r['new_label']}\n{r['new_desc']}\n")
(HERE / "sample.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")
(HERE / "sample-key.json").write_text(json.dumps({f"S{n:03d}": i for n, i in enumerate(order, 1)}), encoding="utf-8")
print(len(order), "items;", sum(1 for i in order if rows[i]["children"]), "with children")
