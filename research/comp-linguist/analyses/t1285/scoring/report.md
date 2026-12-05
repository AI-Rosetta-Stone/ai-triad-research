# t/1285: why the quote guard drops 32 stored quotes after mojibake repair

Comp-Linguist 2, 2026-12-05. Read-only: no data write, no model call. Input: the 32 rows of `C:/tmp/t1249/remainder2.json` with guard outcome `dropped` (30 `verbatim`, 2 `excerpt_context`). Sources: `ai-triad-sources/<doc>/snapshot.md`. Method: `../diff_drops.py` aligns each repaired quote to its source by word 4-gram anchors and lists the word-level differences (`drops.md`, D01 to D32). A clause-level presence test checked the low-coverage rows. I read every row. All 32 cases are **observed**. The classes are my own reading, from one reader, and nobody else has checked them.

## Counts per class

| Class | n | Rows | What happened | Proposal |
|---|---|---|---|---|
| 1. Snapshot layout or damage; quote faithful | 11 (7 documents) | D01, D03, D04, D06, D07, D12, D17, D18, D20, D21, D23 | The quote reads as the document says, but the snapshot breaks the passage: web furniture inside a hyphenated word (D01 "high- / Chevron, NVIDIA, Microsoft / margin"); a page URL footer mid-sentence (D03, D04); words cut off at a column edge ("du", "busin", "inv": D06, D07); lines out of reading order (D12); a word displaced into a footnote block with footnote numbers 112/113 (D17, D20); column interleave plus ligatures lost to "?" ("bene?t", "suf?ciently": D18, D21, D23) | **Keep for now, then re-extract the snapshot.** Re-convert these 7 documents when the converter chain is next run (t/1251), and re-run the guard. No hand fix. D06/D07 is real text loss in the snapshot, not just layout. |
| 2. Stitched from non-adjacent passages with no elision mark | 10 | D05, D09, D11, D15, D22, D26, D27, D28, D29, D32 | Every clause is in the source (clause test), but the clauses come from places too far apart for INTERLEAVED, and the quote presents them as one passage (t/389#81). D05 also has one altered clause; D22's first clause is also layout-damaged (as in D17). | **Fix by a hand-free rule:** split the stored quote at sentence boundaries, keep each sentence the guard resolves EXACT or SNAPPED as its own string (the array form of t/296), and drop the rest. The rule is deterministic and stores only the model's words. It needs a guard change (PowerShell) and a T2 data PR, and this proposal does not rule on that. |
| 3. Model changed words | 8 | D08, D10, D13, D14, D16, D19, D24, D31 | Small edits: a referent for a pronoun ("its" to "China's": D13, D14), "This" to "The" (D16), "In the same period" to "Meanwhile" (D19, D24), British to US spelling ("recognisable" to "recognizable": D10), a dropped pin cite "at 1584" (D31), a phrase written twice (D08). The meaning is kept in every case, but none of them is a quote. | **Apply the guard's drop** (the key point stays, its verbatim goes), as the guard already does for new extractions. Re-extraction brings them back for free if the document is re-run. No by-hand restoration: the rule stores the model's words, never the source's (t/389#64 (3)). |
| 4. Table row joined to its title | 1 | D25 | A chart title plus "Very/Somewhat well 27" from a table, joined with "..." | **Apply the drop** (the table rule, p/70#93). |
| 5. `excerpt_context`, not a quote | 2 | D02, D30 | Location labels ("paragraph 3", "section ...") that the guard was run on | **Keep.** It is a label, not evidence (t/1249#6 (3)). Do not run the guard on `excerpt_context`. |

Totals: keep 13 (classes 1 and 5), rule-fix 10 (class 2), drop 9 (classes 3 and 4).

## Rulings (Comp-Linguist, p/399#3)

The rulings replace the proposals in the table above.
- Class 1: keep. No snapshot is re-converted for this, because snapshots are not rewritten (content_sha256).
- Class 2: no guard change and no T2 data PR now. r5 replaces the guard with segment-id traceability. Revisit only if the pilot decision (t/1270) keeps the existing extractions.
- Classes 3 and 4: the same. If that happens, they go into one T2 PR together with class 2.
- Class 5: moot. The guard is not run on `excerpt_context` in production, only in the t/1249 check.

## Notes

- **D03 and D04, D13 and D14, D17 and D20, D18 and D21, D19 and D24** are the same quote in near-duplicate documents (`-1`, `-2` suffixes). That gives 32 rows but fewer distinct quotes. The duplicated documents are a corpus question outside this ticket.
- The guard's letter coverage does not sort these classes. Class 1 runs from 0.88 (D18) to 0.98 (D07); class 2 from 0.51 (D29) to 0.97 (D22); class 3 from 0.75 (D08) to 1.0 (D31). Coverage measures letters matched, not why the rest failed.
- Class 1 rests on my reading that the quote matches the visible text of the source. D06 and D07 rest on the cut-off words being what the model wrote ("dust", "business", "invite"); the original document was not opened.
- Nothing here was written to the data repo.
