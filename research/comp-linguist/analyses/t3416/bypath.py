"""t/3416: every saved fact-check entry, grouped by the shape of its metadata. No AI calls."""
import collections, glob, json, os, sys
C, seen = collections.Counter, set()
shape, fl = C(), C()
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
    for e in d["transcript"]:
        if not isinstance(e, dict) or e.get("type") != "fact-check":
            continue
        m = e.get("metadata") or {}
        cites = m.get("web_search_citations") or m.get("citations")
        used = m.get("web_search_used")
        key = (str(m.get("source")), "has claim_id" if m.get("claim_id") else "no claim_id",
               "used=%s" % used, "cites" if cites else "no cites")
        shape[key] += 1
        fl[(str(d.get("origin") or d.get("created_by") or ("cli" if "cli" in str(d.get("app_version", "")) else "?")), str(m.get("source")))] += 1
for k, v in sorted(shape.items(), key=lambda kv: -kv[1]):
    print(v, k)
