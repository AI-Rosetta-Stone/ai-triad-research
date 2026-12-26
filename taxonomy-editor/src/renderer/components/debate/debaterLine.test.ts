// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { debaterLine } from './debaterLine';
import { bindDocumentPersonas, resetDocumentPersonasForTests, type TopicPersonas } from '../../topic/personas';
import type { SeatKey } from '../../topic/seats';

const grower = 'grower' as SeatKey;

describe('debaterLine', () => {
  afterEach(resetDocumentPersonasForTests);

  const bindPack = () => bindDocumentPersonas({
    kind: 'topic', isBuiltin: false, campKeys: ['grower'],
    answer: { personas: { defaults: { grower: { label: 'Grower', pov: 'grower', personality: 'Builds first.' } }, variants: {} } } as unknown as TopicPersonas,
  });

  it('uses the pack persona for a camp with no AI profile', () => {
    bindPack();
    expect(debaterLine(grower, false)).toBe('Builds first.');
  });

  it('leaves the line out when the pack has no persona for the camp', () => {
    bindPack();
    expect(debaterLine('absent' as SeatKey, false)).toBeNull();
  });

  it('keeps the AI profile line on the AI topic', () => {
    expect(debaterLine('safetyist', true)).toBeTruthy();
  });
});
