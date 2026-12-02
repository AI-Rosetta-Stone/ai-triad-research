// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/723 (TaxonomyServer p/74#78): the server blocks /api/nli/* for anonymous callers, so the Steelman NLI check
// is not requested for an anonymous session (it fired about 15 times per Quick Take, each a 403).
// Harness FIRST so its hoisted mocks register before the store.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeSession, mockApi } from './storeTestHarness';
import { runSteelmanValidation } from '../shared/argumentNetwork';
import { resetAnonRouteGateForTests } from '../../../utils/anonRouteGate';

function node() {
  return { id: 'n1', text: 'steelman text', steelman_of: 'safetyist' } as never;
}
const debate = makeSession({ phase: 'debate' }) as never;
const get = () => ({ activeDebate: { commitments: { safetyist: { asserted: ['a claim', 'another claim'] } } } });

describe('Steelman NLI check and anonymous sessions (t/723)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAnonRouteGateForTests();
  });

  it('anonymous: no /api/nli request, and the node gets an honest unchecked verdict', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(true);
    const n = node() as { steelman_check?: { verdict: string; reason: string } };
    await runSteelmanValidation([n as never], get, vi.fn(), 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).not.toHaveBeenCalled();
    expect(n.steelman_check).toEqual({ verdict: 'unchecked', reason: 'The steelman check needs a signed-in session' });
  });

  it('signed in: the NLI check is requested as before', async () => {
    mockApi.checkAnonymousSession.mockResolvedValue(false);
    mockApi.nliClassify.mockResolvedValue({ results: [{ nli_entailment: 0.9 }, { nli_entailment: 0.8 }] });
    const n = node() as { steelman_check?: { verdict: string } };
    await runSteelmanValidation([n as never], get, vi.fn(), 'accelerationist' as never, debate);
    expect(mockApi.nliClassify).toHaveBeenCalledTimes(1);
    expect(n.steelman_check?.verdict).not.toBe('unchecked');
  });
});
