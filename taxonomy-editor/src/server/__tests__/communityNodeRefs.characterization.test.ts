// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2560 (t/2446 follow-up, TL ruling (c) p/374#287): characterization pins for pruneUnknownNodeRefs in community.ts as it is
// on main, tests only, for the three behaviours communityDesktopAskPrune.test.ts leaves unread: a result with no node refs at
// all is accepted (not "all refs unknown"), a result whose refs are all known is returned as a copy with no WARN, and the one
// prune WARN (its count, its 20-id sample, its message).

import { describe, it, expect, afterEach, vi } from 'vitest';
import { pruneUnknownNodeRefs } from '../community/community.js';
import { log } from '../logger.js';
import type { InquiryResult } from '../../../../lib/inquiry/index.js';

afterEach(() => { vi.restoreAllMocks(); });

const asResult = (v: Record<string, unknown>) => v as unknown as InquiryResult;

describe('pruneUnknownNodeRefs (t/2560 pins)', () => {
  it('a result with no node refs at all is accepted unchanged, as a copy, with nothing dropped', () => {
    const warn = vi.spyOn(log.server, 'warn');
    const input = asResult({ question: 'Q?', camps: [{ verdict: 'v', nodes: [] }] });
    const out = pruneUnknownNodeRefs(input, new Set());
    expect(out).toEqual({ ok: true, result: input, droppedRefs: [] });
    expect(out.ok && out.result).not.toBe(input);
    expect(warn).not.toHaveBeenCalled();
  });

  it('all refs known: the result is returned as a copy and nothing is logged', () => {
    const warn = vi.spyOn(log.server, 'warn');
    const input = asResult({ refs: [{ nodeId: 'acc-beliefs-001' }, { nodeId: 'saf-desires-002' }] });
    const out = pruneUnknownNodeRefs(input, new Set(['acc-beliefs-001', 'saf-desires-002']));
    expect(out).toEqual({ ok: true, result: input, droppedRefs: [] });
    expect(out.ok && out.result).not.toBe(input);
    expect(warn).not.toHaveBeenCalled();
  });

  it('pruning logs one WARN with the count and the first 20 dropped ids', () => {
    const warn = vi.spyOn(log.server, 'warn');
    const unknown = Array.from({ length: 22 }, (_, i) => ({ nodeId: `zz-${i}` }));
    const input = asResult({ refs: [{ nodeId: 'acc-beliefs-001' }, ...unknown] });
    const out = pruneUnknownNodeRefs(input, new Set(['acc-beliefs-001']));
    expect(out.ok).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    const dropped = out.droppedRefs;
    expect(dropped).toHaveLength(22);
    expect(warn).toHaveBeenCalledWith({ count: 22, sample: dropped.slice(0, 20) }, 'Desktop Ask: pruning unknown nodeIds (F1 D3)');
    expect((out.ok && (out.result as unknown as { refs: unknown[] }).refs)).toEqual([{ nodeId: 'acc-beliefs-001' }]);
  });
});
