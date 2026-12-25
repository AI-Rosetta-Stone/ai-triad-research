// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3317: with a topic pack open, the Summaries view's three reads give the pack's sources and summaries and none of the AI topic's.
// Reads the pack-a fixture in place; the AI topic's sources folder is a stand-in that must never be reached.

import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const H = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const aiSources = `${base}/packsources-ai-${process.pid}-${Date.now()}`;
  const here = import.meta.dirname.replace(/\\/g, '/');
  const pack = `${here}/../../../../lib/topic/__fixtures__/two-pack/pack-a`;
  process.env.AI_TRIAD_DATA_ROOT = pack;
  delete process.env.AI_TRIAD_SOURCES_ROOT;
  return { aiSources, pack };
});

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));
vi.mock('../sourcesRootResolver.js', () => ({ resolveSourcesRoot: () => H.aiSources }));

import { discoverSources, loadSnapshot, loadSummary } from '../fileIO.js';
import { chooseServedTopic, resetServedTopic } from '../servedTopic.js';

const tfs = guardedFs(H.aiSources);
const pack = (...parts: string[]): string => path.join(H.pack, ...parts);
const PACK_IDS = ['harbour-survey-2026', 'tide-array-costs-2026'];

beforeAll(() => {
  const ai = path.join(H.aiSources, 'ai-only-doc');
  tfs.mkdirSync(ai, { recursive: true });
  tfs.writeFileSync(path.join(ai, 'metadata.json'), JSON.stringify({ title: 'An AI document' }), 'utf-8');
  tfs.writeFileSync(path.join(ai, 'snapshot.md'), 'AI text', 'utf-8');
});
afterAll(() => {
  resetServedTopic();
  delete process.env.AI_TRIAD_DATA_ROOT;
  tfs.rmSync(H.aiSources, { recursive: true, force: true });
});

describe('the Summaries view reads the open pack (t/3317)', () => {
  it('reads the AI topic\'s folder only while no pack is open', () => {
    expect(discoverSources().map((s) => s.id)).toEqual(['ai-only-doc']);
  });

  it('lists the pack\'s sources, marking the one with a summary, and none of AI\'s', async () => {
    await chooseServedTopic(H.pack);
    const sources = discoverSources();
    expect(sources.map((s) => s.id).sort()).toEqual(PACK_IDS);
    expect(Object.fromEntries(sources.map((s) => [s.id, s.hasSummary]))).toEqual({ 'harbour-survey-2026': false, 'tide-array-costs-2026': true });
  });

  it('loads the pack\'s summary', () => {
    expect(loadSummary('tide-array-costs-2026')).toEqual(JSON.parse(fs.readFileSync(pack('summaries', 'tide-array-costs-2026.json'), 'utf-8')));
    expect(loadSummary('harbour-survey-2026')).toBeNull();
  });

  it.each(PACK_IDS)('loads the pack\'s snapshot of %s', (id) => {
    expect(loadSnapshot(id)).toBe(fs.readFileSync(pack('sources', id, 'snapshot.md'), 'utf-8'));
  });

  it('has no snapshot or summary for an AI document', () => {
    expect(loadSnapshot('ai-only-doc')).toBeNull();
    expect(loadSummary('ai-only-doc')).toBeNull();
  });
});
