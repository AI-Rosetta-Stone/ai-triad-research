// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3826: a capitalised edit type or disposition in a reflection reply is read the same as a lower-case one.
import { describe, it, expect, vi } from 'vitest';

vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { applyReflectionChangeFields } from './reflectionInstructions';

describe('applyReflectionChangeFields letter case (t/3826)', () => {
  it('lower-cases the edit type and disposition the flow compares', () => {
    const read = applyReflectionChangeFields([
      { edit_type: 'QUALIFY', disposition: 'Edit_Existing', node_id: 'a' },
      { edit_type: ' Deprecate', node_id: 'b' },
      { edit_type: 'revise', disposition: 'PROPOSE_NEW', node_id: null },
    ], 'skeptic');
    expect(read.map(e => e.edit_type)).toEqual(['qualify', 'deprecate', 'revise']);
    expect(read.map(e => e.disposition)).toEqual(['edit_existing', undefined, 'propose_new']);
  });
});
