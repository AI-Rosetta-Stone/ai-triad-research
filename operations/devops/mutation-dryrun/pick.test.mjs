import { pick } from './pick.mjs';
import assert from 'node:assert/strict';
const log = [];
assert.deepEqual(pick([1, 3], 'x', log), [1, 6]);
assert.deepEqual(log, ['processed 2 items']);
assert.deepEqual(pick([1, 3], 'warn', []), [1, 6]);
assert.deepEqual(pick([5], 'warn', []), [], 'warn with one item is empty');
assert.deepEqual(pick([], 'x', []), []);
assert.throws(() => pick(null, 'x', []), /items are required here/);
const bad = { get length() { return 0; }, map() { throw new RangeError('boom'); } };
const log2 = [];
assert.throws(() => pick(bad, 'x', log2), RangeError);
assert.deepEqual(log2, ['failed to process']);
assert.deepEqual(pick([2, 3, 4], 'x', []), [2, 6, 8], 'boundary: 2 is not > 2');
// synchronize test 1
// synchronize test 2
