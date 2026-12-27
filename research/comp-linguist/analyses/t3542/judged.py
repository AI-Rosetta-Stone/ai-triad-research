"""t/3542: which rewrite each hand judgement belongs to. Reads the committed sample-rows.tsv (not the regenerated
sample-key.json) and stops if changes.jsonl no longer has the same rewrite at that row."""
import csv
import json
import pathlib

HERE = pathlib.Path(__file__).parent


def load_key():
    rows = {r["row"]: r for r in map(json.loads, (HERE / "changes.jsonl").read_text(encoding="utf-8").splitlines())}
    key = {}
    for s in csv.DictReader(open(HERE / "sample-rows.tsv", encoding="utf-8"), delimiter="\t"):
        r = rows.get(int(s["row"]))
        if r is None or (r["node_id"], str(r["date"]), str(r["debate_id"])) != (s["node_id"], s["date"], s["debate_id"]):
            raise SystemExit(
                f"Goal: join hand judgement {s['id']} to its rewrite. Problem: row {s['row']} of changes.jsonl is no "
                f"longer {s['node_id']} on {s['date']} (the data changed since the sample was drawn). Location: "
                "sample-rows.tsv. Next steps: rebuild changes.jsonl from the data state the sample was drawn on, "
                "or re-map the rows by node, date and debate.")
        key[s["id"]] = int(s["row"])
    return key
