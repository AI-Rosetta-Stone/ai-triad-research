// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3516: inputs.push is `type: boolean`; `inputs.push == 'true'` compares a number with NaN and is always false, so the
// published-image smoke job was skipped on every workflow_dispatch build. The job's `if:` must stringify it first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const yaml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'container.yml'), 'utf8').replace(/\r\n/g, '\n');

test('smoke-published runs on a dispatch with push=true (boolean input is stringified before the compare)', () => {
  const job = yaml.split(/^  smoke-published:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
  const cond = job.match(/\n    if: \|\n((?:      .*\n)+)/)[1];
  assert.match(cond, /format\('\{0\}', inputs\.push\) == 'true'/);
  assert.doesNotMatch(cond, /(?<!, )inputs\.push == 'true'/);
});
