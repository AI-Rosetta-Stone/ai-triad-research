// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2365: the renderer keeps its own copy of the fetch-failed retry age because lib/debate/leadImagePick.ts imports node:crypto (via
// leadImage.ts) and must not enter the renderer bundle. This pins the copy to lib's constant so the two cannot drift.
import { describe, it, expect } from 'vitest';
import { FETCH_FAILED_RETRY_AFTER_MS as LIB } from '@lib/debate/leadImagePick';
import { FETCH_FAILED_RETRY_AFTER_MS as RENDERER } from './leadImageRun';

describe('fetch-failed retry age', () => {
  it('matches the lib constant', () => { expect(RENDERER).toBe(LIB); });
});
