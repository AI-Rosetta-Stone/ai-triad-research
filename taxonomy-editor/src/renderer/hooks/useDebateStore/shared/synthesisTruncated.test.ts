// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1895: a synthesis phase cut off at the output limit is reported, not parsed in silence.
import { describe, it, expect, vi } from 'vitest';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { warnSynthesisTruncated } from './diagnostics';

describe('warnSynthesisTruncated', () => {
  it('records a WARN naming the phase, model and debate, and adds a line to the debate warnings', () => {
    let state: any = { debateWarnings: [] };
    const get = () => state;
    const set = (p: any) => { state = { ...state, ...p }; };
    warnSynthesisTruncated(get, set, 'd1', 'Synthesis Phase 1: Extract', 'claude-opus-5-5');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', debate_id: 'd1', data: expect.objectContaining({ stopReason: 'max_tokens', model: 'claude-opus-5-5' }) }));
    expect(String(record.mock.calls[0][0].message)).toContain('Synthesis Phase 1: Extract');
    expect(state.debateWarnings.join(' ')).toContain('cut off at the output limit');
  });
});
