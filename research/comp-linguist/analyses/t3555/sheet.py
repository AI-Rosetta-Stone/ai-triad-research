"""t/3555: the readers' sheet (arm, kind, strength and warnings hidden) and the third reader's sample.

Reads <calls>/counts/edits.jsonl (count.mts) and the saved debates. Writes <calls>/counts/:
  sheet.json    every edit, shuffled, as the readers see it
  key.json      sheet id -> the hidden fields. Readers never open it.
  third.json    the sheet ids the third reader gets, in the order of the calls (drawing rule: t/3555#13)

Usage: python -I -X utf8 sheet.py <calls dir> <data root>
"""
import json
import pathlib
import random
import sys

SEED = 35550
SAMPLE = 60

calls = pathlib.Path(sys.argv[1])
data = pathlib.Path(sys.argv[2])
rows = [json.loads(line) for line in (calls / "counts" / "edits.jsonl").read_text(encoding="utf-8").splitlines() if line]
# The rerun reads changed edits only (t/3555#20). Counts from before it have no flag and keep every row.
rows = [r for r in rows if not r.get("unchanged")]
# Sort key of t/3555#13 step 2.
rows.sort(key=lambda r: (r["debate"], r["arm"], r["run"], r["pover"], r["node_id"], r["position"]))

debates = {}


def debate(short):
    if short not in debates:
        [path] = [p for p in (data / "debates").glob(f"debate-{short}*.json") if len(p.name) == len("debate-.json") + 36]
        debates[short] = json.loads(path.read_text(encoding="utf-8"))
    return debates[short]


def claim(short, ref):
    """One cited claim and how it ended: its final strength and what attacked it."""
    d = debate(short)
    an = d["argument_network"]
    by_id = {n["id"]: n for n in an["nodes"]}
    node = by_id.get(ref)
    if node:
        attacks = [by_id[e["source"]]["text"] for e in an.get("edges", [])
                   if e.get("type") == "attacks" and e.get("target") == ref and e.get("source") in by_id]
        return {"id": ref, "text": node["text"], "final_strength": node.get("computed_strength"), "attacked_by": attacks}
    entry = next((t for t in d["transcript"] if t.get("id") == ref), None)
    if entry:
        return {"id": ref, "text": entry.get("content")}
    print(f"WARN {short}: cited {ref!r} is neither a claim nor a transcript entry")
    return {"id": ref, "text": None}


order = list(range(len(rows)))
random.Random(SEED).shuffle(order)
sheet, key, of_row = [], {}, {}
for n, i in enumerate(order, 1):
    r, sid = rows[i], f"R{n:03d}"
    of_row[i] = sid
    sheet.append({"id": sid, "debate_title": debate(r["debate"]).get("title"), "old_text": r["old_text"],
                  "new_text": r["new_text"], "claims_cited": [claim(r["debate"], c) for c in r["evidence_entries"]]})
    key[sid] = {k: r[k] for k in ("debate", "arm", "run", "pover", "position", "node_id", "kind", "strength", "advice",
                                  "loses_most_scope", "direction")}

# Third reader, t/3555#13. A new generator: the draw depends on the seed and the sorted rows only.
rng = random.Random(SEED)
general = [i for i, r in enumerate(rows) if r["arm"] == "scoped" and r["kind"] == "more_general"]
if len(general) > SAMPLE:
    general = rng.sample(general, SAMPLE)
rest = {arm: [i for i, r in enumerate(rows) if r["arm"] == arm and r["run"] == 1 and i not in set(general)]
        for arm in ("classic", "scoped")}
room = SAMPLE - len(general)
want = {"classic": room - room // 2, "scoped": room // 2}
for arm, other in (("classic", "scoped"), ("scoped", "classic")):
    short = want[arm] - len(rest[arm])
    if short > 0:
        want[arm], want[other] = len(rest[arm]), want[other] + short
picked = {arm: rng.sample(rest[arm], min(want[arm], len(rest[arm]))) for arm in ("classic", "scoped")}
# Alternate old and new, so a run cut short by the cap keeps the halves even.
alternating = []
for k in range(max(len(v) for v in picked.values())):
    alternating += [picked[arm][k] for arm in ("classic", "scoped") if k < len(picked[arm])]
third = [of_row[i] for i in general + alternating]

out = calls / "counts"
for name, value in (("sheet.json", sheet), ("key.json", key), ("third.json", third)):
    (out / name).write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
print(f"{len(sheet)} edits on the sheet; third reader: {len(third)} "
      f"({len(general)} 'more general', {len(picked['classic'])} old, {len(picked['scoped'])} new)")
