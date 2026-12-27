"""t/3542#4: subject-words check with the words taken from the whole debate. Read-only, no AI calls.

A word is a "subject word" of a debate when it is common in that debate's statements and rare in the rest of
the taxonomy. A revision is flagged when its new label+description gains such words that the old text lacked.
Reflection entries are left out of the debate text (they contain the proposed wording itself), and the revised
node's own text is left out of the taxonomy counts (today's text already holds the words being tested).
The thresholds are STIPULATED; the first setting printed was fixed before scoring, the grid after it is exploratory.

Usage: python -I -X utf8 subject_debate.py <data-root>
"""
import collections
import csv
import json
import pathlib
import re
import sys

from checks import STOP, stem

HERE = pathlib.Path(__file__).parent
ROOT = pathlib.Path(sys.argv[1])
CAMPS = ("accelerationist", "safetyist", "skeptic")

MIN_IN_DEBATE = 5      # stipulated: the word occurs at least this often in the debate's statements
MAX_TAXONOMY_SHARE = 0.01  # stipulated: and in at most this share of the other taxonomy nodes
MIN_WORDS = 2          # stipulated: this many such words gained flags the revision


def tokens(text):
    return [stem(w) for w in re.findall(r"[a-z][a-z-]{2,}", (text or "").lower()) if w not in STOP]


def debate_counts(debate_id, cache={}):
    if debate_id not in cache:
        path = ROOT / "debates" / f"debate-{debate_id}.json"
        if not path.exists():
            cache[debate_id] = None
        else:
            d = json.loads(path.read_text(encoding="utf-8"))
            topic = d.get("topic") or {}
            parts = [json.dumps(topic) if isinstance(topic, dict) else str(topic)]
            parts += [str(e.get("content") or "") for e in d.get("transcript", []) if e.get("type") != "reflection"]
            cache[debate_id] = collections.Counter(tokens("\n".join(parts)))
    return cache[debate_id]


def taxonomy_words():
    per_node = {}
    for camp in CAMPS:
        data = json.loads((ROOT / "taxonomy" / "Origin" / f"{camp}.json").read_text(encoding="utf-8"))
        for n in data["nodes"]:
            per_node[n["id"]] = set(tokens(f"{n.get('label') or ''}\n{n.get('description') or ''}"))
    df = collections.Counter(w for ws in per_node.values() for w in ws)
    return per_node, df


def main():
    rows = [json.loads(line) for line in (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines()]
    per_node, df = taxonomy_words()
    n_nodes = len(per_node)

    def gained(r, min_in_debate, max_share):
        counts = debate_counts(r["debate_id"])
        if counts is None or not r.get("prev_desc"):
            return None
        old = set(tokens(f"{r['prev_label'] or ''}\n{r['prev_desc'] or ''}"))
        new = set(tokens(f"{r['new_label'] or ''}\n{r['new_desc'] or ''}"))
        own = per_node.get(r["node_id"], set())
        return sorted(w for w in new - old
                      if counts[w] >= min_in_debate and (df[w] - (w in own)) / (n_nodes - 1) <= max_share)

    key = json.loads((HERE / "sample-key.json").read_text(encoding="utf-8"))
    judged = [j for j in csv.DictReader(open(HERE / "judgments.tsv", encoding="utf-8"), delimiter="\t") if j["harm"] != "-"]
    by_row = {r["row"]: r for r in rows}

    def score(label, a, b, k, truth):
        tp = fp = fn = tn = 0
        for j in judged:
            g = gained(by_row[key[j["id"]]], a, b)
            if g is None or j[truth] == "-":
                continue
            f, t = len(g) >= k, j[truth] == "Y"
            tp += f and t; fp += f and not t; fn += (not f) and t; tn += (not f) and (not t)
        print(f"{label:44} vs {truth:5} flagged {tp+fp:2}  right {tp}/{tp+fp}  found {tp}/{tp+fn}  (n {tp+fp+fn+tn})")

    for kind in ("past", "proposed"):
        sub = [r for r in rows if r["kind"] == kind and r.get("prev_desc")]
        res = [gained(r, MIN_IN_DEBATE, MAX_TAXONOMY_SHARE) for r in sub]
        ran = [g for g in res if g is not None]
        print(f"{kind}: revisions {len(sub)}, ran on {len(ran)}, flagged {sum(len(g) >= MIN_WORDS for g in ran)}")
    print("-- fixed setting (chosen before scoring)")
    for truth in ("subj", "harm"):
        score(f"debate>={MIN_IN_DEBATE}, taxonomy<={MAX_TAXONOMY_SHARE:.0%}, words>={MIN_WORDS}", MIN_IN_DEBATE, MAX_TAXONOMY_SHARE, MIN_WORDS, truth)
    print("-- exploratory grid (same sample, optimistic)")
    for a in (3, 5, 10):
        for b in (0.005, 0.01, 0.03):
            for k in (1, 2, 3):
                score(f"debate>={a}, taxonomy<={b:.1%}, words>={k}", a, b, k, "subj")
    with open(HERE / "subject-debate.jsonl", "w", encoding="utf-8", newline="\n") as fh:
        for r in rows:
            g = gained(r, MIN_IN_DEBATE, MAX_TAXONOMY_SHARE)
            fh.write(json.dumps({"row": r["row"], "node_id": r["node_id"], "kind": r["kind"],
                                 "flag": None if g is None else len(g) >= MIN_WORDS, "gained": g}) + "\n")
    for r in rows:
        if r["kind"] == "proposed" and r["node_id"] == "saf-intentions-161":
            print("saf-intentions-161 proposed gains:", gained(r, MIN_IN_DEBATE, MAX_TAXONOMY_SHARE))


if __name__ == "__main__":
    main()
