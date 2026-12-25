# t/3395 (c): the model picks sentences, code copies them

Status: for the Tech Lead's approval. PowerShell says it can be built in under a week (t/3395#39, by reading code). Nothing built, no paid calls. New topics only; the AI topic's prompts stay byte-identical.

## In plain words

Today the model retells the document and we check the retelling. Three models-and-wordings later it still drops the other side, and the stronger model also reversed a point. So the model stops writing what the document says. It chooses sentence numbers, code copies the sentences, and the model adds only what a camp might ask for.

This rules out rewritten figures, invented causes and changed speakers in the copied part. It does **not** rule out a poor choice of sentences, a wrong camp or node, or a wrong `claim_label`.

## 1. Reply format and saved key point

Code splits the snapshot into units before chunking and numbers them across the whole document (`S1`, `S2`...). A unit is a sentence or a list item. Each unit is an exact substring of the snapshot. The `[S41]` markers go into the text before chunking, never before a heading; search and grounding keep the unmarked text.

Not selectable: headings, **tables** (version 1: a header plus a row is not one substring), units under 20 letters or digits, and short lines with no end punctuation (the existing quote checks would refuse them). A short sentence that rule 1 links in is joined to its neighbour's span.

The model returns, per key point:

```
camp, taxonomy_node_id, category, stance, ...   (as today)
sentences: ["S41"]                 1 to 3 ids
other_side: ["S43"] or []          required: sentences in the same paragraph that answer or limit them
reading: "require cameras only with limits on data use"
```

Code then:
1. Adds the neighbouring sentence when one is linked by contrast: the previous one if a chosen sentence opens with However, But, This, These, It, They, Such or similar; the next one if it opens with However or But or has ", however," in it. Added even when the model said `[]`, and counted.
2. Warns when an unchosen sentence in the paragraph carries a contrast marker.
3. Saves the **existing fields**:
   - `verbatim`: the chosen sentences in document order. Adjacent ones merge into one span; at most 4 spans, the current limit. A point needing more is dropped and counted, never trimmed, so the other side is not what gets cut.
   - `point`: the same sentences, with white space collapsed and Markdown marks removed (`verbatim` stays exact), then `(Section: London)`, then `For the <camp> camp, this could be a reason to <reading>.`
   - `excerpt_context`: the section path, written by code.
4. Saves two optional fields: `camp_reading` and `sentence_ids`.

**Readers.** `point` and `verbatim` keep their types. To change:

| Reader | Change |
|---|---|
| `lib/debate/evidenceFromSummaries.ts:585` | It prints the quote and then `point` as its summary, which would repeat the quote. Print `camp_reading` when present. |
| Same file, `keyPointDedupKey` | It keys on the first 80 characters of `point`, so two camps quoting one sentence collapse to one. Key on the whole `point` when `sentence_ids` is present. |
| `Merge-ChunkSummaries.ps1` | Both merge paths use `sentence_ids`; `evidence_spans` carries `sentence_ids` and `camp_reading`. |
| Claim merge | Two claims on one sentence have identical text. Fold them only when `claim_label` also matches. |
| Iterative extraction (`-IterativeExtraction`, `-AutoFire`) | It rewrites claims in the model's words. Refused for new topics. |
| Single-call path, chunked path, `Invoke-POVSummary` | Each needs the assembly step. |
| Summary Viewer, `DocumentPane.tsx` | It treats `verbatim` as a string and would fail on an array. Arrays are saved today; this makes them common. Its owner fixes it. |
| Summary schema and TypeScript types | Accept the two optional fields. |

New topics get their own prompt files, so the AI topic's prompts stay byte-identical.

`canonical_proposition` and `attribution_text` stay in the model's words. They can state things the document doesn't. I leave them as they are and list this as the largest remaining gap, because matching depends on them.

**Factual claims: yes, the same way.** The model gives `sentences` and a `claim_label`; code writes `claim` and `verbatim` as the copied text. That removes claim 19's error (the wrong body named) and the moved dates. The cost: claims lose the plain-language rewrite and some will read less well on their own.

## 2. Sentences that don't stand alone, tables, chunks

- "It fell by 22%": the previous sentence is added (rule 1), and the section name travels with the point. A sentence still unclear after that is possible; mark M3 counts it.
- Tables are not selectable in version 1, so **no point or claim can cite a table**. That is a real loss for policy reports; version 2 would add header-plus-row. A list item is copied without a lead-in that isn't next to it.
- Chunks: numbering happens first, and the chunker cuts on headings and blank lines, so no sentence is split. A linked neighbour is looked up in the whole document, not the chunk.
- Splitter risk: "et al.", "U.S.", "St.", decimals. It needs an abbreviation list and tests; a mistake shows as a cut sentence, not as a false one.

## 3. How much of the document is repeated

Proposed limit per document: **distinct** copied text of at most 20% of the document's words and at most 2,000 words, whichever is smaller. Over the limit, code keeps points in order of one per section first, then confidence, and counts what it left out.

For scale, today's 974 saved summaries hold a median 262 quoted words each, 1,274 at the 90th percentile and 8,650 at most (counting repeats), with no limit.

Licence: **none of the 978 source metadata files has a licence field**, so we can't decide per source. `ai-triad-data/NOTICE.md` already says quotations remain their owners' and are not under our CC BY 4.0. This design quotes more of each document than today, and each quote appears twice in a saved point (`verbatim` and `point`). Whether that is acceptable is the PI's call, not mine. The anonymous evidence cap (150 items, 300 characters each) stays as it is.

## 4. Camp reading

The model writes only the words after "this could be a reason to". Code writes the rest. Code rejects a reading that:
- does not start with one of: require, support, oppose, demand, limit, fund, test, study, exempt, publish, delay, expand (so no "argue that..." or "confirm that...");
- contains a number or a capitalised name that is not in the copied sentences.

A rejected reading is removed, the point is kept with the document's sentences only, and the count is reported. Not caught: a fact hidden inside the demand ("oppose tolls that punish the poor"). Run 2 on flash-lite passed this mark 28 of 28 with a fixed opening; `gemini-3.8-flash` ignored the wording, which is why code now writes the opening.

## 5. Coverage

Code lists the sections of 150 words or more in each chunk. The reply must give, for each, at least one point or `none` with a reason from a fixed list: no camp bearing, repeats another section, navigation or references. A missing section is warned and counted. No automatic retry.

## 6. Test

**Free first:** run the splitter on both documents, and the linking rule on the sentences quoted in the three saved runs. By reading, the rule or plain whole-sentence copying would have fixed all four of run 2's dropped sides and the reversed tradespeople point. I have not run it.

**Paid:** the congestion-pricing document plus one the design was not tuned on: a converted PDF report on road pricing with opposing views (PDF line wrapping is the splitter's main risk), named by the Tech Lead before the run. One run each on `gemini-3.5-flash-lite` (what new topics get). Estimated cost about $0.15 for both, cap $0.50; the earlier runs on the first document cost about $0.05 each.

Pass marks, fixed now, per document:

| | Mark | Pass |
|---|---|---|
| M1 | Copied text is character-exact from the snapshot (code) | all |
| M2 | No point reverses its passage | all |
| M2b | No point leaves out a side of its passage | at most 1 in 30 |
| M3 | A reader can tell what, who and where from the point alone | at most 2 in 30 fail |
| M4 | Camp readings state no new fact | at least 90%, with no more than 10% removed by code |
| M5 | No `claim_label` contradicts its sentences | all |
| M6 | Each section of 150+ words of prose has a point or a fair reason | at most 2 unfair |
| M7 | Copied text within the limit (code) | all |

I judge; one judge, not blind, one run per document. A fail goes back to the Tech Lead with no rewording.

## Decisions needed

1. The copy limit (20% / 2,000 words), and whether it goes to the PI.
2. Claims copied too (recommended: yes).
3. The second document.
4. Tables left out in version 1 (recommended: yes).
5. Who fixes Summary Viewer, so it lands with or before this.
