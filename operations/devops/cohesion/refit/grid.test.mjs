// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1138: the refit grid's pure rules (objective, tie-break, threshold override). runGrid itself is NOT tested here (no fixture run; Quality flagged this, a run that ignored the thresholds would pass).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { objectiveCount, pickWinner, withThresholds, MIN_TRAIN_TICKETS_GRID, MIN_MODULARITY_GRID, MIN_TRAIN_TICKETS_PROXY } from './grid.mjs';

const cand = (kind, trainTickets) => ({ kind, signals: { trainTickets } });

test('objective: partition kinds with at least 16 train tickets; ceiling and thin candidates do not count', () => {
  assert.equal(MIN_TRAIN_TICKETS_PROXY, 16);
  const cs = [cand('split', 16), cand('bad_split', 40), cand('merge', 15), cand('split', 8), cand('ceiling', 99), { kind: 'split' }];
  assert.equal(objectiveCount(cs), 2);
});

test('winner: most candidates, then higher minTrainTickets, then higher minModularity', () => {
  const cell = (t, m, objective) => ({ minTrainTickets: t, minModularity: m, objective });
  assert.deepEqual(pickWinner([cell(8, 0.3, 4), cell(3, 0.1, 6), cell(5, 0.2, 6)]), cell(5, 0.2, 6));
  assert.deepEqual(pickWinner([cell(5, 0.1, 6), cell(5, 0.3, 6), cell(4, 0.3, 6)]), cell(5, 0.3, 6));
});

test('the grid is exactly the declared 6 x 5 = 30 cells and withThresholds changes only the two parameters', () => {
  assert.deepEqual([...MIN_TRAIN_TICKETS_GRID], [3, 4, 5, 6, 7, 8]);
  assert.deepEqual([...MIN_MODULARITY_GRID], [0.1, 0.15, 0.2, 0.25, 0.3]);
  const base = { thresholds: { watchlist: { minTrainTickets: 8 }, split: { minModularity: 0.3, minLines: 800 }, merge: { minRatio: 0.6 } } };
  const c = withThresholds(base, 4, 0.15);
  assert.equal(c.thresholds.watchlist.minTrainTickets, 4);
  assert.equal(c.thresholds.split.minModularity, 0.15);
  assert.equal(c.thresholds.split.minLines, 800);
  assert.deepEqual(c.thresholds.merge, base.thresholds.merge);
  assert.equal(base.thresholds.watchlist.minTrainTickets, 8, 'the input config is not mutated');
});
