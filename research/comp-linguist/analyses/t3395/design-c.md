# t/3395 (c): the model picks sentences, code copies them

Status: **build, without the camp readings** (Tech Lead, t/3395#53). Sections 1 to 6 are the design as approved and tested, with later changes marked; section 7 is version 1 as it will ship, section 8 the test results, section 9 the known limits. New topics only; the AI topic's prompts and summaries stay byte-identical.

## In plain words

Today the model retells the document and we check the retelling. Three model-and-wording combinations later it still dropped the other side, and the stronger model also reversed a point. So the model stops writing what the document says. It chooses sentence numbers and code copies the sentences.

This rules out rewritten figures, invented causes and changed speakers in the copied part. It does **not** rule out a poor choice of sentences, a wrong camp or node, a wrong `claim_label`, or invented content in the two fields the model still words (section 9).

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

Limit per document (t/3395#41): **distinct** copied text of at most 20% of the document's words and at most 1,500 words, whichever is smaller. Over the limit, code keeps points in order of one per section first, then confidence, and counts what it left out.

For scale, today's 974 saved summaries hold a median 262 quoted words each, 1,274 at the 90th percentile and 8,650 at most (counting repeats), with no limit.

Licence: **none of the 978 source metadata files has a licence field**, so we can't decide per source. `ai-triad-data/NOTICE.md` already says quotations remain their owners' and are not under our CC BY 4.0. This design quotes more of each document than today, and each quote appears twice in a saved point (`verbatim` and `point`). Whether such summaries may be **published** is the PI's decision (t/3395#41); building and private tests don't wait for it. The anonymous evidence cap (150 items, 300 characters each) stays as it is.

## 4. Camp reading (not in version 1)

Tested and left out (t/3395#53, section 8). The text below is what was tested; the prompt still asks for a reading, and code discards it.

The model writes only the words after "this could be a reason to". Code writes the rest. Code rejects a reading that:
- does not start with one of: require, support, oppose, demand, limit, fund, test, study, exempt, publish, delay, expand (so no "argue that..." or "confirm that...");
- contains a number or a capitalised name that is not in the copied sentences.

A rejected reading is removed, the point is kept with the document's sentences only, and the count is reported. Not caught: a fact hidden inside the demand ("oppose tolls that punish the poor"). Run 2 on flash-lite passed this mark 28 of 28 with a fixed opening; `gemini-3.8-flash` ignored the wording, which is why code now writes the opening.

## 5. Coverage

Code lists the sections of 150 words or more in each chunk. The reply must give, for each, at least one point or `none` with a reason from a fixed list: no camp bearing, repeats another section, navigation or references. A missing section is warned and counted, and gets **one follow-up call per document** (changed in t/3395#48).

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

## 7. Version 1, as it ships (t/3395#48, #50, #53)

Changes since the design was written:

- **Lists:** a list and its lead-in travel together. If the model picks an item, code copies the lead-in and every item, or drops the point and counts it. Never part of a list.
- **Openers:** "Of this", "Of these", "Of that" and similar also bring in the previous sentence.
- **Unnamed subjects:** when neither the chosen sentences nor the section path holds a capitalised name, code adds the previous sentence, and writes the document's title into the point beside the section.
- **Claim labels:** a label with a name or number that isn't in its sentences is replaced by one made in code (section name plus the first words of the sentence). The replaced label is counted and **marked**, so the reviewer can reword it.
- **`canonical_proposition` and `attribution_text`:** a number or capitalised name not in the copied sentences is warned and counted; the point is kept. No reader shows `canonical_proposition` to a person or a debater (only clustering, the polarity gate and logical-form matching read it).
- **Camp readings:** not saved. `camp_reading` is not written, and nothing is added to `point` after the section and title. So `point` is the copied sentences, the section and the title.
- **Debate evidence** (`evidenceFromSummaries.ts`): when `sentence_ids` is present, print the quote once, with its section. This replaces the `camp_reading` rows in section 1.
- **Coverage:** one follow-up call for uncovered sections. Then list **every** section of 150 words or more that has no point or claim, whatever reason the model gave, with the reason marked as the model's.
- **Shown to the reviewer:** tables skipped, items left out by the copy limit, and the other counts above.
- **A person reviews every summary before it is approved.**

Landing: PowerShell's part and Debate Engine's two rows, with tests that an AI-topic summary and an AI-topic debate's evidence come out byte-identical. The Summary Viewer fix (t/3435) lands first or together. No more paid runs for this design; about $0.10 of the $0.50 was spent.

## 8. Test results

All on `gemini-3.5-flash-lite`, one run per document, one judge (Comp-Linguist), not blind. M4 and M6 changed in t/3395#48, before the third run and only for it: M4 fails a reading only when it states something about the world that its sentences don't; M6 is judged after the follow-up call.

| Mark | Congestion pricing (26 points) | CRS R44910 (21) | CRS R44540 (19), untuned |
|---|---|---|---|
| M1 exact copy | pass, 43 of 43 quotes | pass, 38 of 38 (one point lost its quote) | pass, 36 of 36 |
| M2 no reversal | pass | **fail** | pass |
| M2b no side left out | pass | pass | pass |
| M3 readable alone | **fail**, 3 | **fail**, 2 | pass, 1 |
| M4 camp readings | **fail**, 81% | **fail**, 81% | **fail**: 8 of 19 removed by code; 2 of the 11 kept invented |
| M5 claim labels | **fail** | pass | pass |
| M6 coverage | pass | **fail**, 3 | **fail**, 4 |
| M7 copy limit | pass | pass | pass, 1,098 words |

The first two documents stay recorded as failed. After the code fixes their saved replies were re-assembled (a regression check, not a pass): the cut toll-revenue list is now whole and the Guangzhou claim label is right.

- **M4, R44540:** all 8 refusals were "that", "because" or "which" clauses, although the prompt forbade them. The two kept inventions add license plate readers, and exemptions, permits and "administrative failures". Hence no readings in version 1.
- **M6, R44540:** the code reported nothing uncovered because the model gave a reason every time. Four reasons don't hold: Pay at the Pump and Odometer Readings ("repeats another section"), Road User Charge and Non-road Programs ("no camp bearing"), Other EU Countries ("navigation or references"). Hence the list of every uncovered section.
- **What held:** on a document nothing was tuned on, no reversal, no missing side, every quote exact. R44540 is from the same publisher as R44910, so it does not test a new layout.

## 9. Known limits of version 1

- **Some points still open without naming their subject** ("The agency", "the city's", "The charge", "Of this").
- **Tables are skipped**, so no point or claim can cite one. The count is shown.
- **The copy limit leaves items out on a long document** (6 on R44910, up from 3 before whole lists). The count is shown.
- **The model can still choose poorly:** wrong sentences, camp or node, or a whole long section left unused.
- **`canonical_proposition` and `attribution_text` are the model's words** and can state things the document doesn't (R44910 turned a "whether" question into a finding). The name-and-number check does not catch that.
- **Lists:** one that follows a complete sentence has no detected lead-in.
- **Layout:** a sentence broken across a page is two quote spans and counts toward the 4-span limit. Headings are guessed from line shape; a wrapped heading may show only its second line.
- **Reading quality:** copied sentences and code-made claim labels read worse than a good plain-language summary. Two of the three code-made labels on R44540 read badly.
- **Not tested:** a layout from another publisher. The first energy-policy document is the next real test; Comp-Linguist reads it beside the person reviewing.
