// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1697 (docs/ux/debate-inline-entity-mark.md): registry entities named in running text are marked like glossary terms.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { EntityRegistryRow } from '@lib/debate/entityMentions';

const bridge: Record<string, unknown> = {};
vi.mock('./glossaryBridge', () => ({ glossaryBridge: () => bridge }));
const record = vi.hoisted(() => vi.fn());
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { makeMarkMatcher, entityMarkEntry } from './entityMarks';
import { forgetRegistry } from './entityRegistry';
import { GlossaryProvider, useGlossary } from './GlossaryContext';
import { GlossaryTermView } from './GlossaryTermView';
import { remarkGlossary } from './remarkGlossary';
import { CampText } from '../campText';
import type { DebateGlossaryEntry } from './types';

const REPORT = '2026 Unit 42 Global Incident Response Report';
const row = (id: string, name: string, over: Partial<EntityRegistryRow> = {}): EntityRegistryRow => ({ id, name, entity_type: 'artifact', status: 'approved', ...over });
const REGISTRY: EntityRegistryRow[] = [
  row('art-report', REPORT),
  row('org-unit42', 'Unit 42', { entity_type: 'organization' }),
  row('org-draft', 'Draft Institute', { status: 'proposed' }),
];
const glossary = (over: Partial<DebateGlossaryEntry>): DebateGlossaryEntry => ({
  id: 'g-1', term: 'incident response', aliases: [], kind: 'text', definition: 'Handling a breach.', origin: 'ai', source_turns: [1], updated_at: '', ...over,
});

describe('makeMarkMatcher', () => {
  it('marks the name only: in a quoted title the quotes stay outside the span', () => {
    const text = `The report "${REPORT}" says so.`;
    const [m] = makeMarkMatcher([], REGISTRY)(text);
    expect(text.slice(m.start, m.end)).toBe(REPORT);
    expect(m.entryId).toBe('ent:art-report');
  });
  it('marks every occurrence, approved entities only', () => {
    const text = 'Unit 42 and Draft Institute; later Unit 42 again.';
    const hits = makeMarkMatcher([], REGISTRY)(text).map(m => [text.slice(m.start, m.end), m.entryId]);
    expect(hits).toEqual([['Unit 42', 'ent:org-unit42'], ['Unit 42', 'ent:org-unit42']]);
  });
  it('the longer entity wins between two entities that overlap', () => {
    const matches = makeMarkMatcher([], REGISTRY)(REPORT);
    expect(matches.map(m => m.entryId)).toEqual(['ent:art-report']); // not 'Unit 42' inside the title
  });
  it('a glossary match wins over an entity match that overlaps it, and the spans never overlap', () => {
    const g = glossary({ id: 'g-u', term: 'Unit 42 incident response' });
    const text = 'We read Unit 42 incident response notes and Unit 42 itself.';
    const matches = makeMarkMatcher([g], REGISTRY)(text);
    expect(matches.map(m => [text.slice(m.start, m.end), m.entryId])).toEqual([['Unit 42 incident response', 'g-u'], ['Unit 42', 'ent:org-unit42']]);
    for (let i = 1; i < matches.length; i++) expect(matches[i].start).toBeGreaterThanOrEqual(matches[i - 1].end);
  });
  it('is the glossary matcher alone without a registry, and remembers a text', () => {
    const g = glossary({});
    expect(makeMarkMatcher([g], null)('incident response').map(m => m.entryId)).toEqual(['g-1']);
    const mark = makeMarkMatcher([g], REGISTRY);
    expect(mark('Unit 42 here')).toBe(mark('Unit 42 here'));
  });
  it('stands an entity in as an entry the entity card reads', () => {
    expect(entityMarkEntry(REGISTRY[1])).toMatchObject({ id: 'ent:org-unit42', kind: 'entity', entity_ref: 'org-unit42', term: 'Unit 42' });
  });
});

function Wrap({ children, entityMarks = true, generated = [] }: { children: React.ReactNode; entityMarks?: boolean; generated?: DebateGlossaryEntry[] }) {
  return <GlossaryProvider debateId="d1" generated={generated} community={false} entityMarks={entityMarks}>{children}</GlossaryProvider>;
}
function Statement({ text }: { text: string }) {
  // The statement renders as StatementCard does: remarkGlossary with the provider's matcher, spans become GlossaryTermView.
  const g = useGlossary();
  return (
    <Markdown remarkPlugins={[remarkGfm, [remarkGlossary, { entries: g?.entries ?? [], markMatches: g?.markMatches }]]}
      components={{ span: ({ node: _n, className, children, ...p }) => (p as Record<string, string>)['data-glossary-id']
        ? <GlossaryTermView entryId={(p as Record<string, string>)['data-glossary-id']}>{children}</GlossaryTermView>
        : <span className={className}>{children}</span> }}>
      {text}
    </Markdown>
  );
}

beforeEach(() => {
  vi.clearAllMocks(); forgetRegistry();
  for (const k of Object.keys(bridge)) delete bridge[k];
  bridge.listEntityRegistry = vi.fn(async () => REGISTRY);
  bridge.loadDebateGlossary = vi.fn(async () => ({ version: 'v', admin: { entries: [] }, generated: [], cards: {} }));
  bridge.entityInfo = vi.fn(async () => null);
});

describe('entity marks in running text', () => {
  it('marks a quoted report title with the underline inside the quotes, as a native button, once the registry has loaded', async () => {
    const { container } = render(<Wrap><p><CampText glossary text={`See "${REPORT}" for details.`} /></p></Wrap>);
    expect(container.querySelector('button')).toBeNull(); // no marks until the registry arrives
    const btn = await screen.findByRole('button', { name: REPORT });
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.getAttribute('aria-haspopup')).toBe('dialog');
    expect(container.querySelector('p')?.textContent).toBe(`See "${REPORT}" for details.`);
    expect(container.querySelector('p')?.innerHTML).toMatch(/&quot;<button|"<button|"(<span[^>]*>)?<button/); // the quote sits outside the trigger
  });
  it('marks an entity in statement Markdown but not inside a link', async () => {
    const { container } = render(<Wrap><Statement text={`Unit 42 wrote it. See [Unit 42](https://example.com).`} /></Wrap>);
    await waitFor(() => expect(container.querySelectorAll('button.glossary-term-trigger')).toHaveLength(1));
    expect(container.querySelector('a')?.textContent).toBe('Unit 42');
    expect(container.querySelector('a button')).toBeNull();
    expect(container.querySelector('button.glossary-term-trigger')?.closest('a')).toBeNull();
  });
  it('without entityMarks the provider does not read the registry and nothing is marked', async () => {
    const { container } = render(<Wrap entityMarks={false}><p><CampText glossary text="Unit 42" /></p></Wrap>);
    await new Promise(r => setTimeout(r, 20));
    expect(bridge.listEntityRegistry).not.toHaveBeenCalled();
    expect(container.querySelector('button')).toBeNull();
  });
  it('a failed registry read leaves the text plain and logs one WARN', async () => {
    bridge.listEntityRegistry = vi.fn(async () => { throw new Error('offline'); });
    const { container } = render(<Wrap><p><CampText glossary text="Unit 42" /></p></Wrap>);
    await waitFor(() => expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', component: 'debate-glossary', message: expect.stringContaining('entities are not marked') })));
    expect(container.querySelector('button')).toBeNull();
  });
  it('a glossary term and an entity side by side are each one trigger, and an overlap draws once', async () => {
    const g = glossary({});
    const text = 'Unit 42 ran incident response and the Unit 42 incident response team.';
    const { container } = render(<Wrap generated={[g]}><p><CampText glossary text={text} /></p></Wrap>);
    await waitFor(() => expect(container.querySelectorAll('button.glossary-term-trigger').length).toBe(4));
    expect(container.querySelector('p')?.textContent).toBe(text);
    const names = [...container.querySelectorAll('button.glossary-term-trigger')].map(b => b.textContent);
    expect(names).toEqual(['Unit 42', 'incident response', 'Unit 42', 'incident response']);
  });
});
