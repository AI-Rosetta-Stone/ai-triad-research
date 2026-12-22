Tier: T1

## Ticket table

Owners are each ticket's assignee, verified against the tickets (parent t/2689, DevOps Lead).

| Ticket | Owner |
|---|---|
| t/2692 | DeployAzure |
| t/2691 | PowerShell |
| t/2690 | AI Rosetta Stone |
| t/2736 | DevOps Worker |
| t/2731 | Rosetta Stone |
| t/2777 | DevOps Worker |
| t/2780 | DevOps Worker |
| t/2816 | DevOps Worker |
| t/2815 | DevOps Worker |
| t/2307 | DevOps & Release |
| t/2862 | AI Rosetta Stone |
| t/2900 | DevOps Lead |

Not carried here: t/2828, t/2832, t/2834 (runner work, #8301), t/2833 (Bicep, not in any recut PR), t/2419 (#8292).

## Behaviour to test

| Behaviour or condition | Source | Test (file, name) |
|---|---|---|
| The parallel-train notice: a disjoint pair with readable lists is not notified, with or without the reviewed label | t/2815 (TL ruling t/2815#5) | operations/devops/pr-doctor.test.mjs, "TL ruling #5, test 1" |
| A head move, new unrelated files and a later day on a disjoint pair send nothing | t/2815 | pr-doctor.test.mjs, "TL ruling #5, test 2" |
| A shared file notifies once and names it; a gate file is named separately; removal is silent; remove-then-re-add re-raises | t/2815 | pr-doctor.test.mjs, "TL ruling #5, test 3" |
| An unreadable list notifies once per failure episode; a failed train-facts read counts | t/2815 | pr-doctor.test.mjs, "TL ruling #5, test 4" |
| One readable exception plus one failed PR read still notifies | t/2815 (Lead review #10) | pr-doctor.test.mjs, "Lead review #10: ONE readable exception..." |
| A known shared gate file and an unreadable third list appear together in the ping text | t/2815 (Lead review #10) | pr-doctor.test.mjs, "Lead review #10: a known shared gate file..." |
| A changed parallel-train line notifies once; a pre-change ledger key is not read | t/2815 | pr-doctor.test.mjs, "a changed parallel-train line notifies once..." |
| The full raw parallel-train line is compared (change past 200 characters, or only a backtick, re-raises) | t/2815 (Lead review #12) | pr-doctor.test.mjs, "Lead review #12: the FULL raw parallel-train line..." |
| A singleton exception with a failed PR read notifies through the real sweep, once; state survives the next run | t/2815 (Lead review #12) | pr-doctor.test.mjs, "Lead review #12: a singleton exception..." |
| trainStates survive the disk round-trip and are validated | t/2815, t/2816 | pr-doctor.test.mjs, "trainStates survive the disk round-trip and are validated" |
| prFilesOf reads every page, throws on a failed read or at the 3000-file cap (never a silent empty list) | t/2815 | pr-doctor.test.mjs, "prFilesOf reads every page of names..." |
| The camp-literal baseline is a gate file (t/543 boundary) | t/2815#8 | operations/devops/gate-file-change.test.mjs, "t/2815#8: the camp-literal baseline is a gate file..." |
| The dead taxonomy-snapshot exemption is gone from the gate-file lists | t/2736 | gate-file-change.test.mjs, "t/543: every VERDICT_SCRIPTS and CODE_UNDER_TEST entry exists, once..." (red on main's list) |
| summary-viewer paths route to the renderer train | t/2900 | operations/devops/landing-vehicle-guard.test.mjs, "suggestTrainArea: ..., the majority wins; none is null" |
| A stray taxonomy-snapshot/ file is flagged again | t/2691 | scripts/ci/__tests__/stray-file-guard.test.mjs, "flags a stray taxonomy-snapshot/ file again..." (vitest; runs in the t/2780 CI job, not in my local node run) |
| Importing the stray-file-guard module does not run its CLI | t/2777 | the same suite imports it (a pre-fix import exits the process); CI job, not in my local node run |
| The stray-file-guard regression suites run in their own non-gating job | t/2780 | ci.yml jobs `stray-guard-suites`; Not tested locally: it is the job itself, read in its CI run at this head |
| Topic pages: one /api/topic request per load, camp tabs, deep link, node in detail pane; the check fails on failed, missing, second (answered, aborted, pending) requests, errors, Home landing, wrong camp | t/2731 | taxonomy-editor/smoke/topic-pages.smoke.mjs (11 tests, "gate: ..." arms); Playwright on the built app, runs in CI, not in my local node run |
| Multi-topic smoke: two fixture topics each serve their own pack by value; cross-pack 404 arms under an anonymous session | t/2307 | ci.yml "Multi-topic start" step (recorded and gated lines); runs in the CI test-container job, not in my local node run |
| The outage runbook says the fallback snapshot was removed | t/2692 | Not tested: one prose sentence in a runbook |
| The tracked taxonomy-snapshot stub is deleted | t/2690 | Not tested: removes a file nothing reads (ticket t/2690) |
| The feature PR template and one pr-landing.md line | t/2862 | Not tested: template and doc text |
| Re-cut conditions: holds kept, no deploy, no enqueue, fresh reviews and CI at this head | Lead t/2828#12, p/233#2053 | Not tested: process conditions, checked on the PR (labels, auto-merge null) |
