"""t/3542: exploratory threshold sweep on the 72 judged revisions (same sample, so optimistic). Usage: python -I -X utf8 sweep.py"""
import csv, json, pathlib
HERE = pathlib.Path(__file__).parent
key = json.loads((HERE / "sample-key.json").read_text(encoding="utf-8"))
chk = {c["row"]: c for c in map(json.loads, (HERE / "checked.jsonl").read_text(encoding="utf-8").splitlines())}
J = [j for j in csv.DictReader(open(HERE / "judgments.tsv", encoding="utf-8"), delimiter="\t") if j["harm"] != "-"]
def run(name, rule):
    tp = fp = fn = 0
    for j in J:
        c = chk[key[j["id"]]]; f = rule(c); t = j["harm"] == "Y"
        tp += f and t; fp += f and not t; fn += (not f) and t
    print(f"{name:52} flagged {tp+fp:2}, right {tp}/{tp+fp}, found {tp}/{tp+fn}")
frac = lambda c: (c["scope"]["kept"] / c["scope"]["of"]) if c["scope"]["flag"] is not None else 1.0
nsub = lambda c: len(c["subject"].get("added", []))
run("scope: no old item kept", lambda c: frac(c) == 0)
run("scope: at most a quarter kept", lambda c: frac(c) <= 0.25)
run("scope: under half kept (as run)", lambda c: frac(c) < 0.5)
run("under half kept AND similarity < 0.75", lambda c: frac(c) < 0.5 and c["desc_sim"] < 0.75)
run("under half kept AND similarity < 0.80", lambda c: frac(c) < 0.5 and c["desc_sim"] < 0.80)
run("under half kept AND (sim < 0.75 OR 1+ subject word)", lambda c: frac(c) < 0.5 and (c["desc_sim"] < 0.75 or nsub(c) >= 1))
run("subject: 1+ new topic word", lambda c: nsub(c) >= 1)
run("subject: 2+ new topic words (as run)", lambda c: nsub(c) >= 2)
