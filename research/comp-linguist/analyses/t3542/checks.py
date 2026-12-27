"""t/3542: four checks on a reflection's revision of a node. Read-only analysis, no AI calls.

Reads changes.jsonl (build.py), writes checked.jsonl with one result per check and the numbers behind it.
Every threshold here is STIPULATED (no evidence yet); the hand sample in sample.py is what tests them.

Embeddings: all-MiniLM-L6-v2 run locally (the project's own embedding model).
Usage: python -X utf8 checks.py
"""
import json
import pathlib
import re

HERE = pathlib.Path(__file__).parent

# ── thresholds (stipulated) ──────────────────────────────────────────────
SUBJECT_MIN_WORDS = 2      # new subject words needed to flag
ITEM_KEPT_SIM = 0.55       # an old Encompasses item is "kept" if some new item is this similar
SCOPE_KEPT_MIN = 0.5       # flag when fewer than this share of old items are kept
WEAKENED_BELOW = 0.5       # an attacked claim counts as weakened below this computed strength
CHILD_COVER_DROP = 0.05    # flag when mean similarity to the children falls by more than this

STOP = set("""a an and are as at be been being but by can could do does for from had has have how if in into is it its
may might more most must no not of on or our should so some such than that the their them then there these they this
those to under until up was were what when where which who whom why will with within without would about above after
against all also any because before between both during each few further here once only other out over same too very
ai artificial intelligence show shown evidence measured scale independent would""".split())


def stem(w):
    for suf in ("ization", "isation", "ations", "ation", "ments", "ment", "ings", "ing", "ies", "ed", "es", "s"):
        if w.endswith(suf) and len(w) - len(suf) >= 4:
            return w[: -len(suf)]
    return w


def words(text):
    return {stem(w) for w in re.findall(r"[a-z][a-z-]{2,}", (text or "").lower()) if w not in STOP}


def items(desc, section):
    """The comma-separated items of an 'Encompasses:' or 'Excludes:' line."""
    m = re.search(section + r":\s*(.+?)(?:\n|Excludes:|$)", desc or "", re.S | re.I)
    if not m:
        return []
    return [x.strip(" .") for x in re.split(r",\s*(?:and\s+)?|;\s*", m.group(1)) if x.strip(" .")]


def load():
    return [json.loads(line) for line in (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines()]


def main():
    from sentence_transformers import SentenceTransformer
    import numpy as np

    model = SentenceTransformer("all-MiniLM-L6-v2")
    rows = load()

    def embed(texts):
        return model.encode(texts, normalize_embeddings=True, show_progress_bar=False) if texts else np.zeros((0, 384))

    out = []
    for r in rows:
        old = f"{r['prev_label'] or ''}\n{r['prev_desc'] or ''}"
        new = f"{r['new_label'] or ''}\n{r['new_desc'] or ''}"
        res = {"row": r["row"]}

        # 1. Subject words: words of the debate's own topic text that the new text has and the old lacks.
        if r.get("topic"):
            added = sorted((words(new) - words(old)) & words(r["topic"]))
            res["subject"] = {"flag": len(added) >= SUBJECT_MIN_WORDS, "added": added}
        else:
            res["subject"] = {"flag": None, "why": "debate not saved"}

        # 2. Lost scope: share of old Encompasses items with a counterpart among the new ones.
        old_items, new_items = items(r["prev_desc"], "Encompasses"), items(r["new_desc"], "Encompasses")
        if old_items and new_items:
            sims = embed(old_items) @ embed(new_items).T
            kept = [float(s.max()) >= ITEM_KEPT_SIM for s in sims]
            res["scope"] = {"flag": sum(kept) / len(kept) < SCOPE_KEPT_MIN, "kept": sum(kept), "of": len(kept)}
        else:
            res["scope"] = {"flag": None, "why": "no Encompasses line to compare"}
        d_old, d_new = embed([r["prev_desc"] or ""]), embed([r["new_desc"] or ""])
        res["desc_sim"] = round(float((d_old @ d_new.T)[0, 0]), 3)

        # 3. Outcome: was any cited claim that names the node attacked and left weak?
        claims = r.get("claims")
        if claims is None:
            res["outcome"] = {"flag": None, "why": "no saved evidence for this edit"}
        else:
            naming = [c for c in claims if c.get("resolved") and c.get("names_node")]
            weakened = [c["id"] for c in naming if c["attacked"] and (c.get("computed") if c.get("computed") is not None else 1) < WEAKENED_BELOW]
            res["outcome"] = {
                "flag": len(weakened) == 0, "weakened": weakened, "naming": len(naming), "cited": len(claims),
                "attacked": sum(1 for c in naming if c["attacked"]),
                "turn_level_refs": sum(1 for c in naming if c.get("refs_shared_with_turn")),
            }

        # 4. Parent: does the new text sit further from the node's children than the old text did?
        kids = [k for k in (r.get("children") or []) if k]
        if kids:
            k = embed(kids)
            before, after = float((k @ d_old.T).mean()), float((k @ d_new.T).mean())
            res["parent"] = {"flag": before - after > CHILD_COVER_DROP, "before": round(before, 3), "after": round(after, 3), "children": len(kids)}
        else:
            res["parent"] = {"flag": None, "why": "no children"}
        out.append(res)

    with open(HERE / "checked.jsonl", "w", encoding="utf-8", newline="\n") as fh:
        for res in out:
            fh.write(json.dumps(res) + "\n")

    by_row = {r["row"]: r for r in rows}
    for kind in ("past", "proposed"):
        sub = [x for x in out if by_row[x["row"]]["kind"] == kind]
        print(f"== {kind}: {len(sub)}")
        for check in ("subject", "scope", "outcome", "parent"):
            ran = [x for x in sub if x[check]["flag"] is not None]
            print(f"  {check:8} ran on {len(ran):3}, flagged {sum(x[check]['flag'] for x in ran):3}")
        any_flag = sum(1 for x in sub if any(x[c]["flag"] for c in ("subject", "scope", "parent")))
        print(f"  subject, scope or parent flagged: {any_flag}")
    cited = [c for r in rows for c in (r.get("claims") or []) if c.get("resolved") and c.get("names_node")]
    print(f"cited claims naming the node: {len(cited)}; with a reference list shared by another claim of the same turn: "
          f"{sum(1 for c in cited if c.get('refs_shared_with_turn'))}")


if __name__ == "__main__":
    main()
