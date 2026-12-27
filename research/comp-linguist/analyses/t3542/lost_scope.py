"""t/3542: per node, compare the wording before its first reflection change with its wording now.

Writes lost-scope.md: candidate nodes that lost scope, parents first. Candidates only: by the hand sample
about 6 in 10 scope flags are real. Nothing is restored. Read-only, no AI calls.
Usage: python -X utf8 lost_scope.py <data-root>
"""
import json
import pathlib
import sys

from checks import ITEM_KEPT_SIM, SCOPE_KEPT_MIN, items

HERE = pathlib.Path(__file__).parent
ROOT = pathlib.Path(sys.argv[1])


def main():
    from sentence_transformers import SentenceTransformer

    model = SentenceTransformer("all-MiniLM-L6-v2")
    embed = lambda texts: model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
    rows = [json.loads(line) for line in (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines()]
    checked = {c["row"]: c for c in map(json.loads, (HERE / "checked.jsonl").read_text(encoding="utf-8").splitlines())}
    revisions = [r for r in rows if r["kind"] == "past" and (r["prev_desc"] or "").strip()]

    now = {}
    for camp in ("accelerationist", "safetyist", "skeptic"):
        data = json.loads((ROOT / "taxonomy" / "Origin" / f"{camp}.json").read_text(encoding="utf-8"))
        for n in (data["nodes"] if isinstance(data, dict) else data):
            now[n["id"]] = n

    by_node = {}
    for r in sorted(revisions, key=lambda r: r["date"] or ""):
        by_node.setdefault(r["node_id"], []).append(r)

    out = []
    for node_id, revs in by_node.items():
        n = now[node_id]
        first, current = revs[0]["prev_desc"], n.get("description") or ""
        old_items, new_items = items(first, "Encompasses"), items(current, "Encompasses")
        kept = None
        if old_items and new_items:
            sims = embed(old_items) @ embed(new_items).T
            kept = sum(float(s.max()) >= ITEM_KEPT_SIM for s in sims) / len(old_items)
        sim = float((embed([first]) @ embed([current]).T)[0, 0])
        flagged_steps = sum(1 for r in revs if checked[r["row"]]["scope"]["flag"])
        out.append({
            "id": node_id, "children": len(n.get("children") or []), "changes": len(revs), "flagged_steps": flagged_steps,
            "kept": kept, "sim": sim, "first_label": revs[0]["prev_label"], "label": n.get("label"),
            # A "thematic pillar" (a grouping node with no Encompasses line) rewritten as one position: the item
            # comparison cannot see it, so it is listed by rule (found by hand in the sample: S003, S063).
            "candidate": (kept is not None and kept < SCOPE_KEPT_MIN) or (kept is None and sim < 0.6)
                         or ("thematic pillar" in first and "thematic pillar" not in current),
        })

    cands = [o for o in out if o["candidate"]]
    cands.sort(key=lambda o: (0 if o["children"] else 1, o["sim"]))
    lines = [
        "# t/3542: ideas whose wording may have lost scope through reflections (candidates)\n",
        f"{len(revisions)} reflection revisions on {len(by_node)} ideas. {len(cands)} ideas are listed: fewer than half of the "
        "'Encompasses' items they had before their first reflection change have a counterpart in today's text "
        "(or, where there was no such line, the two texts are far apart).",
        "By the hand sample, about 6 in 10 such flags are real, so this is a list to read, not a verdict. Nothing has been restored.\n",
        "| Idea | Children | Reflection changes | Old items kept | Label before | Label now |", "|---|---|---|---|---|---|",
    ]
    for o in cands:
        kept = "no list" if o["kept"] is None else f"{round(o['kept'] * 100)}%"
        lines.append(f"| {o['id']} | {o['children'] or ''} | {o['changes']} | {kept} | {o['first_label'] or ''} | {o['label'] or ''} |")
    (HERE / "lost-scope.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    parents = [o for o in cands if o["children"]]
    print(f"ideas revised {len(out)}, candidates {len(cands)}, of which parents {len(parents)} (of {sum(1 for o in out if o['children'])} revised parents)")
    for o in parents[:25]:
        print(f"  {o['id']:22} kids {o['children']:2} changes {o['changes']} kept {o['kept']} | {o['first_label']} -> {o['label']}")


if __name__ == "__main__":
    main()
