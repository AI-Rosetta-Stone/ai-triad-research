# Landed-split study: analysis plan (t/1135)

DevOps Lead, 2026-12-04 08:3x EST. Written BEFORE any outcome is computed. Reviewer: Comp-Linguist (method review t/1135#2, p/190#8). Status: DRAFT for review; this file's commit sha is quoted in every results report. Changes after the first outcome computation are made in a dated amendment at the foot, never by editing a section.

Question: did splitting the eight July `lib/debate` families (22 and 27 July 2026: prompts, debateEngine, turnPipeline, types, calibrationLogger, argumentNetwork, turnValidator, claimExtractionPipeline) reduce what a ticket costs to land in that family, compared with similar families that were not split?

## 0. Definitions (fixed before computing)

- **Family.** The set of files that made up the original file and all files that came out of it (the union of the post-split files), identified from the split commits. For a control: its directory-level file set on the same date.
- **Ticket.** A commit group by ticket id (`t/(\d+)`) under the git-cochange exclusions (2+ tickets, over 20 files, docs-only, Refactorer's commits). A ticket is in a family's sample if it touches at least one family file.
- **Windows.** Pre = the 120 days before the family's split date; post = the days after, to the **data cut-off: origin/main 518c2448c10fbcca419d3001d44207662bb058fe, committed 2026-12-04 12:55:55Z** (about 128 days for the 22 July splits, 123 for the 27 July ones; the post window is cut to the same length for every family, 120 days, so windows are matched). Split day itself and the 7 days after (settling) are excluded.
- **Minimum tickets.** A family (treated or control) enters only with at least 8 tickets in EACH window. A family below it is dropped and counted in the report, never imputed; the report states how many treated families remain, and with fewer than 6 left no interval is reported, only the table.
- **Right-censoring.** For S2 a ticket is excluded if its last commit is within 14 days of the cut-off (its fix-up window is not complete); the number excluded is reported.
- **Unit of analysis.** The family. Tickets are measured, then summarised per family; inference is across the eight families (item 3).

## 1. Outcome that does not depend on the cost model (CL item 1)

The modelled read cost charges the lines of the parts a ticket edits, so a split lowers it by construction. It is therefore reported but **never used as evidence** (marked "circular" in every table). Outcomes available from history now (one primary P, two secondaries S1 and S2), computed per ticket as a **family sum** (item 6):

- **P (primary): commits to land.** Number of commits carrying the ticket id that touch the family. Independent of file count and line count; a ticket that needs more rounds touches the family in more commits.
- S1: lines changed (added + deleted) in family files.
- S2: fix-up commits: commits within 14 days after the ticket's last commit that touch the same family files and whose message starts `fix` or names the ticket again.
- Modelled read cost: a third, labelled secondary ("circular, not evidence"), per the TL (t/1135, p/9#1266).
- Not outcomes, descriptive only and never tested: files touched (a split raises it by construction) and CI failures (checks-API coverage is partial). Per the TL there is one primary and at most two secondaries from history (S1, S2).

Transform for P and S1: `log(1 + x)`, winsorised at the 95th percentile of the pooled pre-period values (one threshold for all families, so a large feature ticket cannot dominate). Family-window statistic: **P and S1: the mean of the winsorised log values** over the family's tickets in the window (P is a small count, mostly 1 or 2, so a median would tie and make many `d_f` exactly 0). **S2 (zero-inflated): the share of tickets with at least one fix-up commit.** Before freezing this rule I look only at the PRE-period distribution of P for a few families to confirm it; no post-period value is read. P is stated primary here, before any is computed; S1 and S2 are secondary and not used to rescue a null on P.

## 2. Selection and regression to the mean (CL item 2)

Families were split because they had become costly, so their pre-period is a high point. Two protections:

- **Controls are matched on the same selection.** For each treated family, three controls from the same top-level area that were **also in the top quartile of cost in the pre-window** (P, summed per week) and not split, nearest on lines and tickets per week. If fewer than three qualify, take the nearest and record it.
- **Placebo.** Re-run the whole procedure on a placebo date 130 days before the real split dates, on families that were never split, selected by the same top-quartile rule on the window before that date. The placebo shift is the regression-to-the-mean baseline; the reported effect is `treated shift - control shift`, and the placebo's own value is printed beside it. If the placebo shift is of the same size as the treated one, the result is "not distinguishable from regression to the mean".

- **Control reuse and contamination.** A control may serve at most two treated families (reuse is counted and reported; if a family would need a third use it takes the next-nearest). A control is excluded if it was itself split, merged, moved or touched by a Refactorer packet in either window, or if it shares a file with a treated family.
- **Pre-trend check.** Before any post-period value is read: the pre-window weekly P slope of each treated family vs its controls. If a treated family's slope differs from its controls' by more than the placebo spread (this section's placebo SD), it is flagged and reported with and without it; the headline keeps it.
- **Placebo, written out.** Placebo families = every family in `lib/debate`, `lib/` and `taxonomy-editor/src/server` that was never split and has at least 8 tickets in each placebo window, ranked by the same top-quartile rule; up to 40 of them. Placebo date = split date minus 130 days for each real split (so 8 placebo dates, same calendar spread), one placebo family per treated family per date where available. Its `d_f` values form the null spread used in section 4.

## 3. Inference: per-family differences with an exact interval (CL item 3)

Eight clusters are too few for a percentile bootstrap by family. Instead:

- For each family f: `d_f = (post statistic - pre statistic, family f) - (the same difference averaged over its controls)`, the statistic being the one in section 1. One number per family.
- **Interval:** exact, distribution-free, for the centre of the eight `d_f`: the Hodges-Lehmann estimate with the exact signed-rank (Walsh-average) interval at the achievable level nearest to and not below 90%. The achieved coverage is printed. With n=8 the exact one-sided and two-sided p-values come from enumerating all 2^8 sign patterns. No bootstrap anywhere in the headline.
- A paired per-family table (the eight `d_f`, signed) is always shown so a single family cannot hide.

## 4. Minimum detectable effect (CL item 4)

Procedure: (a) `s` = the SD of the placebo `d_f` values (section 2), with the number of placebo families printed; (b) simulate 10,000 seeded draws of 8 values from the empirical placebo `d_f` distribution (resampled with replacement and centred), add a shift `delta` to each, and run the exact signed-rank test of section 3 at 5% two-sided; (c) the MDE is the smallest `delta` on a grid of 0.005 log units whose rejection rate is at least 80%; (d) convert to a percent cut as `1 - exp(-delta)` (approximation for the mean of log(1+P)). Fewer than 8 placebo families: the MDE is reported as not computable and the report is interval-only.

Before reading any outcome: from the pre-period and control data (not the treated post-period) compute the SD of `d_f` under the null (placebo `d_f` values across the placebo families, plus the spread of pre-period family noise) and report the **minimum detectable effect at 80% power, 5% two-sided, n=8** with the exact test, in log units and as a percent cut. If the MDE is larger than 5% (the stop arm's size), the stop rule's "no reduction below 5%" arm is **unreachable with this data**: the report then says "inconclusive at this power" and the stop rule is not triggered by a null; the TL takes that wording, not a stop, to the PI. The MDE and its inputs are in the plan's commit before outcomes run.

## 5. Pre-registration and the replay prediction (CL item 5)

Order enforced in `study.mjs`, which refuses to compute outcomes otherwise:

1. This plan is committed (sha recorded).
2. The replay prediction (what `partition-replay` says for each family's landed partition on **pre-split** tickets only: predicted cut and pass flag) is computed, written to `.cohesion/study/prediction.json`, and its SHA-256 and this plan's sha are committed in `operations/devops/cohesion/study-preregistration.json`.
3. Only then are outcomes computed. `study.mjs` recomputes the prediction's hash and aborts on mismatch.
4. The prediction check is reported per family: predicted cut vs realised `d_f`, sign agreement only (n=8 supports nothing finer).

## 6. Denominator: cost per ticket as a family sum (CL item 6)

For every ticket in both windows, each outcome is the **sum over all files of the family** (the whole post-split union, or the original file's single path pre-split). A ticket is counted once, as one observation, whether it touches one post-split part or five. Splitting therefore cannot change the number of tickets or split one ticket's cost across several observations. The ticket set for a family is defined by the family file set, identically in both windows.

## 7. Reporting

One table per outcome (P first), the exact interval and its achieved coverage, the placebo, the MDE, the prediction check, data cut-off date, the plan sha and the prediction hash. Landed partition vs random (200 size-matched) vs Louvain are reported on **post-split tickets** as the spec asks, labelled as using the modelled cost (circular for the comparison to pre-split; fine for comparing partitions with each other on the same post-split tickets).

## Amendments

None yet.
