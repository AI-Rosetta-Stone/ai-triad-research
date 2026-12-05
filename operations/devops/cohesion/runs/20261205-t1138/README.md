# t/1138 Phase 0 replay run, 2026-12-05

Read-only, no model, $0. Source commit `87733994cb9403d17cacbbfe8b1492ece72bcd41` (origin/main when the run started, 2026-12-05 about 16:15 EST), config hash `f766f66c4540939c` (config/aitriad.json), seed 20261204, 200 random partitions, 1000 bootstrap resamples, 90% interval.

## Summary (replay-baselines.json)

- Nominated 18 (split 14, bad_split 2, merge 0, ceiling 2); watchlist files 59.
- Replay-eligible (baseline partition AND at least 8 held-out tickets, t/1138#2): **7**. Of those: pass **1**, fail **6**.
- Fewer than 10 eligible: per t/1138#2 the exit is "insufficient evidence" (the TL computes the exit; this file only reports).
- Synthetic suite: 16 of 16 tests pass, including the five known-answer cases (synthetic-suite.txt).

## Candidates

readCostChange = median cost under the baseline partition / median cost under the unpartitioned layout - 1 (negative is a saving). Pass = cut of at least 0.1 AND above the 95th-percentile cut of 200 size-matched random partitions (randomPercentile is where ours falls). "files" is the file count; the first file is shown.

| rank | id | kind | files | first file | train tickets | held-out tickets | eligible | verdict | readCostChange | interval90 | random pct |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 4a6d280d20d8 | bad_split | 10 | taxonomy-editor/src/renderer/bridge/chatStream.ts | 93 | 10 | yes | fail | -0.0115 | [-0.0115, 0.2272] | 100 |
| 2 | f09e570641e9 | split | 1 | taxonomy-editor/src/server/server.ts | 49 | 9 | yes | fail | -0.3521 | [-0.5328, -0.3521] | 55 |
| 3 | 725fcc790916 | split | 1 | taxonomy-editor/src/server/storage/githubAPIBackend.ts | 10 | 21 | yes | pass | -0.3293 | [-0.4979, -0.2663] | 100 |
| 4 | db61a9b0c9f6 | split | 1 | taxonomy-editor/src/renderer/bridge/web-bridge.ts | 35 | 6 | no | watchlist | - | - | - |
| 5 | 4b2a103917e2 | split | 1 | lib/debate/debateEngine.ts | 27 | 6 | no | watchlist | - | - | - |
| 6 | ea1d4e0353d4 | split | 1 | taxonomy-editor/src/renderer/components/taxonomy/NodeDetail.tsx | 21 | 6 | no | watchlist | - | - | - |
| 7 | f239300cc88c | split | 1 | taxonomy-editor/src/renderer/components/debate-workspace/DebateWorkspace.tsx | 19 | 9 | yes | fail | 0.0142 | [-0.1987, 0.0142] | 99 |
| 8 | 3fe418f6070f | split | 1 | taxonomy-editor/src/renderer/components/debate/DebateTab.tsx | 17 | 8 | yes | fail | -0.1306 | [-0.6907, -0.1306] | 90 |
| 9 | 2cff49004b6d | split | 1 | taxonomy-editor/src/server/ai/aiBackends.ts | 16 | 5 | no | watchlist | - | - | - |
| 10 | 0f3b5d8b9aa8 | ceiling | 1 | taxonomy-editor/src/renderer/hooks/useDebateStore/slices/clarificationSlice.ts | 15 | 4 | no | watchlist | - | - | - |
| 11 | 7393555edcb2 | split | 1 | taxonomy-editor/src/renderer/components/debate/NewDebateDialog.tsx | 12 | 11 | yes | fail | 0.1961 | [-0.7313, 0.1961] | 0 |
| 12 | 5547e129e8fb | split | 1 | lib/oped/generate.ts | 12 | 2 | no | watchlist | - | - | - |
| 13 | ee6efaeb57c7 | bad_split | 11 | lib/ai-client/cache-pricing-cli.ts | 45 | 2 | no | watchlist | - | - | - |
| 14 | 998b14f6da22 | split | 1 | lib/debate/cli.ts | 16 | 1 | no | watchlist | - | - | - |
| 15 | 1ac121582e8f | ceiling | 1 | taxonomy-editor/src/renderer/data/promptCatalog.ts | 9 | 1 | no | watchlist | - | - | - |
| 16 | 639ffbcb1c2e | split | 1 | taxonomy-editor/src/main/embeddings.ts | 10 | 1 | no | watchlist | - | - | - |
| 17 | 5fd067196136 | split | 1 | lib/debate/taxonomyRelevance.ts | 9 | 0 | no | watchlist | - | - | - |
| 18 | d011703f2346 | split | 1 | taxonomy-editor/src/renderer/App.tsx | 11 | 8 | yes | fail | -0.0461 | [-0.0461, -0.0461] | 100 |

## Reproduce

From a checkout at the commit above, with graphology 0.26.0 and graphology-communities-louvain 2.0.2 installed OUTSIDE the repo (they are not repo dependencies; louvain-adapter.mjs here is the same code as louvain.mjs loadGraphologyLouvain, with absolute import paths for the original machine that you must adjust):

```
REFACTOR_TOOLS_ROOT=<main checkout> node operations/devops/cohesion/collect.mjs --repo . --out-dir <run> --tools-root <main checkout> --backfill --fetch
node operations/devops/cohesion/nominate.mjs --signals <run>/signals.json --out-dir <run> --louvain-module <adapter.mjs>
node operations/devops/cohesion/replay-baselines.mjs --run-dir <run> --out <run>/replay-baselines.json
node --test operations/devops/cohesion/test/synthetic-suite.test.mjs
```

signals.json (4.8 MB, not committed) had sha256 03e50cf2f0d70bfe4ca7e992fbe793f2699097760625f4b004b36a70eea4e2f9; collect: 2740 source files, 93 at 800+ lines, 275 train PRs replaced by 1074 pre-squash commits (collect.log). Not checked: that a second collect run is byte-identical on the real history (the synthetic suite checks it on the fixture only).
