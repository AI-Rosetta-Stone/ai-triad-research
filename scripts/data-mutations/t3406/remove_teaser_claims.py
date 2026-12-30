"""t/3406, D-327: remove the claims and the key point that were quoted from teasers for other articles.

A claim run is not edited: each of the two documents gets a new run, filtered from its current one, and current.json
moves to it. No model is called. Kept rows are copied byte for byte.

  python -I remove_teaser_claims.py freeze --data <ai-triad-data> --out <removed_claims.json>
  python -I remove_teaser_claims.py apply  --data <data worktree> --sources <sources worktree> --frozen <removed_claims.json> [--write]
"""
import argparse
import hashlib
import json
import pathlib
import sys

DECISION = "D-327"
OLD_RUN = "20261207T200000Z-f011a1"
# Where the teasers start in each run's canonical.txt (t/3406#7).
CUT = {
    "context-decay-orchestration-drift-rise-silent-failures-ai-2026": 9912,
    "ai-governance-mirage-why-72-enterprises-dont-have-control-2026": 19740,
}
KEY_POINT = {
    "doc": "context-decay-orchestration-drift-rise-silent-failures-ai-2026",
    "camp": "skeptic",
    "node": "skp-beliefs-064",
    "verbatim_start": "Traditional software is predictable: Input A plus function B always equals output C.",
}
# enrich_current keys whose rows name claims or canonical offsets. The rest (embeddings, call logs, dropped rows) are
# not carried: the matrix and logs belong to the parent run and are in its archive.
ROW_FILES = ("evidence_profile", "relations", "entities", "vocabulary", "vocabulary_model", "doc_analysis")


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def run_dir(data: pathlib.Path, doc: str, run: str) -> pathlib.Path:
    return data / "claims" / "v2" / doc / "runs" / run


def read_lines(path: pathlib.Path) -> list:
    """Each non-blank line with its ending, as bytes."""
    return [line for line in path.read_bytes().splitlines(keepends=True) if line.strip()]


def removed_ids(data: pathlib.Path, doc: str) -> list:
    rows = [json.loads(line) for line in read_lines(run_dir(data, doc, OLD_RUN) / "claims.jsonl")]
    out = []
    for row in rows:
        starts = [e["start"] for e in row["evidence"]]
        if any(s >= CUT[doc] for s in starts):
            if not all(s >= CUT[doc] for s in starts):
                sys.exit(f"{row['claim_id']} has evidence both in the article and in the teasers: decide it by hand")
            out.append(row["claim_id"])
    return out


def new_run_id(removed: dict) -> str:
    return "20261230T000000Z-" + sha(json.dumps(removed, sort_keys=True).encode())[:6]


def freeze(args) -> None:
    removed = {doc: removed_ids(args.data, doc) for doc in CUT}
    frozen = {"ticket": "t/3406", "decision": DECISION, "parent_run": OLD_RUN, "new_run": new_run_id(removed),
              "removed_claims": removed, "removed_key_point": KEY_POINT}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes((json.dumps(frozen, indent=2) + "\n").encode())
    print({doc: len(ids) for doc, ids in removed.items()}, frozen["new_run"])


def filter_rows(key: str, lines: list, gone: set, cut: int) -> list:
    """Drops the rows of one enrich file that point at a removed claim or into the cut text."""
    kept = []
    for line in lines:
        row = json.loads(line)
        if key == "vocabulary_model":   # keyed by canonical span, "start-end"
            if int(row["key"].split("-")[0]) >= cut:
                continue
        elif row.get("claim_id") in gone or row.get("other_claim_id") in gone:
            continue
        kept.append(line)
    return kept


def doc_analysis(lines: list, gone: set, article: str, teasers: str) -> list:
    """The document-level row: removed claim ids leave the argument structure, and works named only in teasers go."""
    out = []
    for line in lines:
        row = json.loads(line)
        before = json.dumps(row, sort_keys=True)
        for step in row.get("argument_structure", []):
            for part in ("premises", "conclusion"):
                step[part] = [c for c in step.get(part, []) if c not in gone]
        row["cited_works"] = [w for w in row.get("cited_works", []) if not (w in teasers and w not in article)]
        if json.dumps(row, sort_keys=True) == before:
            out.append(line)
        else:
            out.append((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
    return out


def build_run(data: pathlib.Path, sources: pathlib.Path, doc: str, frozen: dict) -> dict:
    """Every file of one document's new run, as {path: bytes}."""
    old = run_dir(data, doc, frozen["parent_run"])
    new = run_dir(data, doc, frozen["new_run"])
    gone = set(frozen["removed_claims"][doc])
    cut = CUT[doc]
    manifest = json.loads((old / "manifest.json").read_bytes())

    canonical = (sources / doc / "derived" / frozen["parent_run"] / "canonical.txt").read_bytes()
    if sha(canonical) != manifest["canonical_sha256"]:
        sys.exit(f"{doc}: canonical.txt does not match the parent manifest")
    text = canonical.decode("utf-8")

    claims = [line for line in read_lines(old / "claims.jsonl") if json.loads(line)["claim_id"] not in gone]
    if len(claims) != manifest["claims"] - len(gone):
        sys.exit(f"{doc}: {len(claims)} claims kept, expected {manifest['claims']} - {len(gone)}")

    files = {new / "claims.jsonl": b"".join(claims),
             sources / doc / "derived" / frozen["new_run"] / "canonical.txt": canonical}
    current = {}
    for key in ROW_FILES:
        rel = manifest["enrich_current"][key]
        lines = read_lines(old / rel)
        rows = doc_analysis(lines, gone, text[:cut], text[cut:]) if key == "doc_analysis" else filter_rows(key, lines, gone, cut)
        files[new / rel] = b"".join(rows)
        current[key] = rel

    for field in ("embedding_matrix_sha256", "embedding_model"):
        manifest.pop(field, None)
    manifest.update(
        run_id=frozen["new_run"], enrich_current=current, claims=len(claims), traceable_claims=len(claims),
        spend={"usd": 0, "calls": 0},
        derived_from={
            "run_id": frozen["parent_run"], "ticket": frozen["ticket"], "decision": frozen["decision"],
            "removed_claims": len(gone),
            "note": "Claims quoted from teasers for other articles removed; no model calls. Kept rows are the parent's, "
                    "and judge_plan describes the parent. Embedding matrix, call logs and dropped rows stay with the parent.",
        })
    files[new / "manifest.json"] = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()

    pointer = data / "claims" / "v2" / doc / "current.json"
    before = pointer.read_bytes()
    if before.count(frozen["parent_run"].encode()) != 1:
        sys.exit(f"{doc}: current.json does not name {frozen['parent_run']}")
    files[pointer] = before.replace(frozen["parent_run"].encode(), frozen["new_run"].encode())
    return files


def summary_without_key_point(data: pathlib.Path, kp: dict) -> dict:
    path = data / "summaries" / f"{kp['doc']}.json"
    raw = path.read_bytes()
    summary = json.loads(raw)
    dump = lambda o: (json.dumps(o, indent=2, ensure_ascii=False) + "\n").encode()
    if dump(summary) != raw:
        sys.exit(f"{path}: does not round-trip byte for byte; not written")
    points = summary["pov_summaries"][kp["camp"]]["key_points"]
    hit = [p for p in points
           if p.get("taxonomy_node_id") == kp["node"] and str(p.get("verbatim", "")).startswith(kp["verbatim_start"])]
    if len(hit) != 1:
        sys.exit(f"{path}: {len(hit)} key points match, expected 1")
    points.remove(hit[0])
    return {path: dump(summary)}


def apply(args) -> None:
    frozen = json.loads(args.frozen.read_bytes())
    files = {}
    for doc in CUT:
        files.update(build_run(args.data, args.sources, doc, frozen))
    files.update(summary_without_key_point(args.data, frozen["removed_key_point"]))

    gone = [c for ids in frozen["removed_claims"].values() for c in ids]
    for path, content in files.items():
        left = [c for c in gone if c.encode() in content]
        if left:
            sys.exit(f"{path}: still names removed claim {left[0]}")
    for path, content in files.items():
        print(f"{len(content):8d}  {path}")
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
    print(f"{len(files)} files {'written' if args.write else '(dry run, nothing written)'}; {len(gone)} claims and 1 key point removed")


def main() -> None:
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="mode", required=True)
    f = sub.add_parser("freeze")
    f.add_argument("--data", type=pathlib.Path, required=True)
    f.add_argument("--out", type=pathlib.Path, required=True)
    a = sub.add_parser("apply")
    a.add_argument("--data", type=pathlib.Path, required=True)
    a.add_argument("--sources", type=pathlib.Path, required=True)
    a.add_argument("--frozen", type=pathlib.Path, required=True)
    a.add_argument("--write", action="store_true")
    args = p.parse_args()
    (freeze if args.mode == "freeze" else apply)(args)


if __name__ == "__main__":
    main()
