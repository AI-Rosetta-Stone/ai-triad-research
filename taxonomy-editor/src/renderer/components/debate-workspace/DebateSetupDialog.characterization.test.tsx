// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1875 (t/1576 refactor): characterization tests written on the ORIGINAL DebateSetupDialog before it was split into
// section components. They pin the rendered markup (snapshot) and each section's branches, so the split is behaviour-preserving.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const { mockClipboard, mockOpen, store } = vi.hoisted(() => ({ mockClipboard: vi.fn(), mockOpen: vi.fn(), store: { communityReadOnly: false } }));
vi.mock('@bridge', () => ({ api: { clipboardWriteText: mockClipboard, openExternal: mockOpen } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (selector: (s: typeof store) => unknown) => selector(store) }));
vi.mock('../debate/DebateSourceViewer', () => ({ DebateSourceViewer: (p: { content: string; sourceType: string; sourceRef: string }) => <i data-testid="viewer">{`${p.sourceType}|${p.sourceRef}|${p.content}`}</i> }));

import { DebateSetupDialog, setupNamingFor } from './DebateSetupDialog';

const base = {
  id: 'dbt-1234', phase: 'closed', created_at: '2026-12-01T19:36:00.000Z', audience: 'general_public',
  topic: { original: 'T', final: 'T', refined: null }, source_type: 'topic', source_ref: '', source_content: '',
  debate_model: 'gemini-test', exclude_greatest_hits: false,
};
const rich = {
  ...base,
  run_id: 'run-9', evaluator_model: 'eval-m', protocol_id: 'proto-1', moderator_mode: 'strict',
  debate_temperature: 0.7, model_tier: 'pro', origin: { mode: 'cli', command: 'aitriad debate x' },
  stage_models: { opening: 'gemini-test', rebuttal: 'other-model' },
  source_type: 'url', source_ref: 'https://example.org/a/b', source_content: 'BODY',
  topic: {
    original: 'orig', final: 'fin', refined: 'ref', background: 'Some background', clauses: ['c1', 'c2'],
    scope: { domain: 'dom', risk_level: 'high', time_horizon: 'long' },
  },
};
const view = (over: Record<string, unknown> = {}) =>
  render(<DebateSetupDialog activeDebate={{ ...base, ...over } as never} title="Debate Setup" onClose={vi.fn()} />);
const section = (label: string) => screen.getByText(label, { selector: '.dsd-section-label' }).closest('section') as HTMLElement;
const setupRows = () => [...section('Setup').querySelectorAll(':scope > dl > dt')].map(dt => [dt.textContent, dt.nextElementSibling?.textContent]);

describe('DebateSetupDialog characterization (t/1875)', () => {
  beforeEach(() => { vi.clearAllMocks(); store.communityReadOnly = false; });

  it('renders a fully populated debate to stable markup', () => {
    const { container } = view(rich);
    const date = container.querySelector('.dsd-setup-dl dd:nth-of-type(2)')?.textContent ?? '';
    expect(container.innerHTML.split(date).join('<DATE>')).toMatchSnapshot();
  });

  it('renders a minimal debate to stable markup', () => {
    const { container } = view();
    const date = container.querySelector('.dsd-setup-dl dd:nth-of-type(2)')?.textContent ?? '';
    expect(container.innerHTML.split(date).join('<DATE>')).toMatchSnapshot();
  });

  it('Topic evolution lists only the parts that differ from the final topic', () => {
    view({ topic: { original: 'orig', final: 'fin', refined: 'fin' } });
    const d = screen.getByText('Topic evolution').closest('details') as HTMLElement;
    expect(within(d).getByText('Original')).toBeTruthy();
    expect(within(d).queryByText('Refined')).toBeNull();
  });

  it('no Topic evolution when original is empty and refined is null or equal', () => {
    view({ topic: { original: '', final: 'fin', refined: null } });
    expect(screen.queryByText('Topic evolution')).toBeNull();
  });

  it('an empty original still lists Original (the row test is original !== final) beside a differing Refined', () => {
    view({ topic: { original: '', final: 'fin', refined: 'ref' } });
    const d = screen.getByText('Topic evolution').closest('details') as HTMLElement;
    expect(within(d).getByText('Original')).toBeTruthy();
    expect(within(d).getByText('Refined')).toBeTruthy();
  });

  it('a differing refined alone (original equals final) shows Refined only', () => {
    view({ topic: { original: 'fin', final: 'fin', refined: 'ref' } });
    const d = screen.getByText('Topic evolution').closest('details') as HTMLElement;
    expect(within(d).queryByText('Original')).toBeNull();
    expect(within(d).getByText('Refined')).toBeTruthy();
  });

  it('Clauses show a count and need a non-empty list; Scope chips drop empty parts', () => {
    view({ topic: { original: 'T', final: 'T', refined: null, clauses: [], scope: { domain: '', risk_level: 'low', time_horizon: '' } } });
    expect(screen.queryByText(/^Clauses/)).toBeNull();
    expect([...document.querySelectorAll('.dsd-scope-chip')].map(c => c.textContent)).toEqual(['Risk: low']);
  });

  it('Scope with no usable parts renders no Scope block', () => {
    view({ topic: { original: 'T', final: 'T', refined: null, scope: { domain: '', risk_level: '', time_horizon: '' } } });
    expect(screen.queryByText('Scope')).toBeNull();
  });

  it('the topic Copy button copies the final topic', () => {
    view({ topic: { original: 'T', final: 'the topic', refined: null } });
    fireEvent.click(screen.getByLabelText('Copy topic'));
    expect(mockClipboard).toHaveBeenCalledWith('the topic');
  });

  it('a topic-typed debate has no Source section', () => {
    view();
    expect(screen.queryByText('Source', { selector: '.dsd-section-label' })).toBeNull();
  });

  it('a URL source gets the link button, Open and Copy; clicking them opens the URL', () => {
    view({ source_type: 'url', source_ref: 'https://example.org/p' });
    fireEvent.click(screen.getByLabelText('Open source URL in browser: https://example.org/p'));
    fireEvent.click(screen.getByLabelText('Open source URL in browser'));
    expect(mockOpen).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByLabelText('Copy source reference'));
    expect(mockClipboard).toHaveBeenCalledWith('https://example.org/p');
  });

  it('a non-URL source shows code and Copy but no Open', () => {
    view({ source_type: 'document', source_ref: 'file.pdf' });
    expect(section('Source').querySelector('code')?.textContent).toBe('file.pdf');
    expect(screen.queryByLabelText('Open source URL in browser')).toBeNull();
    expect(screen.getByLabelText('Copy source reference')).toBeTruthy();
  });

  it('an empty source_ref shows the badge only', () => {
    view({ source_type: 'document', source_ref: '' });
    expect(section('Source').querySelector('.dsd-source-badge')?.textContent).toBe('document');
    expect(screen.queryByLabelText('Copy source reference')).toBeNull();
  });

  it('source content mounts the viewer only after the details is first opened, and keeps it', () => {
    view({ source_type: 'document', source_ref: 'f', source_content: 'BODY' });
    expect(screen.queryByTestId('viewer')).toBeNull();
    const d = screen.getByText('View source content').closest('details') as HTMLDetailsElement;
    d.open = true; fireEvent(d, new Event('toggle'));
    expect(screen.getByTestId('viewer').textContent).toBe('document|f|BODY');
    d.open = false; fireEvent(d, new Event('toggle'));
    expect(screen.getByTestId('viewer')).toBeTruthy();
  });

  it('a toggle that does not open the details does not mount the viewer', () => {
    view({ source_type: 'url', source_ref: 'https://x.org', source_content: 'B' });
    const d = screen.getByText('View source content').closest('details') as HTMLDetailsElement;
    fireEvent(d, new Event('toggle'));
    expect(screen.queryByTestId('viewer')).toBeNull();
  });

  it('Background appears only when set', () => {
    view({ topic: { original: 'T', final: 'T', refined: null, background: 'BG text' } });
    expect(section('Background').textContent).toContain('BG text');
  });

  it('the Setup list carries optional rows and always the Well-tested nodes row', () => {
    view(rich);
    expect(setupRows()).toEqual([
      ['Evaluator', 'eval-m'], ['Protocol', 'proto-1 · moderator: strict'], ['Temp', '0.7 · Tier pro'],
      ['Origin', 'cliaitriad debate x'], ['Well-tested nodes', 'included'],
    ]);
  });

  it('a minimal debate has only the Well-tested nodes row; excluded reads excluded', () => {
    view({ exclude_greatest_hits: true });
    expect(setupRows()).toEqual([['Well-tested nodes', 'excluded']]);
  });

  it('Protocol without moderator and Temp 0 without tier', () => {
    view({ protocol_id: 'p', debate_temperature: 0 });
    expect(setupRows()).toEqual([['Protocol', 'p'], ['Temp', '0'], ['Well-tested nodes', 'included']]);
  });

  it('Origin without a command shows the mode alone', () => {
    view({ origin: { mode: 'ui' } });
    expect(setupRows()[0]).toEqual(['Origin', 'ui']);
  });

  it('Per-stage models show only when some stage differs from the debate model', () => {
    view({ stage_models: { a: 'gemini-test' } });
    expect(screen.queryByText('Per-stage models')).toBeNull();
    document.body.innerHTML = '';
    view({ stage_models: { a: 'gemini-test', b: 'x' } });
    const d = screen.getByText('Per-stage models').closest('details') as HTMLElement;
    expect([...d.querySelectorAll('dt')].map(e => e.textContent)).toEqual(['a', 'b']);
  });

  it('Identifiers list id and, when present, run_id with their Copy buttons', () => {
    view({ run_id: 'run-9' });
    fireEvent.click(screen.getByLabelText('Copy run ID'));
    expect(mockClipboard).toHaveBeenCalledWith('run-9');
    expect(screen.getByText('run_id')).toBeTruthy();
  });

  it('no run_id row without a run id', () => {
    view();
    expect(screen.queryByText('run_id')).toBeNull();
  });

  it('an unknown audience id shows the raw id; no audience shows no row', () => {
    view({ audience: 'custom_aud' });
    expect(screen.getByText('custom_aud')).toBeTruthy();
    document.body.innerHTML = '';
    view({ audience: undefined });
    expect(screen.queryByText('Audience')).toBeNull();
  });

  it('Close and the overlay call onClose; a click inside the dialog does not', () => {
    const onClose = vi.fn();
    const { container } = render(<DebateSetupDialog activeDebate={base as never} title="t" onClose={onClose} />);
    fireEvent.click(container.querySelector('.dsd-dialog') as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector('.dialog-overlay') as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('a community debate shows Shared by and Shared on (date and 2-digit time) from its metadata', () => {
    store.communityReadOnly = true;
    const at = '2026-12-01T19:36:00.000Z';
    const d = new Date(at);
    const expected = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) + ' · ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    view({ community_metadata: { submitted_by_display: 'Pat Q', submitted_at: at } });
    const row = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling?.textContent;
    expect(row('Shared by')).toBe('Pat Q');
    expect(row('Shared on')).toBe(expected);
    expect(row('Access')).toBe('Read-only');
  });

  it('an unparseable submitted_at shows no Shared on row', () => {
    view({ community_metadata: { submitted_by_display: 'Pat Q', submitted_at: 'not a date' } });
    expect(screen.queryByText('Shared on', { selector: 'dt' })).toBeNull();
    expect(screen.getByText('Shared by', { selector: 'dt' })).toBeTruthy();
  });

  it('setupNamingFor: Setup for an owner in the advanced view; Details when read-only or not advanced', () => {
    expect(setupNamingFor(false)).toEqual({ label: 'Setup', title: 'Debate Setup' });
    expect(setupNamingFor(false, true)).toEqual({ label: 'Setup', title: 'Debate Setup' });
    expect(setupNamingFor(true, true)).toEqual({ label: 'Details', title: 'Debate Details' });
    expect(setupNamingFor(false, false)).toEqual({ label: 'Details', title: 'Debate Details' });
    expect(setupNamingFor(true, false)).toEqual({ label: 'Details', title: 'Debate Details' });
  });

  it('an empty debate_model reads Not recorded', () => {
    view({ debate_model: '' });
    expect(screen.getByText('AI model', { selector: 'dt' }).nextElementSibling?.textContent).toBe('Not recorded');
  });
});
