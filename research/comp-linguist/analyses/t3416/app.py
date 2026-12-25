"""t/3416: the app's fact-check entries (metadata.fact_check), which count.py did not read. No AI calls."""
import collections, glob, json, os, sys
C = collections.Counter
seen = set()
tot, verdict, model, month, score, keys, sync, apps = C(), C(), C(), C(), C(), C(), C(), C()
for f in sorted(glob.glob(os.path.join(sys.argv[1], "**", "*.json"), recursive=True)):
    if "_attempts" in f or f.endswith("-partial.json"):
        continue
    try:
        d = json.load(open(f, encoding="utf-8-sig"))
    except (ValueError, OSError):
        continue
    if not isinstance(d, dict) or not isinstance(d.get("transcript"), list) or d.get("id") in seen:
        continue
    seen.add(d.get("id"))
    nodes = {n.get("id"): n for n in ((d.get("argument_network") or {}).get("nodes") or []) if isinstance(n, dict)}
    kinds = set()
    for e in d["transcript"]:
        if not isinstance(e, dict) or e.get("type") != "fact-check":
            continue
        m = e.get("metadata") or {}
        kinds.add("engine" if m.get("source") else "app")
        if m.get("source"):
            continue
        fc = m.get("fact_check")
        if not isinstance(fc, dict):
            tot["no fact_check object"] += 1
            keys[tuple(sorted(m))[:8]] += 1
            continue
        src = bool(fc.get("web_search_citations") or fc.get("web_search_queries"))
        label = "sources recorded" if src else ("flag true, no sources" if fc.get("web_search_used") else ("flag false" if fc.get("web_search_used") is False else "nothing recorded"))
        tot[label] += 1
        verdict[(label, fc.get("verdict"))] += 1
        model[(str(d.get("debate_model")), label)] += 1
        month[(str(e.get("timestamp"))[:7], label)] += 1
        n = nodes.get(fc.get("target_an_id"))
        score["has target_an_id" if fc.get("target_an_id") else "no target (asked by a person or synthesis)"] += 1
        if fc.get("target_an_id"):
            score["target scoring_method=%s" % (n or {}).get("scoring_method")] += 1
    apps["debates with " + ("+".join(sorted(kinds)) or "none")] += 1
print("entries", dict(tot))
print("verdicts", sorted(verdict.items(), key=str))
print("model", sorted(model.items()))
print("month", sorted(month.items()))
print("targets", dict(score))
print("debates", dict(apps))
print("other keys", keys.most_common(5))
