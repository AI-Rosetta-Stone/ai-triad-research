// t/3336: people and agents follow the dequeue alert's issue text, so it must name the approved enqueue script and give no
// gh CLI merge command, which arms auto-merge without the approval guard.
// Run: node --test operations/devops/merge-queue-dequeue-alert.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const yml = readFileSync(new URL('../../.github/workflows/merge-queue-dequeue-alert.yml', import.meta.url), 'utf8');

test('the batch issue text points to enqueue-pr, which exists, and offers no gh CLI merge command', () => {
  assert.match(yml, /node operations\/devops\/enqueue-pr\.mjs <owner>\/<repo> <N> --by=<your collaborator id>/);
  assert.ok(existsSync(new URL('./enqueue-pr.mjs', import.meta.url)));
  assert.doesNotMatch(yml, /gh\s+pr\s+merge/);
});
