// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1857 (Design docs/ux/debate-generated-title.md §3-§4): what the heading shows for each shape of topic, as plain text.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: Object.assign(() => ({}), { getState: () => ({}) }) }));
const tax = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: Object.assign((sel?: (s: unknown) => unknown) => (sel ? sel(tax.state) : tax.state), { getState: () => tax.state }) }));
vi.mock('../../hooks/useInquiryStore', () => ({ useInquiryStore: Object.assign(() => ({}), { getState: () => ({}) }) }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));
vi.mock('./PerspectiveCard', () => ({ PerspectiveChip: ({ children }: { children: unknown }) => <span>{children as string}</span> }));
vi.mock('../../hooks/useDebateStore/shared/guards', () => ({ isDebatePopoutWindow: () => false }));

import { DebateHeader } from './DebateHeader';

afterEach(cleanup);
const URL_ = 'https://www.blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait';
const debate = (topic: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: 'd', phase: 'closed', transcript: [], active_povers: ['accelerationist', 'safetyist', 'skeptic'], source_ref: URL_, topic: { original: 'q', refined: null, final: URL_, ...topic }, ...extra,
}) as never;
const show = (topic: Record<string, unknown>, slim = false) => render(<DebateHeader activeDebate={debate(topic)} actions={null} slim={slim} />);

describe('DebateHeader: the generated title (t/1857)', () => {
  it('ai-drafted: the title is the heading (not the URL), with the chip, the description in full and one Source link', () => {
    show({ title: 'AI safety cannot wait', description: 'It argues X. It says Y. Because Z.', title_provenance: 'ai-drafted', title_model: 'gemini-x' });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('AI safety cannot wait');
    expect(document.querySelector('.debate-hdr-ai-chip')?.textContent).toBe('AI-drafted');
    expect(document.querySelector('.debate-hdr-ai-chip')?.getAttribute('title')).toBe('Title and description drafted by gemini-x; not yet reviewed');
    expect(document.querySelector('.debate-hdr-desc')?.textContent).toBe('It argues X. It says Y. Because Z.');
    const link = screen.getByRole('link', { name: 'Source: blogs.microsoft.com (opens in a new window)' }) as HTMLAnchorElement;
    expect(link.href).toBe(URL_);
    expect([link.target, link.rel, link.textContent]).toEqual(['_blank', 'noopener noreferrer', 'Source: blogs.microsoft.com']);
    expect(document.querySelector('.debate-hdr-source')).toBeNull(); // today's source line is replaced
  });
  it('the chip is text, not a control (no tab stop)', () => {
    show({ title: 'T', description: 'D', title_provenance: 'ai-drafted' });
    const chip = document.querySelector('.debate-hdr-ai-chip') as HTMLElement;
    expect(chip.tagName).toBe('SPAN');
    expect(chip.tabIndex).toBe(-1);
  });
  it('human-edited: title, description and Source, no chip', () => {
    show({ title: 'Edited', description: 'D', title_provenance: 'human-edited' });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Edited');
    expect(document.querySelector('.debate-hdr-ai-chip')).toBeNull();
    expect(document.querySelector('.debate-hdr-desc')?.textContent).toBe('D');
    expect(screen.getByRole('link', { name: /^Source: blogs.microsoft.com/ })).toBeTruthy();
  });
  it('fallback and an older debate are today\'s heading: the URL as text, no description, no chip, no new Source link', () => {
    show({ title: 'T', description: 'D', title_provenance: 'fallback' });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait');
    expect(document.querySelector('.debate-hdr-desc')).toBeNull();
    expect(document.querySelector('.debate-hdr-ai-chip')).toBeNull();
    expect(screen.queryByRole('link', { name: /^Source:/ })).toBeNull();
    cleanup();
    show({});
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('blogs.microsoft.com/blog/2026/12/08/ai-safety-cant-wait');
  });
  it('a typed question with a title: title and description, no Source link', () => {
    show({ final: 'Should frontier AI be paused?', title: 'Pausing frontier AI', description: 'D', title_provenance: 'ai-drafted' });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Pausing frontier AI');
    expect(screen.queryByRole('link', { name: /^Source:/ })).toBeNull();
  });
  it('no empty description paragraph', () => {
    show({ title: 'T', description: '   ', title_provenance: 'ai-drafted' });
    expect(document.querySelector('.debate-hdr-desc')).toBeNull();
  });
  it('the title and description are plain text: markup and links in them are shown as text, never rendered', () => {
    show({ title: '<img src=x onerror=alert(1)> **bold**', description: '[click](javascript:alert(1)) <b>x</b>', title_provenance: 'ai-drafted' });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('<img src=x onerror=alert(1)> **bold**');
    expect(document.querySelector('.debate-hdr-desc')?.textContent).toBe('[click](javascript:alert(1)) <b>x</b>');
    expect(document.querySelector('.debate-hdr img, .debate-hdr b, .debate-hdr-desc a, .debate-hdr-desc b')).toBeNull();
  });
  it('the slim bar (Report, Terms, How) shows the same title and chip', () => {
    show({ title: 'Slim title', description: 'D', title_provenance: 'ai-drafted' }, true);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Slim title');
    expect(document.querySelector('.debate-hdr-ai-chip')).not.toBeNull();
  });
});

describe('DebateHeader: announcing a title that arrives (t/2156)', () => {
  const statusText = () => document.querySelector('.debate-hdr-title-status')?.textContent;
  const rerenderWith = (r: ReturnType<typeof render>, topic: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    r.rerender(<DebateHeader activeDebate={debate(topic, extra)} actions={null} />);

  it('says nothing on first render, even with a title', () => {
    show({ title: 'Existing title', description: 'D', title_provenance: 'ai-drafted' });
    expect(statusText()).toBe('');
  });
  it('announces "Debate titled: <title>" when a generated title goes from none to a title, politely', () => {
    const r = show({});
    expect(statusText()).toBe('');
    rerenderWith(r, { title: 'AI safety cannot wait', description: 'D', title_provenance: 'ai-drafted' });
    expect(statusText()).toBe('Debate titled: AI safety cannot wait');
    const region = document.querySelector('.debate-hdr-title-status');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.getAttribute('aria-atomic')).toBe('true');
  });
  it('says nothing when the title that arrives has provenance fallback', () => {
    const r = show({});
    rerenderWith(r, { title: 'T', description: 'D', title_provenance: 'fallback' });
    expect(statusText()).toBe('');
  });
  it('says nothing when a different debate with a title is shown, and clears an earlier message', () => {
    const r = show({});
    rerenderWith(r, { title: 'First', description: 'D', title_provenance: 'ai-drafted' });
    expect(statusText()).toBe('Debate titled: First');
    rerenderWith(r, { title: 'Other debate', description: 'D', title_provenance: 'ai-drafted' }, { id: 'e' });
    expect(statusText()).toBe('');
  });
  it('a title edited after it arrived is not announced again', () => {
    const r = show({});
    rerenderWith(r, { title: 'First', description: 'D', title_provenance: 'ai-drafted' });
    rerenderWith(r, { title: 'First edited', description: 'D', title_provenance: 'human-edited' });
    expect(statusText()).toBe('Debate titled: First');
  });
});

describe('DebateHeader: a policy debate names its source (t/3325)', () => {
  const policyDebate = (ref: string) => render(<DebateHeader activeDebate={debate({ final: 'Should we require audits?' }, { source_ref: ref })} actions={null} slim={false} />);
  it('shows the policy action with its id, not the bare id', () => {
    tax.state = { policyRegistry: [{ id: 'pol-012', action: 'Require audits of frontier models' }] };
    policyDebate('pol-012');
    expect(document.querySelector('.debate-hdr-source')?.textContent).toBe('Require audits of frontier models (pol-012)');
  });
  it('keeps the bare id when no listed policy has it', () => {
    tax.state = { policyRegistry: [] };
    policyDebate('pol-099');
    expect(document.querySelector('.debate-hdr-source')?.textContent).toBe('pol-099');
  });
});

describe('AI notice (t/3774)', () => {
  it.each([false, true])('sits under the title in the full and slim header (slim: %s)', slim => {
    show({ final: 'Should towns add benches?' }, slim);
    expect(screen.getByText('The debaters are AI. This is not advice or reporting.')).toBeInTheDocument();
  });
});
