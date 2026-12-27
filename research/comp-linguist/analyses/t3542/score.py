"""t/3542: join the hand judgements (made with flags hidden) to the checks. Usage: python -I -X utf8 score.py"""
import csv, json, pathlib
HERE = pathlib.Path(__file__).parent
key = json.loads((HERE / "sample-key.json").read_text(encoding="utf-8"))
rows = {r["row"]: r for r in map(json.loads, (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines())}
chk = {c["row"]: c for c in map(json.loads, (HERE / "checked.jsonl").read_text(encoding="utf-8").splitlines())}
J = [j for j in csv.DictReader(open(HERE / "judgments.tsv", encoding="utf-8"), delimiter="\t") if j["harm"] != "-"]
print("judged revisions:", len(J), "| creations skipped:", len(key) - len(J), "| judged harmful:", sum(j["harm"] == "Y" for j in J))

def table(name, flag_of, truth_of):
    tp = fp = fn = tn = 0
    for j in J:
        f, t = flag_of(chk[key[j["id"]]]), truth_of(j)
        if f is None or t is None: continue
        if f and t: tp += 1
        elif f and not t: fp += 1
        elif t: fn += 1
        else: tn += 1
    n = tp + fp + fn + tn
    prec = f"{tp}/{tp+fp}" if tp + fp else "n/a"
    rec = f"{tp}/{tp+fn}" if tp + fn else "n/a"
    print(f"{name:34} n={n:2} flagged={tp+fp:2} right when flagged {prec:6} found of real {rec:6} (tp {tp} fp {fp} fn {fn} tn {tn})")

yn = lambda k: (lambda j: None if j[k] == "-" else j[k] == "Y")
print("-- each check against the matching judgement")
table("subject words vs 'names subject'", lambda c: c["subject"]["flag"], yn("subj"))
table("lost scope vs 'scope lost'", lambda c: c["scope"]["flag"], yn("scope"))
table("parent vs 'children covered worse'", lambda c: c["parent"]["flag"], yn("parent"))
print("-- each check against 'harmful'")
for name in ("subject", "scope", "parent", "outcome"):
    table(name, lambda c, n=name: c[n]["flag"], yn("harm"))
def any_text(c):
    fl = [c[k]["flag"] for k in ("subject", "scope", "parent")]
    return any(f for f in fl if f) if any(f is not None for f in fl) else None
table("subject or scope or parent", any_text, yn("harm"))
table("desc similarity < 0.70", lambda c: c["desc_sim"] < 0.70, yn("harm"))
table("desc similarity < 0.60", lambda c: c["desc_sim"] < 0.60, yn("harm"))
def scope_or_sim(c):
    return bool(c["scope"]["flag"]) or c["desc_sim"] < 0.60
table("scope or similarity < 0.60", scope_or_sim, yn("harm"))
miss = [(j["id"], rows[key[j["id"]]]["node_id"], chk[key[j["id"]]]) for j in J if j["harm"] == "Y" and not any_text(chk[key[j["id"]]])]
for m in miss: print("MISSED", m[0], m[1], {k: m[2][k] for k in ("subject", "scope", "parent", "desc_sim")})
