// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1357: PowerShell comments with non-ASCII characters (an arrow, an em dash, an emoji) must come through measure.mjs's comment reader.
// pwsh writes stdout in the console code page unless told otherwise; on Windows the character came out as 0x1A and JSON.parse threw
// "Bad control character", which aborted verify.mjs on scripts/AITriad/Private/Invoke-PolarityGatePass.ps1.
// Run: node --test operations/devops/refactorer/measure-ps-comments.test.mjs   (needs pwsh on PATH)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { commentLines } from './measure.mjs';

const HAS_PWSH = spawnSync(process.env.AITRIAD_PWSH || 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).status === 0;
const needPwsh = { skip: !HAS_PWSH && 'pwsh is not on PATH' };

test('a PowerShell file with non-ASCII characters in its comments is read, text intact', needPwsh, async () => {
  const src = '# arrow → and dash — here\nfunction F {\n  <# block § 😀 #>\n  1\n}\n';
  const rows = await commentLines('.', 'x.ps1', src);
  const text = JSON.stringify(rows);
  assert.ok(text.includes('→') && text.includes('—'), `the line comment survives: ${text}`);
  assert.ok(text.includes('§'), `the block comment survives: ${text}`);
  assert.equal(rows.length >= 2, true, 'both comments are returned');
});
