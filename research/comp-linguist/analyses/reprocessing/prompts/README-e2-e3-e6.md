# E2, E3 and E6 prompts, version v2a (t/1453; enrichment spec v2)

STATUS: **drafts, never run on a model.** Each needs a $0 mock test of parsing and the code checks, and a small labelled check before its field is relied on (the pilot rules P5 to P7 and P10 are the field gates). Wording is mine; model tier is set by the pilot, not here.

## E2 relations: `relations-v2a.prompt` / `.schema.json`
Input per document batch: numbered pairs, each `Pair n: A: <claim A text> | B: <claim B text>` (the 5 nearest by cosine at or above 0.60, spec E2). The prompt reads the relation from A to B. **Spec gap, my call:** E2 stores one row per unordered pair with the lower claim id first, but supports and refines are directional. Rule proposed: put the lower claim id as A, so the stored relation reads "lower id to higher id"; contradicts is symmetric. Say if the runner needs a symmetric relation instead.
Claim labels in the call are the pair numbers, never claim ids. The runner maps back.

## E3 evidence profile: `evidence-profile-v2a.prompt` / `.schema.json`
Input per claim: `Claim: <proposition>` and `Evidence: <the cited evidence text>`. `numbers` and `named_sources` are copied from the evidence text; the code check in spec E3 drops any value not found there and logs it (never keeps it). `refers_to_date` is a string as written or null (the spec did not give a type; this is mine).

## E6 document analysis: `doc-analysis-v2a.prompt` / `.schema.json`
**Review result for PowerShell's question.** The existing DocumentAnalysis prompt (`lib/debate/documentAnalysis.ts`) must NOT be reused for E6. It is the debate pre-analysis: it re-extracts claims from the raw document (duplicating r5 and bypassing its guards), asks for `extraction_confidence` (r5 removed it), truncates the document, caps taxonomy nodes, needs a debate topic, and returns `{ claims_summary, i_nodes, tension_points }`. It has none of E6's fields (thesis, argument structure as claim ids, counterarguments, concessions, stance per perspective, schools of thought). **Spec E6's phrase 'the existing DocumentAnalysis shape' is wrong:** there is no such shape for these fields; E6's shape is the one in `doc-analysis-v2a.schema.json`. I correct the spec in the next edit.
Input: metadata, then `[c1] text (attribution)` lines. The runner maps `c<n>` to claim ids; the model never sees or echoes real claim ids (long ids and brackets caused the arm Q echo failures). Any label not given is dropped by code and logged (spec E6).
Not asked of the model: **policy actions** (pol-*) and **cited works**. Cited works come from E3 `named_sources` in code (the claims do not carry the reference list); pol-* with stance comes from the E1 stance rows against `policy_actions.json`, in code. So E6 depends on E1 and E3, and its model call carries thesis, argument structure, counterarguments, concessions, perspective stance and schools of thought only.
Risk to watch: `perspective_stance` asks for a judgment about three camps; it is the field most likely to read as bias, so it has a basis-labels requirement and a `not_addressed` option. Treat it as unvalidated until a human-read sample.
