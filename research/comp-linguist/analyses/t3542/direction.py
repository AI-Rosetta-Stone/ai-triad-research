"""t/3542: which way did each past reflection rewrite move the idea's scope? Read-only, no AI calls.

For each rewrite with an 'Encompasses:' line before and after, match old and new items by embedding
similarity (same model and ITEM_KEPT_SIM as checks.py) and count old items lost and new items added.

  same      nothing lost, nothing added
  widened   nothing lost, something added
  narrowed  something lost, nothing added
  shifted   something lost and something added (one subject replaced by another)

All thresholds STIPULATED. Usage: python -X utf8 direction.py
"""
import collections
import csv
import json
import pathlib

from checks import ITEM_KEPT_SIM, items, load

HERE = pathlib.Path(__file__).parent


def main():
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer("all-MiniLM-L6-v2")
    rows = [r for r in load() if r.get("kind") == "past"]
    key = json.loads((HERE / "sample-key.json").read_text(encoding="utf-8"))
    judged = {j["id"]: j for j in csv.DictReader(open(HERE / "judgments.tsv", encoding="utf-8"), delimiter="\t")}
    # sample-key maps a sample id to its row; accept either {id: row} or {id: {"row": n}}
    row_harm = {}
    for sid, v in (key.items() if isinstance(key, dict) else []):
        row = v["row"] if isinstance(v, dict) else v
        if sid in judged:
            row_harm[row] = judged[sid]

    counts = collections.Counter()
    by_harm = collections.defaultdict(collections.Counter)
    excl_dropped = collections.Counter()
    out = []
    for r in rows:
        o, n = items(r["prev_desc"], "Encompasses"), items(r["new_desc"], "Encompasses")
        if not o or not n:
            counts["cannot compare"] += 1
            continue
        sims = model.encode(o, normalize_embeddings=True, show_progress_bar=False) @ model.encode(
            n, normalize_embeddings=True, show_progress_bar=False).T
        lost = int((sims.max(axis=1) < ITEM_KEPT_SIM).sum())
        added = int((sims.max(axis=0) < ITEM_KEPT_SIM).sum())
        kind = ("same" if not lost and not added else "widened" if not lost else "narrowed" if not added else "shifted")
        counts[kind] += 1
        oe, ne = items(r["prev_desc"], "Excludes"), items(r["new_desc"], "Excludes")
        if oe and ne:
            es = model.encode(oe, normalize_embeddings=True, show_progress_bar=False) @ model.encode(
                ne, normalize_embeddings=True, show_progress_bar=False).T
            if int((es.max(axis=1) < ITEM_KEPT_SIM).sum()):
                excl_dropped[kind] += 1
        j = row_harm.get(r["row"])
        if j:
            by_harm[kind][j["harm"]] += 1
        out.append({"row": r["row"], "node_id": r["node_id"], "date": r["date"], "kind": kind, "lost": lost,
                    "added": added, "old_items": len(o), "new_items": len(n)})
    print("past rewrites:", len(rows))
    for k in ("same", "widened", "narrowed", "shifted", "cannot compare"):
        print(f"  {k}: {counts[k]}  (an exclusion dropped: {excl_dropped[k]})  hand-judged harmful Y/N/-: "
              f"{by_harm[k]['Y']}/{by_harm[k]['N']}/{by_harm[k]['-']}")
    with open(HERE / "direction.jsonl", "w", encoding="utf-8", newline="\n") as fh:
        for x in out:
            fh.write(json.dumps(x) + "\n")
    wid = [x for x in out if x["kind"] == "widened"][:12]
    print("examples of widened:", [(x["node_id"], x["date"], x["added"]) for x in wid])


if __name__ == "__main__":
    main()
