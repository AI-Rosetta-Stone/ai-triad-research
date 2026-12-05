# Phase 0 refit note (t/1138), written 2026-12-05 17:3x EST, BEFORE any refit run

Spec rule (Rollout, Phase 0, "On a miss"): refit the thresholds ONCE on the 120-day train window, re-run nominate and replay; a second miss stops the program. TL rules: t/1138#8, p/9#1398.

## What failed (run 1, main 87733994c, config f766f66c4540939c; record in runs/20261205-t1138/)
18 nominated, 7 replay-eligible (a baseline partition AND at least 8 held-out tickets), 1 pass, 6 fail. The exit is a MISS because eligible (7) is below the floor of 10 (t/1138#2), so the refit targets the NUMBER OF ELIGIBLE PARTITION CANDIDATES.

## The one objective (declared before the grid is run; amended by the TL, p/9#1401, before any run)
Maximise the number of nominated PARTITION candidates (kinds split, bad_split, merge, i.e. those with a baseline partition) in nominations.json that ALSO have at least 16 train-window tickets touching the file(s), computed from the TRAIN-window signals only. 16 is the replay's held-out floor of 8 scaled by the window ratio 120/60: a train-only proxy for replay-eligibility that reads no held-out data, counts included. "Train tickets" is the candidate's `signals.trainTickets` as nominate.mjs writes it (for a multi-file candidate, the family's). Tie-break (TL): the stricter thresholds, i.e. higher minTrainTickets first, then higher minModularity. One value per parameter; no second objective. (Superseded: my first draft counted all partition candidates with the closest-to-current tie-break; the TL replaced it before any grid run.)

## Parameters and grid (fixed now)
- Ticket floor: `thresholds.watchlist.minTrainTickets`, current 8, grid {3, 4, 5, 6, 7, 8}. It applies to every kind (nominate.mjs ticket floor).
- Edge threshold: `thresholds.split.minModularity`, current 0.3 (the call-graph seam a split needs), grid {0.1, 0.15, 0.2, 0.25, 0.3}.
Everything else (the 800-line size, the 0.2 cluster overlap, the merge and bad-split thresholds, the replay config: 8 held-out tickets, 0.1 median cut, 200 random partitions, 95th percentile) is NOT changed. The replay's own 8-held-out-ticket floor is the spec's and is not refit.

## What may and may not steer the choice
- Allowed: nominate run on the existing signals.json (train side; nominate.mjs never reads `signals.heldOut`, pinned by the synthetic suite test "nominate never reads the held-out side").
- NOT used: any held-out replay score, any held-out ticket count, and the 6 failures and 1 pass already seen in run 1. They must not steer the refit and did not: this note and the grid were fixed before the grid was run. Disclosure: the author had read the run-1 table when choosing the two parameters and the grid; the choice follows the TL's rule (a ticket floor and an edge threshold, t/1138#8), not the individual failures, but that cannot be proven from the text.

## Known limit, stated up front
Eligibility also needs at least 8 HELD-OUT tickets (the last 60 days), which the train-side thresholds do not control. Lowering the ticket floor adds candidates with thin history, which are the ones most likely to be under the held-out floor too, so the refit may add nominated candidates without adding eligible ones. The objective counts train-side partition candidates with at least 16 train tickets, the proxy above; the re-run will report how many of them are actually eligible, and a second miss is a real result.

## Procedure
1. Commit this note (done by this commit, before the grid).
2. Run nominate for each of the 30 grid cells on the run-1 signals.json (sha256 03e50cf2f0d70bfe4ca7e992fbe793f2699097760625f4b004b36a70eea4e2f9; not committed, 4.8 MB; the same file as in /c/tmp/c/coh-run, regenerable from commit 87733994c with the collect command in runs/20261205-t1138/README.md); record the count per cell in refit/grid.json.
3. Pick the argmax by the (amended) objective and tie-breaks above; write config/aitriad.refit1.json (only those two values changed); commit it with its hash BEFORE re-running.
4. Re-run nominate and replay-baselines with the refit config; report the same table as t/1138#5/#6, eligible count, and pass count against the exit rule.
