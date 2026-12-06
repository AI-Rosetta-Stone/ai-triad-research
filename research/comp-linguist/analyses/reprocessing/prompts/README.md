# E1 stance prompt, version v2a (t/1408, enrichment spec E1)

`stance-v2a.prompt` is the system text; `stance-v2a.schema.json` the output schema. User message, one call per (claim, node):

    Position: <node label>
    <node description>

    Claim: <claim proposition>

This is **exactly** the judge prompt that labelled the t/1409 stance gold set (analyses/t1409-stance-gold/label_pool.ps1, claude-sonnet-5-5; reader-versus-judge kappa 0.676, n=100, observed). Using it unchanged keeps P3's precision read comparable with that gold set. Label definitions are those of enrichment spec E1.

Known deviations, stated, not hidden:
- The claim's evidence text is not sent (spec E1 says it is). The gold set was labelled without it; the proposition is self-contained by r5 rule 4. If evidence is added, the prompt is a different prompt and P3 must be read on it, not on this gold set.
- Label refinement for `mentions` (needs the node's specific subject; a shared general domain is `none`) was found in the gold-set work but is NOT in this text: it is untested. It would be version v2b, to be run on the 100 gold pairs first (about 100 calls) under a ledger entry.
- Model and tier: set by P4 (small or strong), not by this file. The text was written for and validated with claude-sonnet-5-5; a small model needs its own check on the gold set before P3.
- Temperature 0 where accepted. Reply must parse; a non-parsing reply writes no row and a WARN (E0).
