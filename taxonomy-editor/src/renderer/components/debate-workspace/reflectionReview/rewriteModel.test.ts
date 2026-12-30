// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { isRewrite } from './rewriteModel';

const edit = (edit_type: string, node_id: string | null = 'acc-beliefs-001') => ({ edit_type, node_id }) as unknown as ReflectionEdit;

describe('isRewrite (t/3826)', () => {
  it('reads the type whatever its case, and never treats an unexpected word as a whole replacement', () => {
    for (const type of ['revise', 'qualify', 'QUALIFY', 'Revise', ' qualify ', 'refine']) expect(isRewrite(edit(type))).toBe(true);
  });
  it('leaves additions, retirements and edits without an item alone', () => {
    for (const type of ['add', 'ADD', 'deprecate', 'DEPRECATE']) expect(isRewrite(edit(type))).toBe(false);
    expect(isRewrite(edit('qualify', null))).toBe(false);
  });
});
