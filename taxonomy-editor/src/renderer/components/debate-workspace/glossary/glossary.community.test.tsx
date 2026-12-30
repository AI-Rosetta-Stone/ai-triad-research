// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (t/1524#26): a community debate is read-only for a non-admin and editable for an admin (t/1567), and a stale load never overwrites the current debate's.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import { GlossaryProvider, useGlossary } from './GlossaryContext';
import { GlossaryScope, GlossaryTermsButton } from './GlossaryHost';
import { CampText } from '../campText';
import type { DebateGlossaryEntry } from './types';
import { useDebateStore } from '../../../hooks/useDebateStore';

const { admin } = vi.hoisted(() => ({ admin: { on: true } }));
const bridge = { loadDebateGlossary: vi.fn(), saveDebateGlossary: vi.fn(), draftGlossaryDefinition: vi.fn(), findSimilarEntities: vi.fn() };
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));
vi.mock('../../../hooks/useIsAdmin', () => ({ useIsAdmin: () => admin.on }));

const entry = (id: string, term: string): DebateGlossaryEntry => ({
  id, term, aliases: [], kind: 'text', definition: 'D.', origin: 'admin', source_turns: [1], updated_at: '2026-12-07T00:00:00Z',
});

beforeEach(() => { Object.values(bridge).forEach(f => f.mockReset()); admin.on = true; });

describe('community debates', () => {
  const view = (community: boolean) => (
    <GlossaryScope debate={{ id: 'd1', glossary: { entries: [entry('g-a', 'alpha')] } } as never} community={community}>
      <GlossaryTermsButton />
      <p><CampText glossary text="alpha here" /></p>
    </GlossaryScope>
  );
  it('keeps the marks but shows no Terms button to a non-admin on a community debate; an own debate has it', async () => {
    admin.on = false;
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [entry('g-a', 'alpha')] }, version: '' });
    const { container, unmount } = render(view(true));
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('button.glossary-term-trigger')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Manage terms/ })).toBeNull();
    unmount();
    admin.on = true;
    render(view(false));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button', { name: /^Manage terms/ })).toBeInTheDocument();
  });
  it('an admin gets the Terms button on a community debate too', async () => {
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [entry('g-a', 'alpha')] }, version: '3', generated: [] });
    render(view(true));
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button', { name: /^Manage terms/ })).toBeInTheDocument();
  });
  it('saves a community admin edit with { community: true }, and an own debate with no option', async () => {
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: '4' });
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [] }, version: '3', generated: [] });
    let save!: (e: DebateGlossaryEntry[]) => Promise<string>;
    const Grab = () => { save = useGlossary()!.saveAdmin; return null; };
    const { unmount } = render(<GlossaryProvider debateId="d1" generated={[]} community><Grab /></GlossaryProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await save([entry('g-a', 'alpha')]); });
    expect(bridge.saveDebateGlossary).toHaveBeenCalledWith('d1', expect.objectContaining({ entries: [expect.objectContaining({ id: 'g-a' })] }), '3', { community: true });
    unmount();
    bridge.saveDebateGlossary.mockClear();
    render(<GlossaryProvider debateId="d1" generated={[]} community={false}><Grab /></GlossaryProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await save([entry('g-a', 'alpha')]); });
    expect(bridge.saveDebateGlossary).toHaveBeenCalledWith('d1', expect.anything(), '3', undefined);
  });
  it('a community flag that changes between renders is used by the next save (saveAdmin deps)', async () => {
    bridge.saveDebateGlossary.mockResolvedValue({ newVersion: '5' });
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [] }, version: '', generated: [] });
    let save!: (e: DebateGlossaryEntry[]) => Promise<string>;
    const Grab = () => { save = useGlossary()!.saveAdmin; return null; };
    const { rerender } = render(<GlossaryProvider debateId="d1" generated={[]} community={false}><Grab /></GlossaryProvider>);
    await act(async () => { await Promise.resolve(); });
    rerender(<GlossaryProvider debateId="d1" generated={[]} community><Grab /></GlossaryProvider>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await save([entry('g-a', 'alpha')]); });
    expect(bridge.saveDebateGlossary).toHaveBeenLastCalledWith('d1', expect.anything(), expect.anything(), { community: true });
  });
  it('asks the bridge for the community read', async () => {
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [] }, version: '' });
    render(view(true));
    await act(async () => { await Promise.resolve(); });
    expect(bridge.loadDebateGlossary).toHaveBeenCalledWith('d1', { community: true });
  });
});

function Probe() { const g = useGlossary(); return <span data-testid="p">{g ? `${g.debateId}:${g.admin.map(e => e.term).join(',')}` : 'none'}</span>; }

describe('stale-response guard', () => {
  it('ignores a load that resolves after the debate changed', async () => {
    let resolveOld!: (v: unknown) => void;
    bridge.loadDebateGlossary.mockImplementation((id: string) => id === 'old'
      ? new Promise(r => { resolveOld = r; })
      : Promise.resolve({ admin: { schema_version: 1, debate_id: 'new', entries: [entry('g-new', 'newterm')] }, version: 'v2' }));
    const { rerender } = render(<GlossaryProvider debateId="old" generated={[]} community={false}><Probe /></GlossaryProvider>);
    rerender(<GlossaryProvider debateId="new" generated={[]} community={false}><Probe /></GlossaryProvider>);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    expect(screen.getByTestId('p').textContent).toBe('new:newterm');
    await act(async () => { resolveOld({ admin: { schema_version: 1, debate_id: 'old', entries: [entry('g-old', 'oldterm')] }, version: 'v1' }); await new Promise(r => setTimeout(r, 0)); });
    expect(screen.getByTestId('p').textContent).toBe('new:newterm');
  });
});

describe('community marks come from the server layers, not session.glossary', () => {
  it('uses the served generated layer plus the admin array (termless marker hides by id), ignoring session.glossary', async () => {
    bridge.loadDebateGlossary.mockResolvedValue({
      admin: { schema_version: 1, debate_id: 'd1', entries: [entry('g-adm', 'gamma'), { id: 'g-hide', suppressed: true } as never] },
      generated: [{ ...entry('g-pub', 'beta'), origin: 'ai' }, { ...entry('g-hide', 'delta'), origin: 'ai' }],
      version: '',
    });
    const { container } = render(
      <GlossaryScope debate={{ id: 'd1', glossary: { entries: [entry('g-raw', 'alpha')] } } as never} community>
        <p><CampText glossary text="alpha beta gamma delta" /></p>
      </GlossaryScope>,
    );
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    const marked = [...container.querySelectorAll('button.glossary-term-trigger')].map(b => b.textContent);
    expect(marked).toEqual(['beta', 'gamma']);
  });
});

describe('a Test my draft debate (t/3818)', () => {
  it('offers no term editing, even to an admin: drafting a definition would send the text past the chosen company', async () => {
    useDebateStore.setState({ activeDebate: { id: 'd1', draft_test: { parts: [], agenda: [] } } as never });
    bridge.loadDebateGlossary.mockResolvedValue({ admin: { schema_version: 1, debate_id: 'd1', entries: [entry('g-a', 'alpha')] }, version: '' });
    const { container } = render(
      <GlossaryScope debate={{ id: 'd1', glossary: { entries: [entry('g-a', 'alpha')] } } as never} community={false}>
        <GlossaryTermsButton />
        <p><CampText glossary text="alpha here" /></p>
      </GlossaryScope>);
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('button.glossary-term-trigger')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /^Manage terms/ })).toBeNull();
    useDebateStore.setState({ activeDebate: null });
  });
});
