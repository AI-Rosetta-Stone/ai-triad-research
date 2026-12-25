"""t/3416: how saved debates' claim strengths were set by automatic fact checks. No AI calls.

python -I -X utf8 count.py <debates dir>
"""
import collections, glob, json, os, sys

C = collections.Counter
debates = C()
checks, verdicts, months, models = C(), C(), C(), C()
nodes, fc_nodes, per_debate = C(), C(), []
seen = set()
for f in sorted(glob.glob(os.path.join(sys.argv[1], "**", "*.json"), recursive=True)):
    if "_attempts" in f or f.endswith("-partial.json"):
        continue
    try:
        with open(f, encoding="utf-8-sig") as fh:
            d = json.load(fh)
    except (ValueError, OSError) as e:
        print(f"WARN unreadable {f}: {e}", file=sys.stderr)
        continue
    if not isinstance(d, dict) or not isinstance(d.get("transcript"), list) or d.get("id") in seen:
        continue
    seen.add(d.get("id"))
    an = d.get("argument_network") or {}
    ns = [n for n in (an.get("nodes") or []) if isinstance(n, dict)]
    debates["all"] += 1
    debates["with claim network"] += bool(ns)
    searched = {}
    for e in d["transcript"]:
        m = e.get("metadata") or {} if isinstance(e, dict) else {}
        if isinstance(e, dict) and e.get("type") == "fact-check" and m.get("source") == "auto":
            # The field dates from 07-09 (b54338d73): a missing value is unknown, not "no search".
            s = None if m.get("web_search_used") is None else bool(m["web_search_used"])
            searched[m.get("claim_id")] = s
            label = {True: "searched", False: "no search", None: "not recorded"}[s]
            checks[label] += 1
            checks[label + " pending"] += m.get("verdict") == "pending"
            if m.get("verdict") != "pending":
                verdicts[(label, m.get("verdict"))] += 1
    hit = 0
    for n in ns:
        nodes["all"] += 1
        nodes["with scoring_method " + str(n.get("scoring_method"))] += 1
        ev = bool((n.get("evidence_graph") or {}).get("evidence_items") if isinstance(n.get("evidence_graph"), dict)
                  else n.get("evidence_graph"))
        nodes["with evidence_graph"] += ev
        if n.get("scoring_method") == "fact_check":
            kind = "no transcript entry (manual or other)"
            if n.get("id") in searched:
                kind = {True: "searched", False: "no search", None: "not recorded"}[searched[n.get("id")]]
            fc_nodes[kind] += 1
            hit += kind == "no search"
    if ns:
        per_debate.append(hit / len(ns))

print("debates", dict(debates))
print("automatic check entries", dict(checks))
print("verdicts", dict(verdicts))
print("nodes", dict(nodes))
print("fact_check-scored nodes by search", dict(fc_nodes))
aff = sorted(x for x in per_debate if x > 0)
print("debates with >=1 no-search strength", len(aff), "of", len(per_debate))
if aff:
    print("share of their claims so scored: median %.1f%% 90th %.1f%% max %.1f%%" %
          (100 * aff[len(aff) // 2], 100 * aff[int(len(aff) * .9)], 100 * aff[-1]))

