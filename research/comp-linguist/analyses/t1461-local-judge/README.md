# t/1461: local judge gate test and follow-ups (record), D-57

Decision (PI, D-57): the current paid judge (gemini-3.1-pro-preview) on every claim, keeping the per-document check; about 66 to 86 USD for the full run. Nothing here changes the frozen judge.

Gate items: `gate-items.json` (158 constructed items: 118 mutations over 8 types, 40 paraphrases, seed 1381, built with analyses/r5-gate/mutate.py from pilot claims Gemini first accepted; NOT human-checked). Verdict files are per item id, accept or fail; score with `python -I analyses/r5-gate/gate.py score gate-items.json <verdicts>`.

| Run | Mutations caught | Paraphrases accepted | Cost |
|---|---|---|---|
| Gemini, current prompt (hash 3c02e9ff03fe) | 103/115 = 0.896 (3 unjudged) | 38/40 = 0.950 | 0.1596 USD |
| Gemini, revised prompt (hash 44a59aba5878, `f2-revised-prompt.diff`, not adopted) | 108/118 = 0.915 | 33/40 = 0.825 | 0.1757 USD |
| gpt-oss:120b, jpsrtx, default reasoning | 68/118 = 0.576 | 37/40 = 0.925 | 0 |
| gpt-oss:120b, jpsrtx, reasoning high | 87/118 = 0.737 | 34/40 = 0.850 | 0 |

Rule (stipulated, spec 7.2): mutations at least 0.95 and paraphrases at least 0.90. No run meets it. Speed: gpt-oss 3.7 s per item (965 claims per hour) default, 9.8 s per item (368 per hour) high. Limits: 8 mutation types (change_number n=1), one pass each, one prompt, items rule-built. Scripts: `export.mts` builds the batches with the repo's own prompt and batching code, `run_local2.py` calls Ollama, `parse_local.py` parses verdicts. The scratch ai-models.json entry for gpt-oss and the node_modules junction used in the run are not part of the record.

Reported blind spot of the frozen judge, to state in every report that uses its verdicts: it under-detects a removed reporting frame (strip_attribution 14/19 caught) and a removed condition (conditional_to_unconditional 13/19), overall mutations 0.896 against the 0.95 rule.

Also here: `analyses/r5-pilot/variants/v4-type-defs.prompt` (t/1359): the r5 prompt with rule 7 rewritten; gpt-oss median 23 of 25 vs 18 on the control prompt, exploratory, not adopted.
