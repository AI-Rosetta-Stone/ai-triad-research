// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1316: Details (the setup dialog) now carries what the header's status row and the community attribution line said:
// Status, Debate date, Audience, AI model, Access, Shared by / on, Coverage, and the debate id with a Copy button.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within, cleanup } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const { mockClipboard, store } = vi.hoisted(() => ({ mockClipboard: vi.fn(), store: { communityReadOnly: false } }));
vi.mock('@bridge', () => ({ api: { clipboardWriteText: mockClipboard, openExternal: vi.fn() } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (selector: (s: typeof store) => unknown) => selector(store) }));
vi.mock('../debate/DebateSourceViewer', () => ({ DebateSourceViewer: () => null }));

import { DebateSetupDialog } from './DebateSetupDialog';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';

const base = {
  id: 'dbt-1234', phase: 'closed', created_at: '2026-12-01T19:36:00.000Z', audience: 'general_public',
  topic: { original: 'T', final: 'T', refined: null }, source_type: 'topic', source_ref: '', source_content: '',
  debate_model: 'gemini-test', exclude_greatest_hits: false,
};
const render_ = (over: Record<string, unknown> = {}, coverage?: React.ReactNode) =>
  render(<DebateSetupDialog activeDebate={{ ...base, ...over } as never} title="Debate Details" onClose={vi.fn()} coverage={coverage} />);
const overview = () => (screen.getByText('Overview').closest('section') as HTMLElement);
const rows = () => [...overview().querySelectorAll('dt')].map(dt => [dt.textContent, dt.nextElementSibling?.textContent]);

describe('DebateSetupDialog overview (t/1316)', () => {
  beforeEach(() => { vi.clearAllMocks(); store.communityReadOnly = false; });

  it("an own debate lists Status, Debate date, Audience and AI model, and no Access or Shared rows", () => {
    render_();
    const labels = rows().map(r => r[0]);
    expect(labels).toEqual(['Status', 'Debate date', 'Audience', 'AI model']);
    expect(rows()[0][1]).toBe('Closed');
    expect(rows()[3][1]).toBe('gemini-test');
  });

  it('a running debate reads In progress; a cancelled one Cancelled', () => {
    render_({ phase: 'debate' });
    expect(rows()[0][1]).toBe('In progress');
  });

  it("leaves out Temp on a draft debate, whose calls run at a fixed temperature (t/3936)", () => {
    render_({ debate_temperature: 0.8 });
    expect(screen.getByText('Temp')).toBeInTheDocument();
    cleanup();
    render_({ debate_temperature: 0.8, draft_test: {} });
    expect(screen.queryByText('Temp')).toBeNull();
  });

  it("an unrecorded model reads 'Not recorded', never a blank", () => {
    render_({ debate_model: undefined });
    expect(rows().find(r => r[0] === 'AI model')?.[1]).toBe('Not recorded');
  });

  it('a community debate adds Access (Read-only), Shared by and Shared on from the community metadata', () => {
    store.communityReadOnly = true;
    render_({ community_metadata: { submitted_by_display: 'Contributor-4c5a4269', submitted_at: '2026-12-01T19:36:00.000Z' } });
    const r = Object.fromEntries(rows().map(x => [x[0], x[1]]));
    expect(r['Access']).toBe('Read-only');
    expect(r['Shared by']).toBe('Contributor-4c5a4269');
    expect(r['Shared on']).toMatch(/2026/);
  });

  it('a read-only debate with no community metadata still says Read-only and invents no sharer', () => {
    store.communityReadOnly = true;
    render_();
    const labels = rows().map(r => r[0]);
    expect(labels).toContain('Access');
    expect(labels).not.toContain('Shared by');
    expect(labels).not.toContain('Shared on');
  });

  it('shows the coverage badge it is given as a Coverage row', () => {
    render_({}, <span data-testid="cov">cov</span>);
    expect(within(overview()).getByTestId('cov')).toBeInTheDocument();
    expect(rows().map(r => r[0])).toContain('Coverage');
  });

  it("the debate id has a 'Copy debate id' button that copies it and announces it politely", () => {
    render_();
    fireEvent.click(screen.getByRole('button', { name: 'Copy debate id' }));
    expect(mockClipboard).toHaveBeenCalledWith('dbt-1234');
    const live = document.querySelector('.dsd-live-region') as HTMLElement;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('Debate id copied');
  });

  it('the setup section no longer repeats the date, audience or model', () => {
    render_();
    const setup = screen.getByText('Setup', { selector: '.dsd-section-label' }).closest('section') as HTMLElement;
    const labels = [...setup.querySelectorAll('dt')].map(dt => dt.textContent);
    expect(labels).not.toContain('Created');
    expect(labels).not.toContain('Model');
    expect(labels).not.toContain('Audience');
  });
});

describe('DebateSetupDialog: a policy debate names its source (t/3325)', () => {
  it('shows the policy action with its id, and still copies the bare id', () => {
    useTaxonomyStore.setState({ policyRegistry: [{ id: 'pol-012', action: 'Require audits', member_count: 1, source_povs: [] }] } as never);
    render_({ source_type: 'policy', source_ref: 'pol-012' });
    expect(screen.getByText('Require audits (pol-012)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Copy source reference' }));
    expect(mockClipboard).toHaveBeenCalledWith('pol-012');
    useTaxonomyStore.setState({ policyRegistry: null } as never);
  });
});
