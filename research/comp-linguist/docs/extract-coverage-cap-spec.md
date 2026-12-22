# Per-document extract-coverage cap (D-228, t/2716)

Owner: Comp-Linguist. Decision: D-228 (b), t/2686#12. Provenance: **stipulated** by the PI (the 0.50 line is the scoping run's bulk threshold, not derived from a legal or empirical standard).

## What is capped

In a `claims.jsonl` line the `proposition` is close to a verbatim sentence of the source document; `evidence` holds only offsets and hashes (no text). So the text a public file reproduces is the propositions. The cap limits the share of one source document that the propositions of one run reproduce.

Observed (t/2686#10, t/2716): for the 27 claims files at the pinned data commit `3bebf9be0`, offset spans overstate reproduction (some files show a span share of 0.65 against a text share of 0.27), so the measure runs on text, not on spans.

## Measure

`coverage_share(doc_text, propositions)` in `research/comp-linguist/scripts/extract_coverage_cap.py`:

1. Collapse whitespace in the document and in each proposition to one space.
2. Take every 40-character window of the document (stride 1).
3. A document position is covered if a window starting at or before it, and containing it, also occurs verbatim inside any proposition.
4. Share = covered characters / document characters (0..1).

The scoping run used stride 8 on the document side, so its shares are lower bounds of this one.

## Cap and rule

- `CAP = 0.50`, inclusive: a share of exactly 0.50 passes; anything above fails.
- **Existing data (t/2717):** drop whole claims until the share is at most the cap. Order: judge-rejected claims first, then claims with flags, unresolved items or hard-check failures, then the rest; within a group the claim with the largest own coverage first, ties by `claim_id`. Deterministic. A claim is never shortened, because the proposition is the claim.
- **Writers (t/2718):** a run whose share exceeds the cap is **trimmed with a WARN** by `trim_to_cap`, not refused, so a run is never lost; the WARN carries the document id, the share before and after, and the dropped count. The writer needs the document's canonical text to compute the share.

## Dry run at the pinned commit (counts only)

Of 27 claims files, **13** exceed 0.50 at stride 1 (the 10 bulk files of t/2686#10 plus 3 files that stride 8 put just under: 0.489, 0.495, 0.497). The trim keeps each at 0.477 to 0.500 and drops 490 of 3,289 claims across the 13 files, of which 138 are judge-rejected. Script: the dry-run was a scratch script (not committed); `trim_to_cap` reproduces it.

## Limits

- 40 characters is stipulated; a shorter window raises shares, a longer one lowers them.
- The measure sees verbatim reproduction only; a close paraphrase is not counted.
- Dropping a claim removes it from the file; its highlight in the reader goes with it (t/2614).
