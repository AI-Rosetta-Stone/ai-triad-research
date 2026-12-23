// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1849: the Diagnostics entry detail as a host-able component (the workspace's How (details) > Transcript row).
import { renderWithTopic } from '../../topic/testing';
import React from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DebateSession } from '../../types/debate';

vi.mock('@bridge', () => ({
  api: {
    loadTaxonomyFile: vi.fn().mockResolvedValue(null), loadPolicyRegistry: vi.fn().mockResolvedValue(null), loadEdges: vi.fn().mockResolvedValue(null),
    onReloadTaxonomy: vi.fn().mockReturnValue(() => {}), clipboardWriteText: vi.fn(),
  },
  isElectronMode: () => true,
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { EntryDetail, entryLabel, isEntryTab, HOSTED_ENTRY_ENGINE_TABS, ENTRY_TABS, ENGINE_DETAILS_NOTE } from './entryDetail';

const T = '2026-01-01T00:00:00.000Z';
const WORDS = Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ');

function bare(): DebateSession {
  return {
    id: 'd1', title: 'T', created_at: T, updated_at: T, phase: 'debate', topic: { original: 'q', refined: null, final: 'q' },
    transcript: [
      { id: 'e1', timestamp: T, type: 'statement', speaker: 'accelerationist', content: WORDS, taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'because' }] },
      { id: 'e2', timestamp: T, type: 'statement', speaker: 'safetyist', content: 'Slow down.', taxonomy_refs: [] },
      { id: 'e3', timestamp: T, type: 'statement', speaker: 'skeptic', content: 'Prove it.', taxonomy_refs: [] },
    ],
    context_summaries: [],
  } as unknown as DebateSession;
}
/** Desktop-shaped: stage diagnostics with prompts, so the Engine-class tabs have data. */
function rich(): DebateSession {
  const d = bare() as unknown as Record<string, unknown>;
  d.diagnostics = { entries: { e1: { stage_diagnostics: [
    { stage: 'brief', prompt: 'BRIEF PROMPT', raw_response: '{}', work_product: { x: 1 } },
    { stage: 'plan', prompt: 'PLAN PROMPT', raw_response: '{}', work_product: { y: 1 } },
    { stage: 'draft', prompt: 'DRAFT PROMPT', raw_response: '{}', work_product: { z: 1 } },
  ] } } };
  return d as unknown as DebateSession;
}

/** A system entry with no details data, followed by a debater turn that carries the moderator trace: only Engine-class data to show. */
function systemWithTrace(): DebateSession {
  const d = bare();
  d.transcript = [
    { id: 's1', timestamp: T, type: 'system', speaker: 'system', content: '', taxonomy_refs: [] },
    { id: 'e1', timestamp: T, type: 'statement', speaker: 'safetyist', content: 'Slow down.', taxonomy_refs: [], metadata: { moderator_trace: { selected: 'safetyist', selection_reason: 'MODSECRET reason', selection_prompt: 'MODSECRET prompt' } } },
  ] as unknown as DebateSession['transcript'];
  return d;
}

beforeAll(async () => { await import('./EntryDetailHost'); }, 120000);

const tabNames = (c: HTMLElement) => [...c.querySelectorAll('.edr-tab-bar > button')].map(b => b.textContent?.replace(/\(\d+\)|∅|⚠/g, '').trim());
async function mount(ui: React.ReactElement) {
  const r = renderWithTopic(ui);
  await waitFor(() => expect(r.container.querySelector('.edr-root, [role="note"]')).not.toBeNull(), { timeout: 10000 });
  return r;
}

describe('EntryDetail in a plain div host', () => {
  it.each([['rich', rich], ['bare', bare]] as const)('%s fixture, workspace host, desktop: the header and the Engine tabs show', async (_n, make) => {
    const { container } = await mount(<div><EntryDetail debate={make()} entryId="e1" host="workspace" hosted={false} /></div>);
    expect(container.querySelector('.edr-stmt-badge')?.textContent).toBe('S1');
    expect(container.querySelector('.edr-hidden-tabs-note')).toBeNull();
    if (_n === 'rich') expect(tabNames(container)).toEqual(expect.arrayContaining(['Brief', 'Plan', 'Draft']));
  });

  it.each([['rich', rich], ['bare', bare]] as const)('%s fixture, hosted: no Engine-class tab, one note', async (_n, make) => {
    const { container } = await mount(<div><EntryDetail debate={make()} entryId="e1" host="workspace" hosted /></div>);
    expect(container.querySelectorAll('.edr-hidden-tabs-note')).toHaveLength(1);
    expect(container.querySelector('.edr-hidden-tabs-note')?.textContent).toBe(ENGINE_DETAILS_NOTE);
    const names = tabNames(container);
    for (const hidden of ['Brief', 'Plan', 'Draft', 'Moderator-Pre', 'Lookahead', 'Cite', 'Exclusion', 'Affect']) expect(names).not.toContain(hidden);
    // the overflow menu offers only the non-Engine rest
    const more = container.querySelector('.overflow-menu__trigger') as HTMLElement;
    expect(more).not.toBeNull();
    await userEvent.click(more);
    const items = screen.getAllByRole('menuitem').map(i => i.textContent);
    expect(items.length).toBeGreaterThan(0);
    for (const hidden of ['Lookahead', 'Cite', 'Exclusion', 'Affect', 'Moderator-Pre']) expect(items.join('|')).not.toContain(hidden);
    expect(container.textContent).not.toContain('BRIEF PROMPT');
    expect(container.textContent).not.toContain('DRAFT PROMPT');
  });

  it('hosted: a hidden Engine tab never becomes the active tab, nothing of the moderator trace renders, and Copy is absent', async () => {
    for (const initialTab of [undefined, 'moderator', 'draft'] as const) {
      const onTab = vi.fn();
      const { container, unmount } = await mount(<EntryDetail debate={systemWithTrace()} entryId="s1" host="workspace" hosted initialTab={initialTab} onTabChange={onTab} />);
      expect(container.textContent).not.toContain('MODSECRET');
      expect(container.textContent).not.toContain('Moderator Deliberation');
      expect(container.querySelector('.edr-tab-copy-btn')?.textContent ?? null).not.toBe('Copy');
      if (initialTab) expect(onTab).toHaveBeenCalledWith('details'); // the host replaces a hidden ?tab=
      unmount();
    }
  });

  it('hosted with stage diagnostics: a hidden initialTab (brief, moderator) opens details, and no hidden content renders', async () => {
    const d = rich();
    (d.transcript[0] as { metadata?: unknown }).metadata = { moderator_trace: { selected: 'accelerationist', selection_reason: 'MODSECRET reason', selection_prompt: 'MODSECRET prompt' } };
    for (const initialTab of ['brief', 'moderator'] as const) {
      const onTab = vi.fn();
      const { container, unmount } = await mount(<EntryDetail debate={d} entryId="e1" host="workspace" hosted initialTab={initialTab} onTabChange={onTab} />);
      expect(onTab).toHaveBeenCalledWith('details');
      for (const secret of ['BRIEF PROMPT', 'PLAN PROMPT', 'DRAFT PROMPT', 'MODSECRET']) expect(container.textContent).not.toContain(secret);
      // the active tab button is the one with the raised z-index; it is Overview (the details tab)
      const active = [...container.querySelectorAll<HTMLElement>('.edr-tab-bar > button')].find(b => b.style.zIndex === '2');
      expect(active?.textContent).toMatch(/^Overview/);
      unmount();
    }
  });

  it('hosted, an entry whose Overview has no data does not fall back onto a hidden Engine tab (the pick runs on the filtered tabs)', async () => {
    const d = rich();
    // extracted_claims present: no pipeline-error detail, so Overview is empty and the fallback must choose among the visible tabs
    (d.diagnostics!.entries.e1 as unknown as Record<string, unknown>).extracted_claims = { accepted: [], rejected: [] };
    (d.transcript[0] as { metadata?: unknown }).metadata = { moderator_trace: { selected: 'accelerationist', selection_prompt: 'MODSECRET prompt' } };
    const onTab = vi.fn();
    const { container } = await mount(<EntryDetail debate={d} entryId="e1" host="workspace" hosted initialTab="brief" onTabChange={onTab} />);
    for (const secret of ['BRIEF PROMPT', 'PLAN PROMPT', 'DRAFT PROMPT', 'MODSECRET']) expect(container.textContent).not.toContain(secret);
    const active = [...container.querySelectorAll<HTMLElement>('.edr-tab-bar > button')].find(b => b.style.zIndex === '2');
    expect(active?.textContent).toMatch(/^(Claims|Taxonomy Refs)/);
  });

  it('the entry header names a debate-written entry by its role: Rapporteur for a synthesis, never System (t/2463)', async () => {
    const d = bare();
    d.transcript = [{ id: 'y1', timestamp: T, type: 'synthesis', speaker: 'system', content: 'Summary text', taxonomy_refs: [] }] as unknown as DebateSession['transcript'];
    const { container } = await mount(<EntryDetail debate={d} entryId="y1" host="workspace" hosted={false} />);
    expect(container.querySelector('.edr-speaker')?.textContent).toBe('Rapporteur');
    expect(container.textContent).not.toContain('System');
  });

  it('desktop: the same entry still shows the proxied moderator trace (the hosted rule is not global)', async () => {
    const { container } = await mount(<EntryDetail debate={systemWithTrace()} entryId="s1" host="workspace" hosted={false} />);
    expect(container.textContent).toContain('Moderator Deliberation');
  });

  it('the hosted Engine list is the one source: every id is a real entry tab and the public tabs are not in it', () => {
    for (const id of HOSTED_ENTRY_ENGINE_TABS) expect(ENTRY_TABS).toContain(id);
    for (const id of ['details', 'claims', 'evidence', 'citations', 'tax-refs'] as const) expect(HOSTED_ENTRY_ENGINE_TABS).not.toContain(id);
  });

  it('Prev and Next call onSelectEntry with the neighbouring entry', async () => {
    const onSelect = vi.fn();
    const { container } = await mount(<EntryDetail debate={bare()} entryId="e2" host="workspace" hosted onSelectEntry={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: /Prev/ }));
    expect(onSelect).toHaveBeenLastCalledWith('e1');
    await userEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(onSelect).toHaveBeenLastCalledWith('e3');
    expect(container.querySelector('.edr-stmt-badge')?.textContent).toBe('S2');
  });

  it('initialTab opens that tab and onTabChange reports the pick', async () => {
    const onTab = vi.fn();
    const { container } = await mount(<EntryDetail debate={bare()} entryId="e1" host="workspace" hosted={false} initialTab="tax-refs" onTabChange={onTab} />);
    await waitFor(() => expect(container.textContent).toContain('acc-beliefs-001'));
    expect(onTab).not.toHaveBeenCalled(); // opening on the deep-linked tab is not a change
    await userEvent.click([...container.querySelectorAll('.edr-tab-bar > button')].find(b => /Draft/.test(b.textContent ?? ''))!);
    expect(onTab).toHaveBeenLastCalledWith('draft');
  });

  it('a hidden initialTab on hosted opens details', async () => {
    const { container } = await mount(<EntryDetail debate={bare()} entryId="e1" host="workspace" hosted initialTab="draft" />);
    expect(container.querySelector('.edr-tab-bar')).not.toBeNull();
    expect(tabNames(container)).not.toContain('Draft');
  });

  it('an entry id that is not in the debate shows one line', async () => {
    const { container } = await mount(<EntryDetail debate={bare()} entryId="nope" host="workspace" hosted />);
    expect(container.textContent).toBe('This entry is not in this debate.');
  });

  it('the workspace host has no Prompt Diff jump even when stage prompts exist', async () => {
    const { container } = await mount(<EntryDetail debate={rich()} entryId="e1" host="workspace" hosted={false} />);
    expect(screen.queryByRole('button', { name: 'Prompt Diff' })).toBeNull();
    expect(container.querySelector('.edr-prompt-diff-btn')).toBeNull();
  });
});

describe('the window Back button', () => {
  it('shows in the window host and is dropped in the workspace host (which has its own Back to transcript list)', async () => {
    const w = await mount(<EntryDetail debate={bare()} entryId="e1" host="window" hosted={false} />);
    expect(w.container.querySelector('.edr-back-btn')).not.toBeNull();
    w.unmount();
    const ws = await mount(<EntryDetail debate={bare()} entryId="e1" host="workspace" hosted={false} />);
    expect(ws.container.querySelector('.edr-back-btn')).toBeNull();
    expect(screen.getByRole('button', { name: /Prev/ })).toBeTruthy();
  });
});

describe('entryLabel and isEntryTab', () => {
  it('labels an entry with its statement number and speaker; unknown id is null', () => {
    expect(entryLabel(bare(), 'e1')).toBe('S1 · Accelerationist');
    expect(entryLabel(bare(), 'e3')).toBe('S3 · Skeptic');
    expect(entryLabel(bare(), 'zz')).toBeNull();
  });

  it('a debate-written entry is labelled by its role, never System (t/2463)', () => {
    const d = bare();
    d.transcript = [
      { id: 's1', timestamp: T, type: 'system', speaker: 'system', content: '', taxonomy_refs: [] },
      { id: 's2', timestamp: T, type: 'synthesis', speaker: 'system', content: '', taxonomy_refs: [] },
      { id: 's3', timestamp: T, type: 'fact-check', speaker: 'system', content: '', taxonomy_refs: [] },
      { id: 's4', timestamp: T, type: 'statement', speaker: 'moderator', content: '', taxonomy_refs: [] },
    ] as unknown as DebateSession['transcript'];
    expect(['s1', 's2', 's3', 's4'].map(id => entryLabel(d, id))).toEqual(['S1 · Moderator', 'S2 · Rapporteur', 'S3 · Fact-checker', 'S4 · Moderator']);
  });
  it('isEntryTab accepts the 13 tabs and nothing else', () => {
    expect(ENTRY_TABS.every(isEntryTab)).toBe(true);
    expect(isEntryTab('bogus')).toBe(false);
    expect(isEntryTab(undefined)).toBe(false);
  });
});
