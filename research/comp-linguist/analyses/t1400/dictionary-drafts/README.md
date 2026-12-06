# t/1422 stage 2: dictionary entry DRAFTS for the 7 D-47 terms (17 senses)

Nothing here is in `ai-triad-data/dictionary`. These are drafts in the dictionary's schema (standardized and colloquial), generated from `../senses-draft.json` (my read of real corpus contexts).
Before placement (data-mutation playbook, data repo, coinage_log entry):
- `used_by_nodes` is empty in every draft: fill it by a corpus scan.
- `coinage_log_ref` is absent (schema requires `log-entry-NNN`): it is assigned when the coinage_log entry is written, so the drafts do not validate against the schema yet. Each draft carries a `_draft_todo` list that must be removed at placement (the schema has `additionalProperties: false`).
- `primary_camp_origin` is my reading of the harvest reason and examples: stipulated, not validated. `confidence_typical` is `medium` for every sense, a placeholder.
- Examples: 1 to 3 per sense, one reader; the validation set needs 8 to 10 per sense and a second reader before the new entries are scored.
- `regulatory_friction` rests on 3 documents in the corpus; consider holding it back.
- The three senses of `technological_progress` and the two of `societal_resilience` etc. are kept as drafted; the `_ambiguous` buckets in `senses-draft.json` are not entries.
