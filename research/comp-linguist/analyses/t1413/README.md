# t/1413: reprocessing pilot, 12 documents (run 20261207T020000Z-c1a413)

Scripts and result files of the pilot (Comp-Linguist, 2026-12-06/07). The claims themselves are not here: they go to the data repos (t/1413#2, #3). Spend log: t/1050#101 to #122. **Provenance class: observed** for counts and costs; every judge figure rests on the frozen judge (prompt 3c02e9ff03fe), whose blind spot is stated in t/1461 (mutations caught 0.896 against the 0.95 rule; removed reporting frames and removed conditions are under-detected).

| Rule | Result | Where |
|---|---|---|
| P1 v2 as run | FAILED: 349/431 = 0.810 first pass on the 4 judged documents (bar 0.876); arm A re-judged 367/404 = 0.908 | t/1413#7, #10, #12 |
| P1 revised (v5) | PASSED: 433/464 = 0.933, clustered CI [0.756, 0.970], one judge draw | t/1413#17 |
| P2 | passed: dropped 4.2%, traceable 100% | t/1413#7 |
| P4 | small tier chosen: macro-F1 0.740 vs 0.729 (n=90) | t/1413#5 |
| P9 | passed: median overlap 0.753, min 0.629, agreement 0.947/0.974/0.959 | t/1413#7 |
| Batch test | not batch-dependent by the fixed rule (11 of 16 repeats, needed 12) | t/1413#14 |

Files: `common.ps1` (module import, caller with the Gemini schema workaround), `step1/3/4/5/6.ps1` (extraction, stance, E3, E2/E6), `export.ps1`/`import.ps1` (judge bridge), `p4.ps1`, `p9.ps1`, `v5run.ps1`, `v5export.ps1`; scorers `p1.py`, `p4score.py`, `p9score.py`, `ctrl.py`, `v5score.py`, `tally.py`; `results/` has verdicts and cost.json per judge invocation, the run ledger and the step results. The revision prompt is `../r5-pilot/variants/v5-cited-referents.prompt` (sha256 b1315c22acc9). `common.ps1` reads the API key from the user environment and never prints it.
