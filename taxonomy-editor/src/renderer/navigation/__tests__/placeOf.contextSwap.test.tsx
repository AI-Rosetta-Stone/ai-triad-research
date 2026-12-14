// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1970 S1b: the context-swap proof for placeOf. A context that differs from the built-in AI one (the accelerationist dropped, the
// safetyist renamed with another prefix) changes the place a camp tab produces, through the entry points production uses: placeOf itself,
// the nav subscriber's boot entry (the topic taken once at install), LocationBarHost (useTopic()) and activateTool's deps.topic.
// The characterization test beside this one pins the built-in outputs; this one pins that they FOLLOW the context.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicContext, type TopicManifest } from '@lib/topic/browser';
import { placeOf, type AppState } from '../placeOf';
import { installNavSubscriber, resyncToState, setRestoringFlag, expectReplace } from '../subscriber';
import { MemoryHistory } from '../navHistory';
import { createActivateDeps } from '../activateTool';
import { LocationBarHost } from '../../components/navigation/LocationBarHost';
import { renderWithTopic } from '../../topic/testing';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import type { TaxonomyStore } from '../../hooks/useTaxonomyStore';

/** No accelerationist; the safetyist is the "Guardian" camp at prefix grd. */
function swapped(): TopicContext {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'swap-topic' };
  const [, saf, skp] = manifest.camps;
  manifest.camps = [{ ...saf, prefix: 'grd', label: 'Guardian' }, skp];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

const store = (extra: Record<string, unknown> = {}): TaxonomyStore => ({ activeTab: 'rosetta-stone', selectedNodeId: null, ...extra }) as unknown as TaxonomyStore;
const at = (tab: string, taxonomyStore: TaxonomyStore): AppState => ({ taxonomyStore, activeTab: tab });

describe('placeOf follows the topic context (t/1970 S1b)', () => {
  it('a renamed camp: prefix, name and dot come from the context; the same state under the built-in context is unchanged', () => {
    const topic = swapped();
    expect(placeOf(topic, at('safetyist', store()))).toEqual({
      tool: 'taxonomy', path: '/taxonomy/grd', placeKey: 'taxonomy:none', label: 'Taxonomy: Guardian',
      crumbs: [{ text: 'Taxonomy' }, { text: 'Guardian', camp: 'grd' }],
    });
    expect(placeOf(BUILTIN_AI_CONTEXT, at('safetyist', store()))).toMatchObject({ path: '/taxonomy/saf', label: 'Taxonomy: Safetyist' });
  });

  it('a renamed camp with a selected node: the up-link and the node path carry the context\'s prefix', () => {
    const topic = swapped();
    const s = store({ selectedNodeId: 'grd-beliefs-001', safetyist: { nodes: [{ id: 'grd-beliefs-001', label: 'A belief' }] } });
    expect(placeOf(topic, at('safetyist', s))).toEqual({
      tool: 'taxonomy', path: '/taxonomy/grd?node=grd-beliefs-001', placeKey: 'taxonomy:grd-beliefs-001', label: 'Taxonomy: A belief',
      crumbs: [{ text: 'Taxonomy' }, { text: 'Guardian', camp: 'grd', href: '/taxonomy/grd' }, { text: 'A belief' }],
    });
  });

  it('a camp the context dropped is no tab: the home place, even though the built-in context has it', () => {
    expect(placeOf(swapped(), at('accelerationist', store())).placeKey).toBe('rosetta-stone');
    expect(placeOf(BUILTIN_AI_CONTEXT, at('accelerationist', store())).placeKey).toBe('taxonomy:none');
  });

  it('Situations and the fixed tools do not depend on the context', () => {
    const topic = swapped();
    expect(placeOf(topic, at('situations', store()))).toEqual(placeOf(BUILTIN_AI_CONTEXT, at('situations', store())));
    expect(placeOf(topic, at('cruxes', store()))).toEqual(placeOf(BUILTIN_AI_CONTEXT, at('cruxes', store())));
  });
});

describe('the production callers read the topic they are given (t/1970 S1b)', () => {
  const initialTaxonomy = useTaxonomyStore.getState();
  beforeEach(() => { useTaxonomyStore.setState({ activeTab: 'safetyist', selectedNodeId: null } as never); });
  afterEach(() => { useTaxonomyStore.setState({ activeTab: initialTaxonomy.activeTab, selectedNodeId: initialTaxonomy.selectedNodeId } as never); });

  it('installNavSubscriber: the boot entry is the place of the topic taken at install', () => {
    const history = new MemoryHistory();
    const stop = installNavSubscriber(swapped(), { taxonomy: useTaxonomyStore }, history);
    try {
      expect(history.current()).toMatchObject({ path: '/taxonomy/grd', placeKey: 'taxonomy:none', label: 'Taxonomy: Guardian' });
    } finally { stop(); }
    const builtinHistory = new MemoryHistory();
    const stopBuiltin = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore }, builtinHistory);
    try {
      expect(builtinHistory.current()).toMatchObject({ path: '/taxonomy/saf', label: 'Taxonomy: Safetyist' });
    } finally { stopBuiltin(); }
  });

  it('LocationBarHost: the breadcrumb names the camp the useTopic() context declares', () => {
    renderWithTopic(<LocationBarHost />, swapped());
    expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Guardian')).toBeInTheDocument();
  });

  it('activateTool deps: placeKeyIfActive uses deps.topic', () => {
    expect(createActivateDeps(swapped()).placeKeyIfActive('accelerationist')).toBe('rosetta-stone');
    expect(createActivateDeps(BUILTIN_AI_CONTEXT).placeKeyIfActive('accelerationist')).toBe('taxonomy:none');
  });
});

describe('the nav subscriber reads the topic on every place it computes (t/1970 S1b)', () => {
  const initialTaxonomy = useTaxonomyStore.getState();
  const safFile = { nodes: [{ id: 'grd-beliefs-002', label: 'Second belief' }] };
  beforeEach(() => { useTaxonomyStore.setState({ activeTab: 'safetyist', selectedNodeId: null, safetyist: safFile } as never); });
  afterEach(() => {
    expectReplace(null);
    setRestoringFlag(false);
    useTaxonomyStore.setState({ activeTab: initialTaxonomy.activeTab, selectedNodeId: initialTaxonomy.selectedNodeId, safetyist: initialTaxonomy.safetyist } as never);
  });

  it('a store change: selecting a node records the path, key and label of the swapped context (push)', () => {
    const history = new MemoryHistory();
    const stop = installNavSubscriber(swapped(), { taxonomy: useTaxonomyStore }, history);
    try {
      useTaxonomyStore.setState({ selectedNodeId: 'grd-beliefs-002' } as never);
      expect(history.entries().map(e => e.placeKey)).toEqual(['taxonomy:none', 'taxonomy:grd-beliefs-002']);
      expect(history.current()).toMatchObject({ path: '/taxonomy/grd?node=grd-beliefs-002', label: 'Taxonomy: Second belief' });
    } finally { stop(); }
  });

  it('resyncToState: a state change made while restoring is picked up with the swapped context', () => {
    const history = new MemoryHistory();
    const stop = installNavSubscriber(swapped(), { taxonomy: useTaxonomyStore }, history);
    try {
      setRestoringFlag(true);
      useTaxonomyStore.setState({ selectedNodeId: 'grd-beliefs-002' } as never);
      setRestoringFlag(false);
      expect(history.current()?.placeKey).toBe('taxonomy:none');
      resyncToState();
      expect(history.current()).toMatchObject({ path: '/taxonomy/grd?node=grd-beliefs-002', placeKey: 'taxonomy:grd-beliefs-002' });
    } finally { stop(); }
  });

  it('boot: an expected place the swapped context has NOT reached is kept, so reaching it replaces the boot entry', () => {
    useTaxonomyStore.setState({ activeTab: 'accelerationist' } as never); // a dropped camp: the home place under the swapped context, a camp page under the built-in one
    expectReplace('taxonomy:none');
    const history = new MemoryHistory();
    const stop = installNavSubscriber(swapped(), { taxonomy: useTaxonomyStore }, history);
    try {
      expect(history.current()?.placeKey).toBe('rosetta-stone');
      useTaxonomyStore.setState({ activeTab: 'safetyist' } as never);
      expect(history.entries().map(e => e.placeKey)).toEqual(['taxonomy:none']);
    } finally { stop(); }
  });

  it('a history move: "is this where the app already is" is judged with the swapped context, so a dropped camp is the home place', () => {
    useTaxonomyStore.setState({ activeTab: 'accelerationist' } as never);
    const homeEntry = { path: '/', placeKey: 'rosetta-stone', label: 'Rosetta Stone' };
    const swappedRestore = vi.fn();
    const history = new MemoryHistory();
    const stop = installNavSubscriber(swapped(), { taxonomy: useTaxonomyStore }, history, swappedRestore);
    try {
      history.push(homeEntry);
      expect(swappedRestore).not.toHaveBeenCalled();
    } finally { stop(); }
    const builtinRestore = vi.fn();
    const builtinHistory = new MemoryHistory();
    const stopBuiltin = installNavSubscriber(BUILTIN_AI_CONTEXT, { taxonomy: useTaxonomyStore }, builtinHistory, builtinRestore);
    try {
      builtinHistory.push(homeEntry);
      expect(builtinRestore).toHaveBeenCalledWith('/');
    } finally { stopBuiltin(); }
  });
});
