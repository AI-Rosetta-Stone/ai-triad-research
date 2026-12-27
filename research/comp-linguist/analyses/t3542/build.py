"""t/3542: collect every description change a reflection made, and one debate's proposed edits.

Read-only, no AI calls. Writes changes.jsonl beside this file.
Usage: python -I -X utf8 build.py <data-root> <debate-id-with-proposed-edits>
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(sys.argv[1])
PROPOSED_DEBATE = sys.argv[2]
HERE = pathlib.Path(__file__).parent
CAMPS = ("accelerationist", "safetyist", "skeptic")

_debates = {}


def debate(debate_id):
    """The saved debate, or None when the file isn't in debates/."""
    if debate_id not in _debates:
        path = ROOT / "debates" / f"debate-{debate_id}.json"
        try:
            _debates[debate_id] = json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            _debates[debate_id] = None
    return _debates[debate_id]


def ref_id(ref):
    return ref if isinstance(ref, str) else ref.get("node_id")


def topic_text(d):
    t = d.get("topic") or {}
    if isinstance(t, str):
        return t
    return " ".join(x for x in (t.get("final") or t.get("original"), t.get("title") or d.get("title")) if x)


def reflection_edits(d):
    """Every edit in every reflection run saved on the debate: (run index, edit)."""
    out = []
    run = 0
    for entry in d.get("transcript", []):
        results = (entry.get("metadata") or {}).get("reflection_results")
        if not results:
            continue
        run += 1
        for r in results:
            for e in r.get("edits", []):
                out.append((run, r.get("pover"), e))
    return out


def claim_outcomes(d, node_id, evidence_entries):
    """What happened to the cited claims: per claim, whether it names the node, was attacked, and how it ended."""
    an = d.get("argument_network") or {}
    nodes = {n["id"].upper(): n for n in an.get("nodes", [])}
    attacked = {}
    for e in an.get("edges", []):
        if e.get("type") == "attacks":
            src = nodes.get(str(e.get("source", "")).upper()) or {}
            attacked.setdefault(str(e.get("target", "")).upper(), []).append(src.get("computed_strength"))
    out = []
    for raw in evidence_entries or []:
        cid = str(raw).strip().strip("[]").upper()
        n = nodes.get(cid)
        if not n:
            out.append({"id": str(raw), "resolved": False})
            continue
        refs = [ref_id(r) for r in (n.get("taxonomy_refs") or [])]
        # Claims extracted from one turn usually carry the turn's whole list: note when this claim's
        # list is identical to another claim's from the same entry (then the reference is turn-level).
        same_turn = [m for m in nodes.values() if m is not n and m.get("source_entry_id") == n.get("source_entry_id")]
        shared = any([ref_id(r) for r in (m.get("taxonomy_refs") or [])] == refs for m in same_turn)
        out.append({
            "id": n["id"], "resolved": True, "names_node": node_id in refs, "n_refs": len(refs),
            "refs_shared_with_turn": shared, "attacked": cid in attacked,
            "base": n.get("base_strength"), "computed": n.get("computed_strength"),
        })
    return out


def at_or_before(history, date):
    """The last value in a label/description history on or before `date`."""
    val = None
    for h in history or []:
        if (h.get("date") or "") <= date:
            val = h.get("value")
    return val


def main():
    rows = []
    for camp in CAMPS:
        data = json.loads((ROOT / "taxonomy" / "Origin" / f"{camp}.json").read_text(encoding="utf-8"))
        nodes = data["nodes"] if isinstance(data, dict) else data
        by_id = {n["id"]: n for n in nodes}
        for n in nodes:
            for h in n.get("description_history") or []:
                if h.get("source") != "debate_reflection" or "previous" not in h:
                    continue
                label_then = None
                label_before = at_or_before(n.get("label_history"), h.get("date", "")) or n.get("label")
                for lh in n.get("label_history") or []:
                    if lh.get("source") == "debate_reflection" and lh.get("date") == h.get("date") and lh.get("debate_id") == h.get("debate_id"):
                        label_then, label_before = lh.get("value"), lh.get("previous")
                d = debate(h.get("debate_id")) if h.get("debate_id") else None
                evidence = None
                if d:
                    for _, _, e in reflection_edits(d):
                        if e.get("node_id") == n["id"] and (e.get("proposed_description") or "").strip()[:80] == (h.get("value") or "").strip()[:80]:
                            evidence = e.get("evidence_entries")
                            break
                rows.append({
                    "kind": "past", "camp": camp, "node_id": n["id"], "date": h.get("date"), "debate_id": h.get("debate_id"),
                    "prev_label": label_before, "new_label": label_then or label_before,
                    "prev_desc": h.get("previous"), "new_desc": h.get("value"), "reason": h.get("reason"),
                    "children": [(by_id.get(c) or {}).get("label") for c in n.get("children") or [] if by_id.get(c)],
                    "debate_found": d is not None, "topic": topic_text(d) if d else None,
                    "evidence_found": evidence is not None,
                    "claims": claim_outcomes(d, n["id"], evidence) if d and evidence is not None else None,
                })
        if camp == CAMPS[0]:
            pass
    d = debate(PROPOSED_DEBATE)
    all_nodes = {}
    for camp in CAMPS:
        data = json.loads((ROOT / "taxonomy" / "Origin" / f"{camp}.json").read_text(encoding="utf-8"))
        for n in (data["nodes"] if isinstance(data, dict) else data):
            all_nodes[n["id"]] = (camp, n, {m["id"]: m for m in (data["nodes"] if isinstance(data, dict) else data)})
    for run, pover, e in reflection_edits(d):
        camp, n, by_id = all_nodes.get(e.get("node_id"), (pover, {}, {}))
        rows.append({
            "kind": "proposed", "camp": camp, "node_id": e.get("node_id"), "date": f"run {run}", "debate_id": PROPOSED_DEBATE,
            "prev_label": e.get("current_label"), "new_label": e.get("proposed_label"),
            "prev_desc": e.get("current_description"), "new_desc": e.get("proposed_description"), "reason": e.get("rationale"),
            "children": [(by_id.get(c) or {}).get("label") for c in n.get("children") or [] if by_id.get(c)],
            "debate_found": True, "topic": topic_text(d), "evidence_found": True,
            "claims": claim_outcomes(d, e.get("node_id"), e.get("evidence_entries")),
        })
    for i, r in enumerate(rows):
        r["row"] = i
    with open(HERE / "changes.jsonl", "w", encoding="utf-8", newline="\n") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    past = [r for r in rows if r["kind"] == "past"]
    print(f"past {len(past)}, debate found {sum(r['debate_found'] for r in past)}, evidence found {sum(r['evidence_found'] for r in past)}, "
          f"parents {sum(bool(r['children']) for r in past)}, proposed {len(rows) - len(past)}")


if __name__ == "__main__":
    main()
