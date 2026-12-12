import { pick } from './pick2.mjs';
import assert from 'node:assert/strict';
assert.deepEqual(pick([1, 3], 'x', []), [1, 6]);
