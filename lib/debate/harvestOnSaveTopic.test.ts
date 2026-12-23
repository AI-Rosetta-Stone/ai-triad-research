// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (PA ruling t/2778#68, Q6 option 2): the debate_tested harvest on save writes the built-in AI topic's taxonomy files only. Another
// topic (pack-b, orchard-trade) is skipped with 'topic-not-supported' and one WARN per process for each topic id, and nothing is read or
// written; the backfill refuses another topic with an ActionableError.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'node:url';
import { harvestDebateTestedForSession, resetHarvestTopicWarningsForTests } from './harvestOnSave.js';
import { runBackfill } from './backfillDebateTested.js';
import { ActionableError } from './errors.js';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../topic/browser.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(fs.readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });
const session = (id: string) => ({ id, created_at: '2026-09-05T10:00:00Z', transcript: [{ speaker: 'grower', taxonomy_refs: ['acc-beliefs-001'] }] });

let tmp: string;
let savedEnvRoot: string | undefined;
beforeEach(() => {
  savedEnvRoot = process.env['AI_TRIAD_DATA_ROOT'];
  delete process.env['AI_TRIAD_DATA_ROOT'];
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-topic-'));
  resetHarvestTopicWarningsForTests();
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  if (savedEnvRoot !== undefined) process.env['AI_TRIAD_DATA_ROOT'] = savedEnvRoot;
  else delete process.env['AI_TRIAD_DATA_ROOT'];   // the AI-topic test sets it; never leave it pointing at a deleted temp dir
  clearGlobalRecorder();
});

describe('harvestDebateTestedForSession on another topic (t/2778)', () => {
  it('orchard-trade: skips with topic-not-supported and reads nothing (an empty repo root does not throw)', () => {
    expect(harvestDebateTestedForSession(session('debate-1'), tmp, orchard)).toEqual({ entriesCreated: 0, nodesUpdated: [], skipped: 'topic-not-supported' });
  });

  it('warns once per process for each topic id, naming the site and the topic', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    harvestDebateTestedForSession(session('debate-1'), tmp, orchard);
    harvestDebateTestedForSession(session('debate-2'), tmp, orchard);
    const other = { ...orchard, id: 'tidal-power' } as unknown as typeof orchard;
    harvestDebateTestedForSession(session('debate-3'), tmp, other);
    const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
    expect(warns).toEqual([
      { type: 'system.error', component: 'harvestOnSave', level: 'warn', message: `debate_tested harvest on save (harvestDebateTestedForSession) skipped: topic '${orchard.id}' is not the built-in AI topic, whose taxonomy files are the only ones it writes (WARN: skipped)`, data: { topic: orchard.id } },
      { type: 'system.error', component: 'harvestOnSave', level: 'warn', message: "debate_tested harvest on save (harvestDebateTestedForSession) skipped: topic 'tidal-power' is not the built-in AI topic, whose taxonomy files are the only ones it writes (WARN: skipped)", data: { topic: 'tidal-power' } },
    ]);
  });

  it('a session with no id is still no-id, before the topic check', () => {
    expect(harvestDebateTestedForSession({}, tmp, orchard).skipped).toBe('no-id');
  });

  it('the AI topic is not skipped (it reads the AI files: a repo with none throws, as before)', () => {
    process.env['AI_TRIAD_DATA_ROOT'] = tmp;   // a synthetic data root in a temp dir (the env var beats the repo config), not the real AI data; restored in afterEach
    expect(() => harvestDebateTestedForSession(session('debate-4'), tmp, BUILTIN_AI_CONTEXT)).toThrow(/ENOENT/);
  });
});

describe('runBackfill on another topic (t/2778)', () => {
  it('refuses with an ActionableError naming the topic, before reading anything', () => {
    let err: unknown;
    try { runBackfill(tmp, false, orchard); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    expect(err).toMatchObject({
      goal: 'Backfill debate_tested records into the taxonomy files',
      problem: `topic '${orchard.id}' is not the built-in AI topic; this backfill reads and writes only the AI taxonomy files (taxonomy/Origin)`,
      location: 'backfillDebateTested.runBackfill',
      nextSteps: ['Run the backfill for the built-in AI topic', "Another topic's debate_tested backfill is phase 5 work (t/1947)"],
    });
  });
});
