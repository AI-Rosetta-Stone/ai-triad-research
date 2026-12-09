## Judging a refactor whose original function became a wrapper

When the refactored original function is a pure-delegation wrapper, the substitute evidence below satisfies the **post-refactor mutation gate** once Quality independently verifies it. The wrapper's actual mutation result remains **0/0 unjudgeable**, never PASS. In the PR body write: `gate line unjudgeable; equivalent-by-evidence per t/1643#16`. This rule does not replace original-code characterization, the verifier, or other review gates.

1. Read each wrapper to confirm pure delegation: same ordered arguments and return, no additional logic. Record the finding per wrapper in the PR body and identify a characterization test invoking it by name.
2. Judge the extracted code for each original target as one precisely bounded, contiguous region: list included function names and line ranges, include all and only code extracted from that target, and exclude shared or unrelated code. Judge shared code separately. Commit or attach the region packets with exact `startLine`, `endLine`, reproducible seed and head SHA.
3. Sample all mutation sites if fewer than 20, otherwise at least 20; record the seed and results. The region result must meet the existing mutation bar (`MIN_VALID_MUTANTS` = 5 and `KILL_BAR` = 0.8 in `mutation.mjs`): at least 5 valid mutants and at least 80% of the valid mutants killed, invalid mutants excluded. A region with fewer than 5 valid mutants is unjudgeable by mutation (item 5 covers individual small helpers).
4. Classify **every survivor** in the ticket, one line each: equivalent with a reason, cosmetic, or a real test gap. Close a real gap with a test and rerun the same seed, or record why it remains. Include survivors from individual helper runs as well as region runs.
5. For helpers with fewer than five valid sites, review by reading and consider the containing region result; record that review, but do not count the helper as a mutation PASS.
6. Quality independently reruns the region mutants at the PR head, running tests twice and its own mutants on the same spans, before stamping the refactor equivalent-by-evidence.

The full verifier must separately PASS, including lint, strings, comments and scope; a region score or a manual review does not turn a failed verifier or the wrapper's 0/0 line into PASS. Follow the normal owner, Quality and TL review requirements.
