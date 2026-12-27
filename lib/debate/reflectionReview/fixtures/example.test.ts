// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareScope, encompassesEntries, type EmbedTexts } from '../../editWeighing.js';
import { EXAMPLE_REVIEW_DECISIONS, EXAMPLE_REVIEW_RUN } from './example.js';
import { canRedo, reviewTextHash, type ReviewedItem } from '../types.js';

const onDisk = (name: string): unknown => JSON.parse(readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf-8'));

// Equal texts match, and so does the one made-up pair that is worded differently.
const exactEmbed: EmbedTexts = async texts => {
  const keys = texts.map(t => (t === 'named school testers' ? 'named testers' : t));
  const seen = [...new Set(keys)];
  return keys.map(k => seen.map(s => (s === k ? 1 : 0)));
};

const reviewed = EXAMPLE_REVIEW_RUN.items.filter((i): i is ReviewedItem => i.status === 'done');

describe('past-edit review example files', () => {
  it('are the typed objects as written to disk', () => {
    expect(onDisk('./example-run.json')).toEqual(EXAMPLE_REVIEW_RUN);
    expect(onDisk('./example-run.decisions.json')).toEqual(EXAMPLE_REVIEW_DECISIONS);
  });

  it('record each step as the comparison measures it', async () => {
    for (const item of reviewed) {
      for (let i = 1; i < item.steps.length; i++) {
        const measured = await compareScope(item.steps[i - 1].description, item.steps[i].description, exactEmbed);
        expect(item.steps[i]).toMatchObject({ scope_checked: true, ...(measured.checked ? { direction: measured.direction, lost: measured.lost, added: measured.added, reworded: measured.reworded, size: measured.size } : {}) });
      }
    }
  });

  it('restore only entries of the wording they name, and hash the newest wording', () => {
    for (const item of reviewed) {
      for (const restored of item.restored) {
        expect(encompassesEntries(item.steps[restored.from_wording - 1].description)).toContain(restored.entry);
      }
      const newest = item.steps.at(-1)!;
      expect(item.current_hash).toBe(reviewTextHash(newest.label, newest.description));
    }
  });

  it('give every finished idea a summary', () => {
    for (const item of reviewed) expect(item.summary.trim()).not.toBe('');
  });

  it('agree with each other', () => {
    expect(EXAMPLE_REVIEW_DECISIONS.run_id).toBe(EXAMPLE_REVIEW_RUN.run_id);
    const ids = EXAMPLE_REVIEW_RUN.items.map(i => i.node_id);
    for (const id of Object.keys(EXAMPLE_REVIEW_DECISIONS.decisions)) expect(ids).toContain(id);
  });

  it('allow a redo only where no decision would be lost', () => {
    expect(canRedo(undefined)).toBe(true);
    expect(canRedo(EXAMPLE_REVIEW_DECISIONS.decisions['saf-desires-902'])).toBe(false);
    expect(canRedo({ state: 'undone', at: '', edited_by_person: false })).toBe(true);
  });
});
