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

Files: `common.ps1` (module import, caller with the Gemini schema workaround), `step1/3/4/5/6.ps1` (extraction, stance, E3, E2/E6), `export.ps1`/`import.ps1` (judge bridge), `p4.ps1`, `p9.ps1`, `v5run.ps1`, `v5export.ps1`; scorers `p1.py`, `p4score.py`, `p9score.py`, `ctrl.py`, `v5score.py`, `tally.py`; `records/` has verdicts and cost.json per judge invocation, the run ledger and the step results. The revision prompt is `../r5-pilot/variants/v5-cited-referents.prompt` (sha256 b1315c22acc9). `common.ps1` reads the API key from the user environment and never prints it.

## Later additions (2026-12-07)

| Rule | Result | Where |
|---|---|---|
| P3 stance precision | FAILED: disputes 23/60 = 0.383 (Wilson [0.271, 0.510], bar lower bound 0.70), supports 42/60 = 0.700 ([0.575, 0.801], bar 0.80). Judge claude-sonnet-5-5 plus my blind read of the 62 disagreements; the 58 agreements were not re-read. Seed 14131. Stipulated provenance. | t/1413#22; `records/p3/` |
| Stance prompt v2b | EXPLORATORY, tuned on its own items: disputes 0.40 to 0.42, supports 0.67 to 0.76; no pass. | t/1413#24; `stance-v2b.prompt` (sha256 e7f9cc9d88bf) |
| E4/E5 | completed on 4 of 12 documents; the driver hangs on 7 (the translation bridge dies after 'ready') and 1 was refused for NFC (fixed in #6201). Reruns wait for Shared Lib's CPU pin (#6203). | t/1413#20; `nfc.py`, `step7*.ps1` |
| P11 | 0.001656 USD per claim including E1 stance (0.000261); 0.001395 without E1; 177 to 230 with E1, 149 to 194 without (107,000 to 139,000 claims). Not decidable against 210 with E1. | t/1413#20; `p11.py` |

Pilot spend: about 5.07 of the 5.24 cap (t/1050#101 to #128). Remaining about 0.17, left unspent by the TL's ruling (p/140#439).
