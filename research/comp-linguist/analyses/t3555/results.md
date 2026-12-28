# t/3555: trial of new reflection instructions

**Outcome.** No wording or format tried here became the default. The PI decided (D-305) to keep today's reflections and to pick each change on the review screen, with anything a rewrite drops kept unless ticked (t/3600, t/3601).

## What was tried

Ten saved debates, three debaters, `gemini-3.5-flash-lite` unless said. Readers: Comp-Linguist and Second-Opinion (both Claude Sonnet 5.6) and `gemini-4-carbon`. No person checked the judgements.

| Version | Result | Ticket comment |
|---|---|---|
| New wording, first | Fails two lines | t/3555#18 |
| New wording, second | Fails; dropped an undefeated part in 11 of 19 changed edits, today's in 10 of 12 (majority of three) | t/3555#25 |
| List of changes applied by code | Passes its five lines; every lossy change offered was an added condition (19 of 20) | t/3555#29 to #34 |
| Its added entries, read | 65 of 74 fail: not general (44) or already covered (29), some both | t/3555#36, #37 |
| No added entries, at most one new idea per debater | Fails: 4 new ideas in 60 replies, 1 good; 3 removals offered, 1 refused; 47 suggested conditions | t/3555#40 |

## What the trial did not measure

It counted what a rewrite loses, not what it adds. The PI reports many good updates from debates. A quick reading afterwards of the 25 rewrites of t/3584 (no calls, one reader) found a real refinement in about 10 of them. This is why option (a), removals and new ideas only, was not chosen.

## Spend

About $5.02 logged, at most $5.57, of a $7 stop.

## Files

- Scripts: `pick5.py` and the debate lists are left out because they name unpublished debates, so the runner does not run from a fresh checkout. The two hand-confirmed debates are read from `scratch/t3555-private.json`.
- The scripts were run before #8930, which removed the `scoped` instructions from the library. The list-of-changes runs used Debate Engine's branch `t3555-list-edits` (t/3587, cancelled).
- `answers.json`, `answers-third-reader.json`: readers' verdicts by edit code. Reasons, replies and sheets stay on the machine that ran them.
