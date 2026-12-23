// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2966 (PA t/2744#14): the registry builder drops no field, and every style the registry names is one the renderer can build.

import { describe, expect, it } from 'vitest';
import { renderPromptTemplate, type RenderContext } from './promptRender.js';
import { renderRegistry } from './renderRegistry.js';
import { WORDING_SLOTS } from './wording.js';

const context: RenderContext = {
  name: 'Clean Power',
  domainPhrase: 'clean power',
  camps: [
    { key: 'solar', label: 'Solar', prefix: 'sol', description: 'Backs solar first.' },
    { key: 'wind', label: 'Wind', prefix: 'win', description: 'Backs wind first.' },
  ],
};

describe('renderRegistry', () => {
  it('has every slot with every registry field except the id it is keyed by and the usedBy note', () => {
    const registry = renderRegistry();
    expect(Object.keys(registry)).toEqual(WORDING_SLOTS.map((s) => s.id));
    for (const { id, usedBy: _usedBy, ...fields } of WORDING_SLOTS) expect(registry[id], id).toStrictEqual(fields);
  });

  it('passes on a field it has never heard of', () => {
    const slot = { ...WORDING_SLOTS[0], addedLater: true };
    expect(renderRegistry([slot])[slot.id]).toHaveProperty('addedLater', true);
  });
});

describe('every style the registry names builds text in the renderer (t/2744#11)', () => {
  const registry = renderRegistry();
  const tokens = WORDING_SLOTS.filter((s) => s.neutralStyle !== undefined).flatMap((s) => {
    const keys = typeof s.neutralStyle === 'string' ? context.camps.map((c) => c.key) : Object.keys(s.neutralStyle as object);
    return keys.map((key) => `{{SLOT:${s.id}:${key}}}`);
  });

  it('covers the slots that name one', () => {
    expect(tokens.length).toBeGreaterThan(0);
  });
  it.each(tokens)('%s', (token) => {
    expect(renderPromptTemplate(token, { context, registry }).text.trim()).not.toBe('');
  });

  it('a slot with a style per key has one for every key it allows', () => {
    for (const s of WORDING_SLOTS) {
      if (typeof s.neutralStyle === 'object') expect(Object.keys(s.neutralStyle), s.id).toEqual([...(s.keys as readonly string[])]);
    }
  });
});
