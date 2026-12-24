// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3256: characterization of OrganizationDetail, written against the code before its refactor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import type { Organization } from '../../bridge/types';

const getOrganizationEdges = vi.fn();
const openExternal = vi.fn();
vi.mock('@bridge', () => ({ api: { getOrganizationEdges, openExternal } }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

const { useOrganizationStore } = await import('../../hooks/useOrganizationStore');
const { useTaxonomyStore } = await import('../../hooks/useTaxonomyStore');
const { OrganizationDetail } = await import('./OrganizationDetail');

const CREATED = '2026-03-04T12:00:00Z';
const MODIFIED = '2026-05-06T12:00:00Z';
const day = (iso: string) => new Date(iso).toLocaleDateString();
const onSelectOrg = vi.fn();

const FULL = {
  id: 'org-1', name: 'Future Forum', short_name: 'FF', type: 'think_tank', status: 'defunct', url: 'https://www.ff.org/a',
  headquarters: 'Boston', founded: 1999, description: 'About them.',
  pov_alignment: {
    accelerationist: { tier: 'opposes', behavioral_notes: 'Against speed.' }, safetyist: { tier: 'champions' }, skeptic: { tier: 'unheard_of' },
  },
  topic_engagement: [{ topic_ref: 'sit-1', stance: 'active', description: 'Wrote on it.' }, { topic_ref: 'sit-9' }],
  policy_engagement: [{ policy_ref: 'pol-1', stance: 'supports' }, { policy_ref: 'pol-9', stance: 'opposes' }],
  key_figures: ['Ann Lee', { name: 'Bo Ray Cox', role: 'Chair', relevance: 'Founded it.' }, { name: 'Di' }, { role: 'nameless' }],
  external_links: ['https://plain.org/', { url: 'https://titled.org/x', title: 'Titled', type: 'blog' }, { url: 'https://www.ff.org/b', title: 'Own site', type: 'website' }, { url: '' }],
  source_refs: ['https://titled.org/x', 'HTTPS://other.org/y', 'doc-7'],
  tags: ['policy', 'labs'], created_at: CREATED, last_modified: MODIFIED,
};
const EMPTY = {
  id: 'org-2', name: 'Solo', short_name: 'Solo', status: 'active',
  topic_engagement: [], policy_engagement: [], key_figures: [], external_links: [], source_refs: [], tags: [],
};

const show = async (org: object) => {
  await act(async () => { renderWithTopic(<OrganizationDetail org={org as unknown as Organization} onSelectOrg={onSelectOrg} />); });
};

/** One line per element: tag, class, the attributes that matter, and its own text. */
const outline = () => [...document.querySelectorAll('.org-detail *')].map((e) => {
  const attrs = ['src', 'title', 'aria-label', 'style', 'disabled'].filter((a) => e.hasAttribute(a)).map((a) => `${a}=${e.getAttribute(a)}`);
  const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')
    .replace(day(CREATED), 'CREATED').replace(day(MODIFIED), 'MODIFIED');
  return [e.tagName.toLowerCase(), e.className, ...attrs, text].filter(Boolean).join(' ; ');
}).join('\n');

beforeEach(() => {
  getOrganizationEdges.mockResolvedValue([{ source: 'org-1', target: 'org-5', type: 'FUNDS', rationale: 'Grant.' }]);
  openExternal.mockResolvedValue(undefined);
  useOrganizationStore.setState({ organizations: [{ id: 'org-5', name: 'Funded Org' }] } as never);
  useTaxonomyStore.setState({
    policyRegistry: [{ id: 'pol-1', action: 'Pause training' }], situations: { nodes: [{ id: 'sit-1', label: 'Open weights' }] },
  } as never);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('OrganizationDetail', () => {
  it('renders every section of a full record', async () => {
    await show(FULL);
    expect(outline()).toMatchSnapshot();
  });

  it.each([['empty lists', EMPTY], ['absent fields', { id: 'org-2', name: 'Solo' }]])('leaves out optional sections: %s', async (_, org) => {
    getOrganizationEdges.mockResolvedValue([]);
    await show(org);
    expect([...document.querySelectorAll('.org-detail > div')].map((d) => d.textContent)).toEqual([
      'SSolo', 'Perspective AlignmentNo alignment data', 'Relationships', 'org-2',
    ]);
    expect(document.querySelectorAll('.od-short-name, .od-status, .od-website-link, .od-meta-row > *')).toHaveLength(0);
  });

  it('shows ids when the taxonomy has not loaded', async () => {
    useTaxonomyStore.setState({ policyRegistry: null, situations: null } as never);
    await show(FULL);
    expect([...document.querySelectorAll('.od-item-label')].map((e) => e.textContent)).toEqual(['sit-1', 'sit-9', 'pol-1', 'pol-9']);
  });

  it('opens the website, and records a failure to open it', async () => {
    await show(FULL);
    const website = screen.getByRole('button', { name: 'Website' });
    await act(async () => { fireEvent.click(website); });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://www.ff.org/a');
    expect(record).not.toHaveBeenCalled();
    const err = new Error('blocked');
    openExternal.mockRejectedValue(err);
    await act(async () => { fireEvent.click(website); });
    expect(record).toHaveBeenCalledExactlyOnceWith({
      type: 'system.error', component: 'org-detail', level: 'error', message: 'Failed to open external URL',
      error: { name: 'Error', message: 'Error: blocked', stack: err.stack },
    });
  });

  it('loads the relationships of this organization and selects a peer', async () => {
    await show(FULL);
    expect(getOrganizationEdges).toHaveBeenCalledExactlyOnceWith('org-1');
    fireEvent.click(screen.getByRole('button', { name: 'Funded Org' }));
    expect(onSelectOrg).toHaveBeenCalledExactlyOnceWith('org-5');
  });
});
