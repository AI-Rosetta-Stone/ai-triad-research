"""t/3416: what the app's check left on the claim it checked, and citation-only source counts. No AI calls."""
import collections, glob, json, os, sys
C = collections.Counter
seen = set()
cit, state, strength, ex = C(), C(), C(), []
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
    for e in d["transcript"]:
        if not isinstance(e, dict) or e.get("type") != "fact-check" or (e.get("metadata") or {}).get("source"):
            continue
        fc = e["metadata"]["fact_check"]
        group = "flash-lite 3.5" if d.get("debate_model") == "gemini-3.5-flash-lite" else "other"
        cit[(group, "citations" if fc.get("web_search_citations") else ("queries only" if fc.get("web_search_queries") else "neither"))] += 1
        n = nodes.get(fc.get("target_an_id"))
        if n:
            vs = n.get("verification_status")
            state[(str(n.get("scoring_method")), "status " + str(vs))] += 1
            strength[(str(n.get("scoring_method")), fc.get("verdict"), round(n.get("base_strength") or -1, 2))] += 1
print("citations", sorted(cit.items()))
print("target state", state.most_common(12))
print("target strength", strength.most_common(14))

# Is the target really the checked claim, and is any app-checked claim scored by the verdict?
same = C()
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
    nodes = {n.get("id"): n for n in ((d.get("argument_network") or {}).get("nodes") or []) if isinstance(n, dict)}
    for e in d["transcript"]:
        fc = (e.get("metadata") or {}).get("fact_check") if isinstance(e, dict) and e.get("type") == "fact-check" else None
        if fc and fc.get("target_an_id") in nodes:
            n = nodes[fc["target_an_id"]]
            same["target text is the checked text" if n.get("text") == fc.get("checked_text") else "text differs"] += 1
            if n.get("text") == fc.get("checked_text") and e.get("timestamp", "") >= "2026-12":
                same["December, status " + str(n.get("verification_status"))] += 1
print("match", dict(same))
