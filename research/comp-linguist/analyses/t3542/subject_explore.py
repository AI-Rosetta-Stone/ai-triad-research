"""t/3542#4 exploratory (same 72-rewrite sample, optimistic): top-N subject words per debate, and combinations with
the lost-scope check. Usage: python -I -X utf8 subject_explore.py <data-root>"""
import csv, json, math, pathlib, sys
import subject_debate as sd

HERE = pathlib.Path(__file__).parent
rows = {r["row"]: r for r in map(json.loads, (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines())}
chk = {c["row"]: c for c in map(json.loads, (HERE / "checked.jsonl").read_text(encoding="utf-8").splitlines())}
fixed = {c["row"]: c for c in map(json.loads, (HERE / "subject-debate.jsonl").read_text(encoding="utf-8").splitlines())}
key = json.loads((HERE / "sample-key.json").read_text(encoding="utf-8"))
J = [j for j in csv.DictReader(open(HERE / "judgments.tsv", encoding="utf-8"), delimiter="\t") if j["harm"] != "-"]
per_node, df = sd.taxonomy_words()
N = len(per_node)

def top_words(debate_id, n, cache={}):
    k = (debate_id, n)
    if k not in cache:
        c = sd.debate_counts(debate_id)
        cache[k] = None if c is None else {w for w, _ in sorted(
            c.items(), key=lambda kv: -kv[1] * math.log(N / (1 + df[kv[0]])))[:n]}
    return cache[k]

def top_flag(n, k):
    def f(row):
        r = rows[row]; top = top_words(r["debate_id"], n)
        if top is None: return None
        old = set(sd.tokens(f"{r['prev_label'] or ''}\n{r['prev_desc'] or ''}"))
        new = set(sd.tokens(f"{r['new_label'] or ''}\n{r['new_desc'] or ''}"))
        return len((new - old) & top) >= k
    return f

def score(label, flag, truth):
    tp = fp = fn = tn = 0
    for j in J:
        f = flag(key[j["id"]])
        if f is None or j[truth] == "-": continue
        t = j[truth] == "Y"
        tp += f and t; fp += f and not t; fn += (not f) and t; tn += (not f) and (not t)
    print(f"{label:46} vs {truth:5} flagged {tp+fp:2}  right {tp}/{tp+fp}  found {tp}/{tp+fn}  (n {tp+fp+fn+tn})")

for n in (10, 20, 40):
    for k in (1, 2, 3):
        score(f"top {n} debate words, gains >= {k}", top_flag(n, k), "subj")
scope = lambda row: chk[row]["scope"]["flag"]
whole = lambda row: fixed[row]["flag"]
score("lost scope alone", scope, "harm")
score("whole-debate words alone", whole, "harm")
score("lost scope AND whole-debate words", lambda r: None if scope(r) is None or whole(r) is None else scope(r) and whole(r), "harm")
t20 = top_flag(20, 2)
score("lost scope AND top-20 words (2+)", lambda r: None if scope(r) is None or t20(r) is None else scope(r) and t20(r), "harm")
score("top-20 words (2+) alone", t20, "harm")
