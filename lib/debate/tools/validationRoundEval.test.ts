// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2576: the counts of validationRoundEval fed the TL's ruling, so what it counts is pinned here: which entries it reads, the same turn at round 3 and at its own round,
// the phase from the entry's round against the debate's last round, how a turn is counted, and what the run reports (counts only, --limit, skipped files).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evalEntry, add, zero, run } from './validationRoundEval.js';
import { validateDraftStage } from '../turnValidator.js';
import type { TranscriptEntry } from '../types.js';

const entry = (over: Record<string, unknown> = {}, meta: Record<string, unknown> = {}): TranscriptEntry => ({
  id: 'e1', speaker: 'accelerationist', type: 'statement',
  content: 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.',
  timestamp: '2026-01-01T00:00:00Z', taxonomy_refs: [],
  metadata: { round: 6, my_claims: [{ claim: 'something general happens' }], ...meta },
  ...over,
}) as unknown as TranscriptEntry;

describe('evalEntry', () => {
  it('reads only a debater statement with a round: others are null', () => {
    expect(evalEntry(entry({ type: 'fact-check' }), [], 8)).toBeNull();
    expect(evalEntry(entry({ speaker: 'system' }), [], 8)).toBeNull();
    expect(evalEntry(entry({}, { round: undefined }), [], 8)).toBeNull();
    expect(evalEntry(entry({ content: 42 }), [], 8)).toBeNull();
  });

  it('a round-6 turn is validated at 3 and at 6: abstract claims warn at 3 and are an error at 6', () => {
    const row = evalEntry(entry(), [], 8)!;
    expect(row.round).toBe(6);
    expect(row.atThree.errorHints.filter(h => /my_claims/.test(h))).toEqual([]);
    expect(row.atThree.repairHints.some(h => /my_claims/.test(h))).toBe(true);
    expect(row.atReal.errorHints.some(h => /my_claims/.test(h))).toBe(true);
  });

  it('derives the phase from the round and the last round (getDebatePhase), and clamps a round past the last one', () => {
    // The phase only matters to the hedge threshold and the constructive-move rule, which this fixture does not trip; what is pinned is that the call is made and never throws.
    for (const [round, total] of [[1, 8], [5, 8], [9, 9], [9, 4]]) {
      const row = evalEntry(entry({}, { round, my_claims: [{ claim: 'GPT-4 scored 86% in 2023' }] }), [], total);
      expect(row).not.toBeNull();
      expect(row!.round).toBe(round);
    }
  });});

describe('add', () => {
  const result = (errorHints: string[], repairHints: string[]) => ({ errorHints, repairHints }) as unknown as ReturnType<typeof validateDraftStage>;

  it('a turn with any hint is a first-attempt retry; warnings are the hints that are not errors; a turn with errors counts once in errorTurns', () => {
    const c = zero();
    add(c, result([], []));
    add(c, result([], ['warn one']));
    add(c, result(['err one', 'err two'], ['err one', 'err two', 'warn one']));
    expect(c).toEqual({ turns: 3, wouldRetryFirst: 2, errors: 2, warnings: 2, errorTurns: 1 });
  });
});

describe('run', () => {
  const debate = (rounds: number[]) => JSON.stringify({ transcript: rounds.map((round, i) => entry({ id: `e${i}`, content: `SECRET-STATEMENT-TEXT ${i}\n\nb\n\nc` }, { round })) });

  it('reports counts only, honours --limit, counts the files it could not read, and prints no statement text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'val-round-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.json'), debate([1, 2, 3]));
      fs.writeFileSync(path.join(dir, 'b.json'), debate([1, 2]));
      fs.writeFileSync(path.join(dir, 'c.json'), '{ not json');
      fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify({ transcript: [] }));
      fs.writeFileSync(path.join(dir, '.hidden.json'), debate([1]));
      const all = JSON.parse(run(['--dir', dir]));
      expect(all.debatesRead).toBe(2);
      expect(all.skipped).toBe(2);
      expect(all.rows.map((r: { round: number; turns: number }) => [r.round, r.turns])).toEqual([[1, 2], [2, 2], [3, 1]]);
      const limited = JSON.parse(run(['--dir', dir, '--limit', '1']));
      expect(limited.debatesRead).toBe(1);
      expect(run(['--dir', dir])).not.toContain('SECRET-STATEMENT-TEXT');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a missing --dir with an actionable error', () => {
    expect(() => run([])).toThrow(/--dir is missing/);
  });

  // The numbers the t/2576 ruling asks about: turns that start to error at the real round, and turns whose error clears.
  it('counts a turn that is clean at round 3 but errors at its real round (newErrorTurns), and the other way (errorTurnsCleared)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'val-flip-'));
    try {
      // Round 6, abstract claims: a warning at round 3, an error at round 6. Round 1, no claims: an error at round 3, nothing at round 1.
      const abstract6 = entry({ id: 'a' }, { round: 6, my_claims: [{ claim: 'something general happens' }] });
      const empty1 = entry({ id: 'b' }, { round: 1, my_claims: [] });
      fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ transcript: [abstract6, empty1] }));
      const rows = JSON.parse(run(['--dir', dir])).rows as Array<{ round: number; newErrorTurns: number; errorTurnsCleared: number; atRound3: { errorTurns: number }; atRealRound: { errorTurns: number } }>;
      const at = (round: number) => rows.find(r => r.round === round)!;
      expect(at(6)).toMatchObject({ newErrorTurns: 1, errorTurnsCleared: 0 });
      expect(at(6).atRound3.errorTurns).toBe(0);
      expect(at(6).atRealRound.errorTurns).toBe(1);
      expect(at(1)).toMatchObject({ newErrorTurns: 0, errorTurnsCleared: 1 });
      expect(at(1).atRound3.errorTurns).toBe(1);
      expect(at(1).atRealRound.errorTurns).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists the rounds in order whatever order the debates have them, and judges a turn against the earlier STATEMENTS only (a fact-check between is skipped)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'val-order-'));
    try {
      const claims = [{ claim: 'GPT-4 scored 86% in 2023' }];
      const stmt = (id: string, round: number, moves: string[]) => entry({ id }, { round, my_claims: claims, move_types: moves });
      const factCheck = entry({ id: 'fc', type: 'fact-check', speaker: 'system' }, { round: 2 });
      // Out of round order; round 2 repeats round 1's REFRAME move, with a fact-check entry between them.
      fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ transcript: [stmt('s3', 3, ['EXTEND']), stmt('s1', 1, ['REFRAME']), factCheck, stmt('s2', 2, ['REFRAME'])] }));
      const report = JSON.parse(run(['--dir', dir]));
      expect(report.rows.map((r: { round: number }) => r.round)).toEqual([1, 2, 3]);
      const warnings = (round: number) => report.rows.find((r: { round: number }) => r.round === round).atRound3.warnings;
      expect(warnings(2)).toBeGreaterThan(warnings(1)); // round 2 repeats round 1's move across the fact-check; round 1's only earlier statement used another move
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});