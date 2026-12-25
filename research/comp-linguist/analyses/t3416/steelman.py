"""t/3416: saved steelman claims, their saved check results and [Steelman check] entries. No AI calls.

A debate's runtime is read from its automatic fact-check entries (the two write different shapes);
debates without any are "unknown".
"""
import collections, glob, json, os, sys
C = collections.Counter
seen = set()
claims, verdicts, entries, debates, fc_nodes, keys = C(), C(), C(), C(), C(), C()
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
    kinds = {"engine" if (e.get("metadata") or {}).get("source") else "app"
             for e in d["transcript"] if isinstance(e, dict) and e.get("type") == "fact-check"}
    run = "+".join(sorted(kinds)) or "unknown"
    an = d.get("argument_network") or {}
    ns = [n for n in (an.get("nodes") or []) if isinstance(n, dict)]
    mine = [n for n in ns if n.get("steelman_of")]
    date = str(d.get("created_at") or "")[:10]
    for n in mine:
        claims[run] += 1
        c = n.get("steelman_check")
        verdicts[(run, c.get("verdict") if c else "none saved", (c or {}).get("reason", "")[:40])] += 1
    debates[(run, "has steelman claims" if mine else "none")] += 1
    for e in d["transcript"]:
        if isinstance(e, dict) and "[Steelman check]" in str(e.get("content")):
            entries[(run, e.get("type"), str(e.get("timestamp"))[:7])] += 1
    edges = an.get("edges") or []
    for n in ns:
        if str(n.get("text", "")).startswith("Fact-check ("):
            out = [x.get("type") for x in edges if x.get("source") == n.get("id")]
            fc_nodes[(run, ",".join(sorted(out)) or "no edge")] += 1
print("steelman claims", dict(claims))
for k, v in sorted(verdicts.items(), key=lambda kv: -kv[1]):
    print(" ", v, k)
print("debates", sorted(debates.items()))
print("[Steelman check] entries", sum(entries.values()), sorted(entries.items()))
print("fact-check claims added", dict(fc_nodes))

# By date of the turn that made the claim: before and after the check was repaired (a22e05e39, 09-18).
when = C()
seen = set()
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
    stamp = {e.get("id"): str(e.get("timestamp") or "")[:10] for e in d["transcript"] if isinstance(e, dict)}
    kinds = {"engine" if (e.get("metadata") or {}).get("source") else "app"
             for e in d["transcript"] if isinstance(e, dict) and e.get("type") == "fact-check"}
    for n in (d.get("argument_network") or {}).get("nodes") or []:
        if isinstance(n, dict) and n.get("steelman_of"):
            t = stamp.get(n.get("source_entry_id"), "")
            when[("+".join(sorted(kinds)) or "unknown", "undated" if not t else ("from 09-18" if t >= "2026-09-18" else "before 09-18"),
                  (n.get("steelman_check") or {}).get("verdict", "none saved"))] += 1
print("by date", sorted(when.items()))
