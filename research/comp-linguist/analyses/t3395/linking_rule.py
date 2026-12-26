"""t/3395 design (c), free check: apply the linking rule to the sentences saved runs quoted.

No AI calls. Prototype splitter only (not the PowerShell one).
Usage: python linking_rule.py <paid-dir> <reply.json>...
"""
import json, re, sys
from pathlib import Path

PREV_OPENERS = re.compile(r"^(However|But|This|These|It|They|Such|Those|That|Its|Their)\b")
NEXT_OPENERS = re.compile(r"^(However|But)\b")
MARKERS = re.compile(r"^(However|But|Although|Though|Yet|Nonetheless|Nevertheless|Despite|In contrast)\b|, however,", re.I)
ABBR = re.compile(r"\b(et al|U\.S|St|Dr|Mr|Ms|e\.g|i\.e|vs|approx|No)\.")


def sentences(par):
    safe = ABBR.sub(lambda m: m.group(0).replace(".", "\x00"), par)
    return [s.replace("\x00", ".").strip() for s in re.split(r'(?<=[.!?])["\u201d)]?\s+(?=[A-Z"\u201c(])', safe) if s.strip()]


def key(s):
    return " ".join(re.findall(r"[a-z0-9]+", s.lower()))


base = Path(sys.argv[1])
doc = (base / "pack/sources/congestion-pricing-2026/snapshot.md").read_text(encoding="utf-8").split("---", 1)[1]
units, pars = [], []
for line in doc.splitlines():
    line = line.strip()
    if not line or line.startswith(("=", "#", ">")):
        continue
    ids = []
    for s in sentences(line):
        ids.append(len(units))
        units.append(s)
    pars.append(ids)
par_of = {i: p for p in pars for i in p}
keys = [key(u) for u in units]


def chosen_ids(kp):
    q = kp.get("verbatim") or []
    q = [q] if isinstance(q, str) else q
    want = [key(s) for span in q for s in sentences(span)]
    return sorted({i for i, k in enumerate(keys) for w in want if len(w) > 20 and (w in k or k in w) and len(k) > 20})


def link(ids):
    out = set(ids)
    for i in ids:
        par = par_of[i]
        j = par.index(i)
        if j > 0 and PREV_OPENERS.match(units[i]):
            out.add(par[j - 1])
        if j + 1 < len(par):
            nxt = units[par[j + 1]]
            if NEXT_OPENERS.match(nxt) or ", however," in nxt.lower():
                out.add(par[j + 1])
    return sorted(out)


def warns(ids):
    return sorted({k for i in ids for k in par_of[i] if k not in ids and MARKERS.search(units[k])})


print(f"units: {len(units)}")
for f in sys.argv[2:]:
    d = json.loads((base / f).read_text(encoding="utf-8-sig"))
    n = unmatched = added_pts = warned = over = 0
    print(f"\n== {f}")
    for camp, v in d["pov_summaries"].items():
        for i, p in enumerate(v["key_points"]):
            n += 1
            ids = chosen_ids(p)
            if not ids:
                unmatched += 1
                print(f"  {camp.split('_')[-1]} {i}: no saved quote to test")
                continue
            full = link(ids)
            added = [x for x in full if x not in ids]
            w = warns(full)
            added_pts += bool(added)
            warned += bool(w)
            if added or w:
                print(f"  {camp.split('_')[-1]} {i}: chose {ids}" + (f" added {added}: " + " / ".join(units[x][:60] for x in added) if added else "") + (f" warn {w}" if w else ""))
    print(f"  points {n}, no quote {unmatched}, sentence added {added_pts}, warned {warned}")
