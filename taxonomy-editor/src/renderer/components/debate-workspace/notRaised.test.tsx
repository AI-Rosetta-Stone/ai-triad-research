// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3775: the "Not raised, but expect them" section.
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { buildSynthesisView } from '@lib/debate/synthesisView';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { topicWrapper } from '../../topic/testing';
import { notRaisedItems, NOT_RAISED_INTRO } from './notRaised';
import { reportSections } from './reportSections';
import { synthesisFindOffsets } from './synthesisFind';
import { SynthesisPanelView } from './SynthesisPanel';

const raw = [
  { argument: 'Liability would slow small labs.', side: 'skeptic', why_strong: 'Fixed costs fall hardest on them.', bdi_layer: 'belief' },
  { argument: 'Audits can be gamed.', side: 'nobody', why_strong: '', bdi_layer: 'intention' },
  { argument: '  ', side: 'safetyist' },
];
const view = buildSynthesisView({
  camps: BUILTIN_AI_CONTEXT,
  synthesis: { topic_resolution: { where_it_landed: 'Landed.' }, unresolved_questions: ['q'] },
  debaters: ['accelerationist', 'safetyist', 'skeptic'],
});
const items = notRaisedItems(raw, BUILTIN_AI_CONTEXT.camps);

afterEach(cleanup);

describe('notRaisedItems', () => {
  it('keeps readable entries, with a camp only for a recognised side', () => {
    expect(items.map(i => [i.argument, i.camp?.id ?? null])).toEqual([['Liability would slow small labs.', 'skeptic'], ['Audits can be gamed.', null]]);
  });
  it('is empty when nothing is stored', () => {
    expect(notRaisedItems(undefined, BUILTIN_AI_CONTEXT.camps)).toEqual([]);
  });
});

describe('Not raised section', () => {
  it('sits after Open questions in the outline, with its count, and is absent when empty', () => {
    const keys = reportSections(view, { status: 'hidden' }, items.length).map(s => s.key);
    expect(keys.indexOf('not-raised')).toBe(keys.indexOf('open-questions') + 1);
    expect(reportSections(view, { status: 'hidden' }).map(s => s.key)).not.toContain('not-raised');
  });
  it('shows the intro, each argument and why it is strong', () => {
    render(<SynthesisPanelView view={view} debateId="d1" notRaised={items} />, { wrapper: topicWrapper(BUILTIN_AI_CONTEXT) });
    fireEvent.click(screen.getByRole('button', { name: /Not raised, but expect them/ }));
    expect(screen.getByText(NOT_RAISED_INTRO)).toBeTruthy();
    expect(screen.getByText('Liability would slow small labs.')).toBeTruthy();
    expect(screen.getByText('Fixed costs fall hardest on them.')).toBeTruthy();
    expect(screen.getByText('Audits can be gamed.')).toBeTruthy();
  });
  it('has no row with no items', () => {
    render(<SynthesisPanelView view={view} debateId="d1" />, { wrapper: topicWrapper(BUILTIN_AI_CONTEXT) });
    expect(screen.queryByRole('button', { name: /Not raised/ })).toBeNull();
  });
  it('is reached by find in debate', () => {
    expect(synthesisFindOffsets(view, 'Liability', undefined, items).total).toBe(1);
  });
});
