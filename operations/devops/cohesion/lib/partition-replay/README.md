# partition-replay

Scores a symbol partition of a file on held-out tickets (t/1132, Cohesion P0-2; spec section Validation). A general tool: ESM, node built-ins only, no AITriad imports.

```js
import { replayPartition } from './partition-replay.mjs';
const record = replayPartition({
  candidateId, partitionSource,        // echoed into the record
  symbols: [{ name, lines }],          // the file's top-level symbols
  refs: { runPhase: ['advancePhase'] },// symbol -> symbols it references directly (one hop)
  partition: [{ symbols: [...] }],     // the partition under test; must place every symbol exactly once
  before,                              // optional reference layout; default: the whole file as one part
  baselinePartition,                   // optional (Leiden): the partition must also beat it
  tickets: [{ id, symbols: [...] }],   // held-out tickets: the symbols each one edits
  model: { barrelLines, baselineBarrelLines, pairedTests: [{ path, lines }] },
  mode: 'split',                       // or 'merge'
  config,                              // REQUIRED, no defaults: every key in CONFIG_KEYS (below)
});
```

## Cost model

For one ticket under one layout, the parts opened are the parts holding an edited symbol, plus the parts holding a symbol an edited symbol references directly (one hop, no transitive closure). Then:

```
linesRead   = lines of the parts opened + barrel lines + paired-test lines
filesOpened = parts opened + 1 if the barrel has lines + paired-test files
cost        = linesRead + openChargeLines * filesOpened
```

Part lines are the sum of the symbols' lines in that part. `baselineBarrelLines` defaults to 0 when `before` is omitted (the unsplit file has no barrel; charging it one inflates every cut) and to `barrelLines` when `before` is given (a merge: the files exist today). Paired tests are the same for every layout. Every number comes from `config` (`DEFAULT_CONFIG`: open charge 50, minimum 8 tickets, 10% cut, 200 random partitions, 95th percentile, 1000 bootstrap resamples, 90% interval, seed).

Worked case: symbols a=10, b=20, c=30, d=40; parts {a,b} and {c,d}; barrel 3; one test of 7; charge 50. A ticket editing `a` costs 30 + 3 + 7 = 40 lines and 3 files: 190. Unpartitioned (no barrel) it is 100 + 7 = 107 lines and 2 files: 207.

## Rules

- `readCostChange` = median cost under the partition / median cost under the reference layout, minus 1 (negative is a saving). Medians are over tickets.
- **Random partitions.** 200 seeded shuffles of the symbols into the same number of parts, line-size-matched: each part is filled toward the proposal's line budget for that part (a symbol is added while the part stays within +10% of the budget; it stops at the budget; the last part takes the rest; every part gets a symbol). Symbols too coarse to fit can leave a part outside +-10% (best effort). Each gets the same cost and `readCostChange`. `randomPercentile` is the share of random partitions whose cut is strictly smaller than ours.
- **Pass** (split) = cut of at least `minMedianCut` AND our cut strictly above the 95th-percentile (nearest rank) cut of the random partitions AND, when `baselinePartition` is given, a strictly lower cost than the baseline partition (`beatsBaseline`). Otherwise `fail`.
- **Merge** (`mode: 'merge'`, give `before` as the separate files and `symbols` covering the whole family): the split rule above, AND median files opened falls AND median lines read does not rise. A one-part partition has no beatable random alternative (WARN), so a merge is scored as the merged layout of the family, e.g. [X, Y+Z].
- **Floor.** Fewer than `minTickets` scorable held-out tickets: `verdict: "watchlist"`, the statistics are null, a WARN is written.
- **Interval.** `interval90` is a bootstrap over tickets (seeded, 1000 resamples) of `readCostChange`, 5th to 95th percentile.
- **Determinism.** The only randomness is a mulberry32 PRNG seeded from `config.seed`; the same input gives byte-identical output. Rounding is to 4 decimals.

## Output

The spec's Replay result record: `candidateId, partitionSource, heldOutTickets, readCostChange, interval90, randomPercentile, beatsBaseline, verdict` (`pass | fail | watchlist`), plus a `detail` object (median costs, random threshold and median cut, baseline partition's change, seed). Strip `detail` if a schema forbids extra fields.

## Errors and WARNs

A partition that misses, repeats or invents a symbol, a bad symbol table or a bad config throws an `ActionableError` (Goal / Problem / Location / Next Steps; see docs/error-handling.md). Tickets or refs naming unknown symbols, tickets left empty, and the watchlist floor are skipped with a `WARN` on stderr (`warn` option to capture).

## Tests

`node --test operations/devops/cohesion/lib/partition-replay/partition-replay.test.mjs`
