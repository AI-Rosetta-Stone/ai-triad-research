// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3004: a refused refresh (t/3005's drop policy: the model list would change) must not read as
// "N models saved to ai-models.json". Rendered for real with the server renderer (no DOM needed),
// from a refused RefreshResult, the same pattern as SettingsModelRow.test.ts.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import RefreshRefusalPanel, { headlineFor, counted } from './RefreshRefusalPanel';
import type { RefreshResult, RefreshRefusal } from '@lib/electron-shared/modelDiscovery';
import { NO_MODEL_CHANGES, type ModelChanges } from '@lib/electron-shared/refreshPolicy';

const changes = (over: Partial<ModelChanges> = {}): ModelChanges => ({
  added: [], removed: [], relabelled: [], retargeted: [], keptNotOnThisMachine: [], ...over,
});

const ref = (backend: string, id: string): ModelChanges['added'][number] =>
  ({ backend, id, apiModelId: `${id}-latest`, label: id });

const proposalRequired: RefreshRefusal = {
  reason: 'proposal-required',
  proposal: { ...NO_MODEL_CHANGES, catalogFingerprint: 'sha256:fp', hash: 'sha256:h', changes: [] },
};

const refused = (modelChanges?: ModelChanges, refusal: RefreshRefusal = proposalRequired): RefreshResult => ({
  gemini: { ok: true, count: 1 }, claude: { ok: true, count: 1 }, groq: { ok: true, count: 1 },
  openai: { ok: true, count: 1 }, deepseek: { ok: true, count: 1 }, ollama: { ok: true, count: 1 },
  moonshot: { ok: true, count: 1 }, xai: { ok: true, count: 1 }, zai: { ok: false, count: 0 },
  totalModels: 6, written: false,
  configWarning: 'Refused to write ai-models.json — this refresh would change 14 selection slot(s). The existing file is unchanged.',
  ...(modelChanges ? { modelChanges } : {}),
  refusal,
});

const render = (result: RefreshResult): string =>
  renderToStaticMarkup(createElement(RefreshRefusalPanel, { result }));

describe('RefreshRefusalPanel (t/3004: the refused refresh)', () => {
  it('says nothing was saved, shows what would change, and points to the Taxonomy Editor', () => {
    const html = render(refused(changes({
      added: Array.from({ length: 7 }, (_, i) => ref('gemini', `new-${i}`)),
      removed: Array.from({ length: 7 }, (_, i) => ({ ...ref('gemini', `old-${i}`), reason: 'superseded' as const, supersededBy: `new-${i}` })),
      retargeted: [{ backend: 'openai', id: 're-pointed', label: 'Re-pointed', from: 'old-id', to: 'new-id' }],
      relabelled: [{ backend: 'claude', id: 'relabelled', apiModelId: 'rel-id', from: 'Old label', to: 'New label' }],
    })));
    expect(html).toContain('Nothing was saved');
    expect(html).toContain('7 models will be added, 7 removed, 1 will point to a different model, 1 relabelled');
    expect(html).toContain('Taxonomy Editor');
    // The refusal replaces the "saved" line entirely: nothing claims a write happened.
    expect(html).not.toContain('models saved');
    expect(html).toContain('role="alert"');
  });

  it('a refusal without model changes (an older lib, or a refusal with no proposal) still says nothing was saved and points on', () => {
    const html = render(refused());
    expect(html).toContain('Nothing was saved');
    expect(html).toContain('Taxonomy Editor');
    expect(html).not.toContain('settings-refresh-headline');
  });

  it('a refusal other than proposal-required has nothing to accept, so no Taxonomy Editor pointer (TL fix 2)', () => {
    const html = render(refused(undefined, { reason: 'no-principal' }));
    expect(html).toContain('Nothing was saved');
    expect(html).not.toContain('Taxonomy Editor');
    expect(html).not.toContain('settings-refresh-pointer');
  });

  it('the headline names only the non-zero parts, in Design\'s words (t/3004#3)', () => {
    expect(headlineFor(changes({ added: [ref('gemini', 'm')] }))).toBe('1 model will be added');
    expect(headlineFor(changes({ retargeted: [{ backend: 'openai', id: 'x', label: 'X', from: 'old', to: 'new' }] })))
      .toBe('1 model name will point to a different model');
    expect(headlineFor(changes())).toBe('');
  });
});

describe('counted (t/3023: the Settings refresh rows pluralise through the same helper)', () => {
  it('reads "1 model" for one and "N models" otherwise', () => {
    expect(counted(1)).toBe('1 model');
    expect(counted(0)).toBe('0 models');
    expect(counted(2)).toBe('2 models');
    expect(counted(7)).toBe('7 models');
  });
});