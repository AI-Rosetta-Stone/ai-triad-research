# t/3057: does a weak plan lead to a weak debate statement?

**Result: not tested.** The study neither passed nor failed. It needed at least 50 weak turns, and they could not be found at a sensible cost. The PI stopped it on 2026-12-27 (D-293).

## What was counted

| Source | Debates | Scored turns | Weak turns |
|---|---|---|---|
| Pinned probe, grounded, commit `34b2fcd5e` (2026-12-26) | 2 | 20 | 0 |
| Earlier batch, run without the taxonomy by mistake (2026-12-23, commit `fd3394b9a`) | 16 | 178 | 14 |

The two rows are not pooled. Both used `gemini-3.5-flash-lite`. No comparison of early and late scores is reported.

In the probe all 15 injected-node lists per debate were non-empty, and 16 of 17 fact checks searched.

## Cost

| Item | USD |
|---|---|
| Earlier batch, model calls (`ledger.json`, 18 planned, 16 completed) | 6.58 |
| Probe, model calls (`ledger-probe.json`) | 1.04 |
| Probe, web searches at list price (30 queries, free inside the monthly allowance) | up to 0.42 |

The ledgers price tokens only.

## Limits

- Not explained: command-line debates show fewer weak turns than the saved app debates (153 of 885).
- While checking the probe, the Tech Lead saw the early and late scores of its 20 turns side by side, so is no longer blind to them.
- The early plan score has never been validated. Nothing here is a finding for the paper.

## Files

- `plan.json`, `plan-probe.json`: what was to be run. Paths are relative to the repository root.
- `ledger.json`, `ledger-probe.json`: what each run cost.
- Debate outputs (`out/`, `out-probe/`) stay on the machine that ran them: the code repository is public.
