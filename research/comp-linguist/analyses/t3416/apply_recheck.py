"""t/3517 (D-294): apply the eight approved old/new texts in recheck-after-8882.md to the paper.

Reads the approved wording file itself, so the text applied is the text the PI approved.
Stops, changing nothing, if the wording file's hash differs, or an old text is missing or occurs twice.

Run from the repo root: python research/comp-linguist/analyses/t3416/apply_recheck.py
"""
import hashlib
import pathlib
import re
import sys

APPROVED_SHA256 = "11d7587db657f30c953618c5ad3a60b8635c7c07801eb4281175465892d8d9b8"
HERE = pathlib.Path(__file__).parent
WORDING = HERE / "recheck-after-8882.md"
PAPER = pathlib.Path("docs/academic-paper-draft.md")

raw = WORDING.read_bytes()
digest = hashlib.sha256(raw).hexdigest()
if digest != APPROVED_SHA256:
    sys.exit(f"STOP: {WORDING} sha256 is {digest}, not the approved {APPROVED_SHA256}. Nothing changed.")

edits = re.findall(r"^## (.+?)\n\nOld:\n> (.+?)\n\nNew:\n> (.+?)\n", raw.decode("utf-8"), flags=re.M)
if len(edits) != 8:
    sys.exit(f"STOP: found {len(edits)} edits in the wording file, expected 8. Nothing changed.")

paper = PAPER.read_bytes().decode("utf-8")
for title, old, _new in edits:
    n = paper.count(old)
    if n != 1:
        sys.exit(f"STOP: '{title}': old text occurs {n} times, expected 1. Nothing changed.")

for title, old, new in edits:
    paper = paper.replace(old, new, 1)
    if paper.count(new) != 1:
        sys.exit(f"STOP: '{title}': new text occurs {paper.count(new)} times after the edit. Nothing written.")
    print(f"replaced once: {title}")

PAPER.write_bytes(paper.encode("utf-8"))
print(f"{len(edits)} edits applied to {PAPER}; wording file sha256 {digest[:12]}")
