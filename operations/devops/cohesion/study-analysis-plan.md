# Landed-split study: analysis plan (t/1135)

DevOps Lead, 2026-12-04 08:3x EST. Written BEFORE any outcome is computed. Reviewer: Comp-Linguist (method review t/1135#2, p/190#8). Status: DRAFT for review (becomes 'FROZEN at <sha>' once Comp-Linguist approves at that head); this file's commit sha is quoted in every results report. Changes after the first outcome computation are made in a dated amendment at the foot, never by editing a section.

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
- **Placebo.** Re-run the whole procedure on placebo dates (rule in the last bullet of this section), on families that were never split, selected by the same top-quartile rule on the window before each date. The placebo shift is the regression-to-the-mean baseline; the reported effect is `treated shift - control shift`, and the placebo's own value is printed beside it. If the placebo shift is of the same size as the treated one, the result is "not distinguishable from regression to the mean".

- **Control reuse and contamination.** A control may serve at most two treated families (reuse is counted and reported; if a family would need a third use it takes the next-nearest). A control is excluded if it was itself split, merged, moved or touched by a Refactorer packet in either window, or if it shares a file with a treated family.
- **Pre-trend check.** Before any post-period value is read: the pre-window weekly P slope (first half vs second half of the pre window) of each treated family and of its controls, printed beside `d_f`. If a treated family's slope minus its controls' mean slope exceeds 2 SD of the **placebo slope differences** (the same quantity computed for every placebo family, not the SD of `d_f`), it is flagged and reported with and without it; the headline keeps it.
- **Placebo, one rule.** Placebo dates = each real split date minus 130 days (8 dates, same calendar spread). At every placebo date, ALL qualifying placebo families are used, each with its own three controls, up to 40 per date. A qualifying family is in `lib/debate`, `lib/` or `taxonomy-editor/src/server`, was never split, is in the top quartile by the selection rule, and has at least 8 tickets in each placebo window. Their `d_f` values form the null used in section 4; the report gives the number of placebo `d_f` used and their SD. Fewer than 8: the MDE is 'not computable'.

## 3. Inference: per-family differences with an exact interval (CL item 3)

Eight clusters are too few for a percentile bootstrap by family. Instead:

- For each family f: `d_f = (post statistic - pre statistic, family f) - (the same difference averaged over its controls)`, the statistic being the one in section 1. One number per family.
- **Interval:** exact, distribution-free, for the centre of the eight `d_f`: the Hodges-Lehmann estimate with the exact signed-rank (Walsh-average) interval at the achievable level nearest to and not below 90%. The achieved coverage is printed. **Assumption:** the Hodges-Lehmann interval assumes the `d_f` are symmetric about their centre, which n=8 cannot check. Beside it the report prints the **exact sign-test interval** (order statistics of the `d_f`; no symmetry needed) with its achieved coverage (about 92% for the Walsh interval and about 93% for the sign interval at n=8; the computed values are printed). The headline is the signed-rank one; any disagreement between the two intervals is reported. With n=8 the exact one-sided and two-sided p-values come from enumerating all 2^8 sign patterns. No bootstrap anywhere in the headline.
- A paired per-family table (the eight `d_f`, signed) is always shown so a single family cannot hide.

## 4. Minimum detectable effect (CL item 4)

Procedure: (a) `s` = the SD of the placebo `d_f` values (section 2), with the number of placebo families printed; (b) simulate 10,000 seeded draws of 8 values from the empirical placebo `d_f` distribution (resampled with replacement and centred), add a shift `delta` to each, and run the exact signed-rank test of section 3 at 5% two-sided; (c) the MDE is the smallest `delta` on a grid of 0.005 log units whose rejection rate is at least 80%; (d) back-transform. A shift `delta` in the mean of `log(1+P)` is NOT a percent of commits: with P mostly 1 or 2, a 5% cut in `(1+P)` is about 8-10% of P. Report each shift also as a change in mean commits per ticket at the pre-period level: with `m` = the treated families' mean pre-period `log(1+P)`, commits go from `exp(m)-1` to `exp(m-delta)-1`, and the percent cut is `1-(exp(m-delta)-1)/(exp(m)-1)`. **The stop rule's 5% refers to this commits-per-ticket reading** (what a reader takes 5% to mean), so the MDE is converted to it before it is compared with 5%. Fewer than 8 placebo families: the MDE is reported as not computable and the report is interval-only.

Before reading any outcome (placebo and pre-period data only, never the treated post-period): the MDE comes only from procedure (a)-(d) above, and is reported at 80% power, 5% two-sided, n=8 with the exact test, in log units, as a change in mean commits per ticket and as a percent cut of commits per ticket (item 5 below). If the MDE is larger than 5% (the stop arm's size), the stop rule's "no reduction below 5%" arm is **unreachable with this data**: the report then says "inconclusive at this power" and the stop rule is not triggered by a null; the TL takes that wording, not a stop, to the PI. The MDE and its inputs are in the plan's commit before outcomes run.

## 5. Pre-registration and the replay prediction (CL item 5)

Order enforced in `study.mjs`, which refuses to compute outcomes otherwise:

1. This plan is committed (sha recorded).
2. The replay prediction (what `partition-replay` says for each family's landed partition on **pre-split** tickets only: predicted cut and pass flag) is computed, written to `.cohesion/study/prediction.json`, and its SHA-256 and this plan's sha are committed in `operations/devops/cohesion/study-preregistration.json`.
3. Only then are outcomes computed. `study.mjs` recomputes the prediction's hash and aborts on mismatch.
4. The prediction check is reported per family: predicted cut vs realised `d_f`, sign agreement only (n=8 supports nothing finer).

## 6. Denominator: cost per ticket as a family sum (CL item 6)

For every ticket in both windows, each outcome is the **sum over all files of the family** (the whole post-split union, or the original file's single path pre-split). A ticket is counted once, as one observation, whether it touches one post-split part or five. Splitting therefore cannot change the number of tickets or split one ticket's cost across several observations. The ticket set for a family is defined by the family file set, identically in both windows.

## 7. Reporting

One table per outcome (P first), the exact interval and its achieved coverage, the placebo, the MDE, the prediction check, data cut-off date, the plan sha and the prediction hash. Baseline partition: **Louvain** (`graphology-communities-louvain`, MIT, plan D1; the licence spike t/1136 may replace it with an MIT/BSD Leiden, and any such change is an amendment before outcomes) with **resolution 1.0** and **seeds 1..20**; the report uses the median partition score over the 20 seeds. The comparison is landed partition vs random (200 size-matched, seeded) vs Louvain, reported with the landed partition's rank among the 200 randoms for each split ('x of 8 beat the 95th percentile', no pooled p-value), on on **post-split tickets** as the spec asks, labelled as using the modelled cost (circular for the comparison to pre-split; fine for comparing partitions with each other on the same post-split tickets).

Report must also state: (i) the eight splits (22 and 27 July) share almost the same calendar window, so the `d_f` are correlated through common shocks and the effective n is below 8; (ii) the unwinsorised mean (and median) as a sensitivity beside each winsorised headline; (iii) the share of tickets dropped by the git-cochange exclusions per window per family; (iv) the plan sha.

## Amendments

### Amendment 1 (2026-12-05, before any outcome is computed): history source (t/1145; TL p/9#1286)

Reason. Area trains reached main as SQUASH commits, so a train's several tickets and commits collapsed into one commit with one author date. The pre-window (120 days before each July split) is mostly pre-train history, in which commits are individual; the post-window (after the splits) is largely train-era. Using the squashed history would therefore make P (commits to land) look LOWER after the splits only because train commits are fewer by construction: a spurious reduction of the same kind as the cost-model circularity in section 1.

Change. For both windows and for every family (treated, control, placebo), the history is `git log` of main with each merged train PR's squash commit REPLACED by that PR's pre-squash commits (read from `refs/pr/<N>`, fetched with `git fetch origin '+refs/pull/*/head:refs/pr/*'`), dated by AUTHOR date, deduplicated against commits already on main and against each other by `git patch-id --stable`, and then passed through the same git-cochange exclusions (2+ tickets, over 20 files, docs-only, Refactorer trailer). Code: t/1145, merged in #5899 (267473b70). On this repo at that merge, 191 of 191 merged train PRs had their head refs (812 commits recovered, 6 duplicates, none missing); a PR without a ref keeps its squash and is counted in the report.

Consequences, stated before computing:
1. P counts pre-squash commits per ticket in the family. The definition of P (commits carrying the ticket id that touch the family) is unchanged; only the source of the commits changed.
2. S1 (lines changed) and S2 (fix-up commits within 14 days) are computed on the same replaced history; S2's 14-day clock uses author dates.
3. The report adds, per window per family, the number of train-squash commits replaced and the number of pre-squash commits recovered, beside the exclusion shares already required in section 7, so a window whose commits are mostly recovered is visible.
4. The data cut-off, the windows, the matching, the winsorising, the statistics and the pre-registration order are unchanged. The prediction hash (section 5) is computed on this history, after this amendment is approved.

Added at Comp-Linguist's request (t/1135, p/190#17), because replacing squashes can bias P the OTHER way: branch-internal iteration (WIP commits, review fixes) becomes visible in the post-window and was invisible in the pre-window, and the same holds for S2.
5. Which recovered commits count. Merge commits, update-from-main commits (merge commits, and rebase-only commits that git patch-id shows to be empty or already on main) and bot commits (author login ending `[bot]`, or a Dependabot author) are excluded, as are recovered commits that carry no ticket id. A recovered commit without a ticket id is never attributed to a ticket by guessing.
6. Reported with the results, per window and overall: the share of recovered commits without a ticket id (and therefore dropped), and the median and the 90th percentile of commits per recovered PR.
7. Pre-registered sensitivity P_events, reported beside P. P_events counts LANDING EVENTS per ticket in the family: one event per squash commit or per recovered PR (however many commits the PR had), and one per direct commit on main. It does not see branch-internal iteration, so it is the same quantity in both windows whatever the history source. If P and P_events disagree in sign or in whether the interval excludes zero, the report says "the result depends on the history source" and draws no conclusion from either. P stays the primary outcome; P_events is not used to rescue or to overturn it.
8. Windows follow AUTHOR date for every commit, recovered or not. The report states how many recovered commits cross the cut-off or a split date (authored on one side, landed on the other) and in which window each was counted (by author date).

Not changed: nothing in sections 1 to 7. The amendment is approved by Comp-Linguist at the head that carries it; until then no outcome and no prediction is computed.

### Amendment 2 (2026-12-05, before any outcome is computed): placebo dates, a registered MDE step, the table-only branch (CL p/190#21; TL p/9#1348)

Decided on scorability data and on code structure only, never on outcomes (none exist). The dry run of `study.mjs predict` on the real repo found 8 July families, of which 3 have fewer than 8 scorable pre-split tickets (turnValidator 0, claimExtractionPipeline 2, argumentNetwork 7).

1. Placebo dates (replaces "8 dates" in section 2). The 8 splits fall on only 2 distinct dates (22 and 27 July), so the placebo dates are the 2 distinct split dates minus 130 days. At each placebo date all qualifying placebo families are used, as before. The report counts distinct (date, family) pairs and distinct families, and states that the placebo `d_f` draws are correlated: a family can appear at both dates and controls are shared, so the effective number of placebo draws is below the number of pairs.
2. The MDE is a separate registered step (replaces "computed inside outcomes"). `study.mjs mde` computes it from placebo and treated PRE-period data only (procedure of section 4 unchanged) and writes `mde.json`; `study-preregistration.json` holds the SHA-256 of `prediction.json`, the SHA-256 of `mde.json` and this plan's sha. `study.mjs outcomes` aborts unless all three match. Order: plan approved, `predict`, `mde`, preregistration committed, then `outcomes`.
3. Fewer than 6 treated families after the 8-ticket floor (section 0): this is the plan's table-only branch. The floor is NOT lowered and no scorability amendment is made to rescue a verdict. The report states the cause (ticketless pre-split commits: per family, the pre-window ticket count and the share of ticketless commits), gives the per-family table, says "no inference is drawn", and says the stop rule is not triggered. An inconclusive study is a legitimate Phase 0 exit (TL p/9#1348).

Order enforcement is shown on a fixture before the hash is registered (the three refusals: no preregistration, a prediction-hash mismatch, an mde-hash mismatch; plan-sha mismatch also refuses). Amendment 2 is approved by Comp-Linguist at the head that carries it, before the hash is registered.
