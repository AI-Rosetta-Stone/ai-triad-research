# A CI run that ends `cancelled` on main (t/1105)

**What happens.** A job in a `ci.yml` run can end `cancelled` although nobody cancelled it (live example: push run 47268317162 on main, 2026-12-04, job `debate-eval`, about 10 minutes in; the other 37 jobs passed, so the run's conclusion is `cancelled`).

**Nothing reruns it by itself.** `ci-infra-rerun.yml` reacts only to a first-attempt run whose conclusion is `failure`, and only for infra-classified test-powershell shards. A `cancelled` conclusion never matches (t/1105#5, #6). Merge-group failures are alert-only.

**What to do.**
1. Read the run: `gh run view <id> --json conclusion,jobs --jq '{c:.conclusion,bad:[.jobs[]|select(.conclusion!="success" and .conclusion!="skipped")|.name]}'`.
2. Rule out a deliberate cancel first: a newer push to the same PR or branch (`cancel-superseded-runs.yml` cancels older `pull_request` runs on purpose). If a newer run exists for the head, do nothing.
3. Otherwise rerun the whole run: `gh run rerun <id>` (a cancelled job is not a failed job, so `--failed` may refuse). Then read the new attempt.
4. Record the run id, the cancelled job and the time on t/1105 (and say what you did not verify, such as why it was cancelled).

**Revisit trigger (TL, t/1105).** A timeout-cancelled first-attempt main run on any job other than `debate-eval` before 2026-12-18 reopens t/1105 as option (1): extend `ci-infra-rerun.yml` (T2).
