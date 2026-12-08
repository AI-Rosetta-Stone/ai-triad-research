// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1602 (Quality survivors on #6355): the Terms rows hook: the registry cache and its TTL, the bridge guard, no scan without turns,
// the bounded mention cache, synthesis-only rows last, and the failure and Try again path.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { GlossaryProvider } from './GlossaryContext';
import { TermsRowsProvider, resetTermsCaches, useTermsRows } from './TermsRowsContext';

const bridge: Record<string, unknown> = {};
let bridgeValue: Record<string, unknown> | null = bridge;
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridgeValue }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const findMentions = vi.fn();
vi.mock('@lib/debate/entityMentions', async () => {
  const actual = await vi.importActual<typeof import('@lib/debate/entityMentions')>('@lib/debate/entityMentions');
  return { ...actual, findEntityMentionsAsync: (...a: unknown[]) => findMentions(...a) };
});

const listEntityRegistry = vi.fn();
const mention = (entityId: string, over: Record<string, unknown> = {}) => ({ entityId, name: entityId, type: 'person', turns: [1], count: 1, inSynthesis: false, ...over });
const texts = [{ turn: 0, text: 'one' }, { turn: 1, text: 'two' }];

function wrapperFor(debateId: string, turnTexts = texts) {
  return ({ children }: { children: ReactNode }) => (
    <GlossaryProvider debateId={debateId} generated={[]} community={false}>
      <TermsRowsProvider turnTexts={turnTexts}>{children}</TermsRowsProvider>
    </GlossaryProvider>
  );
}
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
async function mountAndSettle(debateId: string, turnTexts = texts) {
  const h = renderHook(() => useTermsRows(), { wrapper: wrapperFor(debateId, turnTexts) });
  await settle();
  return h;
}

let now = 1_000_000;
beforeEach(() => {
  resetTermsCaches();
  bridgeValue = bridge;
  listEntityRegistry.mockReset().mockResolvedValue([{ id: 'p1' }]);
  findMentions.mockReset().mockResolvedValue([]);
  bridge.listEntityRegistry = listEntityRegistry;
  bridge.loadDebateGlossary = vi.fn().mockResolvedValue({ glossary: null, version: '' });
  bridge.saveDebateGlossary = vi.fn();
  bridge.entityInfo = vi.fn().mockResolvedValue(null);
  bridge.entityName = vi.fn();
  now = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('useTermsRows scan', () => {
  it('fetches the registry once while it is fresh, and again after the TTL', async () => {
    await mountAndSettle('d1');
    await mountAndSettle('d2');
    expect(listEntityRegistry).toHaveBeenCalledTimes(1);
    now += 10 * 60 * 1000 - 1;
    await mountAndSettle('d3');
    expect(listEntityRegistry).toHaveBeenCalledTimes(1);
    now += 2;
    await mountAndSettle('d4');
    expect(listEntityRegistry).toHaveBeenCalledTimes(2);
  });

  it('a bridge that cannot list the registry leaves the glossary rows alone, with no scan and no failure', async () => {
    delete bridge.listEntityRegistry;
    const { result } = await mountAndSettle('d1');
    expect(findMentions).not.toHaveBeenCalled();
    expect(result.current?.looking).toBe(false);
    expect(result.current?.lookupFailed).toBe(false);
  });

  it('no bridge at all behaves the same', async () => {
    bridgeValue = null;
    const { result } = await mountAndSettle('d1');
    expect(findMentions).not.toHaveBeenCalled();
    expect(result.current?.rows).toEqual([]);
    expect(result.current?.lookupFailed).toBe(false);
  });

  it('a debate with no turns is not scanned and does not fetch the registry', async () => {
    const { result } = await mountAndSettle('d1', []);
    expect(listEntityRegistry).not.toHaveBeenCalled();
    expect(findMentions).not.toHaveBeenCalled();
    expect(result.current?.looking).toBe(false);
  });

  it('reuses a scan of the same debate, and forgets the oldest after eight', async () => {
    await mountAndSettle('d1');
    await mountAndSettle('d1');
    expect(findMentions).toHaveBeenCalledTimes(1);
    for (let i = 2; i <= 8; i++) await mountAndSettle(`d${i}`);
    expect(findMentions).toHaveBeenCalledTimes(8);
    await mountAndSettle('d1');
    expect(findMentions).toHaveBeenCalledTimes(8);
    await mountAndSettle('d9');
    expect(findMentions).toHaveBeenCalledTimes(9);
    await mountAndSettle('d1');
    expect(findMentions).toHaveBeenCalledTimes(10);
  });

  it('lists a person only the synthesis mentions after the people the turns mention', async () => {
    findMentions.mockResolvedValue([
      mention('syn-only', { name: 'Aaa', turns: [], inSynthesis: true }),
      mention('late', { name: 'Zzz', turns: [1] }),
    ]);
    const { result } = await mountAndSettle('d1');
    expect(result.current?.rows.map(r => r.name)).toEqual(['Zzz', 'Aaa']);
  });

  it('reports looking while the scan runs and not after it settles', async () => {
    let finish: (m: unknown[]) => void = () => {};
    findMentions.mockReturnValue(new Promise<unknown[]>(res => { finish = res; }));
    const { result } = await mountAndSettle('d1');
    expect(result.current?.looking).toBe(true);
    await act(async () => { finish([]); await new Promise(r => setTimeout(r, 0)); });
    expect(result.current?.looking).toBe(false);
  });

  it('a failed scan sets lookupFailed, and retry fetches the registry again', async () => {
    findMentions.mockRejectedValueOnce(new Error('scan broke'));
    const { result } = await mountAndSettle('d1');
    expect(result.current?.lookupFailed).toBe(true);
    expect(result.current?.looking).toBe(false);
    expect(listEntityRegistry).toHaveBeenCalledTimes(1);
    act(() => { result.current?.retry(); });
    await settle();
    expect(listEntityRegistry).toHaveBeenCalledTimes(2);
    expect(result.current?.lookupFailed).toBe(false);
  });
});
