// t/1863: the renderer keeps a copy of the server's pinned public-debate fixture (depcruise forbids importing it from
// src/server). Reading the file is not an import, so this test is what stops the two drifting apart.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (...p: string[]) => readFileSync(join(__dirname, ...p), 'utf-8').replace(/\r\n/g, '\n');

describe('communityDebatePublicExample.json', () => {
  it('the renderer copy is byte-for-byte the server fixture', () => {
    expect(read('__fixtures__', 'communityDebatePublicExample.json'))
      .toBe(read('..', '..', '..', 'server', '__tests__', 'fixtures', 'communityDebatePublicExample.json'));
  });
});
