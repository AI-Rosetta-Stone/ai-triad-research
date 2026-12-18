// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2576: what validating each turn at its REAL round would change, against today's pinned round 3 (DRAFT_VALIDATION_ROUND, t/2575). No model call, no write:
 * it reads saved debates and runs the deterministic `validateDraftStage` twice per debater turn, once with round 3 and once with the entry's own round.
 *
 * An approximation, and it says so: the inputs are the SAVED entry (final statement, `metadata.my_claims`, `metadata.move_types`), not the model's first draft,
 * so a turn that was retried and repaired is seen in its repaired form. The phase comes from the entry's round against the debate's last round.
 * Counts only: no statement text leaves the tool.
 *
 *   npx tsx lib/debate/tools/validationRoundEval.ts --dir <debates folder> [--limit 100]
 */

import fs from 'node:fs';
import path from 'node:path';
import { validateDraftStage } from '../turnValidator.js';
import { getDebatePhase } from '../types/phase.js';
import { POVER_INFO } from '../poverInfo.js';
import type { TranscriptEntry, SpeakerId } from '../types.js';

type Counts = { turns: number; wouldRetryFirst: number; errors: number; warnings: number; errorTurns: number };
const zero = (): Counts => ({ turns: 0, wouldRetryFirst: 0, errors: 0, warnings: 0, errorTurns: 0 });

export interface EvalRow { round: number; atThree: ReturnType<typeof validateDraftStage>; atReal: ReturnType<typeof validateDraftStage> }

/** Validate one saved debater turn at round 3 and at its own round; null when the entry is not a debater turn the validator can read. */
export function evalEntry(entry: TranscriptEntry, prior: readonly TranscriptEntry[], totalRounds: number): EvalRow | null {
  const meta = entry.metadata as Record<string, unknown> | undefined;
  const round = typeof meta?.round === 'number' ? meta.round : undefined;
  const soul = POVER_INFO[entry.speaker as Exclude<SpeakerId, 'user'>];
  if (entry.type !== 'statement' || round === undefined || !soul || typeof entry.content !== 'string') return null;
  const common = {
    statement: entry.content,
    meta: { move_types: meta?.move_types as never, my_claims: (meta?.my_claims ?? []) as { claim: string }[], disagreement_type: undefined } as never,
    phase: getDebatePhase(round, Math.max(totalRounds, round)),
    priorTurns: prior,
    speaker: entry.speaker as SpeakerId,
    soul,
  };
  return { round, atThree: validateDraftStage({ ...common, round: 3 }), atReal: validateDraftStage({ ...common, round }) };
}

function add(c: Counts, r: ReturnType<typeof validateDraftStage>): void {
  c.turns++;
  if (r.repairHints.length > 0) c.wouldRetryFirst++;
  c.errors += r.errorHints.length;
  c.warnings += r.repairHints.length - r.errorHints.length;
  if (r.errorHints.length > 0) c.errorTurns++;
}

function main(): void {
  const argv = process.argv.slice(2);
  const dir = argv[argv.indexOf('--dir') + 1];
  const limit = argv.includes('--limit') ? Number(argv[argv.indexOf('--limit') + 1]) : 100;
  if (!dir || !fs.existsSync(dir)) throw new Error('pass --dir <debates folder>');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('.')).sort().slice(0, limit);
  const byRound = new Map<number, { three: Counts; real: Counts; flipsToError: number; flipsFromError: number }>();
  let debates = 0;
  let skipped = 0;
  for (const f of files) {
    let debate: { transcript?: TranscriptEntry[] };
    try { debate = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { skipped++; continue; }
    const transcript = debate.transcript ?? [];
    const rounds = transcript.map(e => (e.metadata as Record<string, unknown> | undefined)?.round).filter((r): r is number => typeof r === 'number');
    if (rounds.length === 0) { skipped++; continue; }
    debates++;
    const total = Math.max(...rounds);
    transcript.forEach((entry, i) => {
      const row = evalEntry(entry, transcript.slice(0, i).filter(e => e.type === 'statement'), total);
      if (!row) return;
      const slot = byRound.get(row.round) ?? { three: zero(), real: zero(), flipsToError: 0, flipsFromError: 0 };
      add(slot.three, row.atThree); add(slot.real, row.atReal);
      if (row.atThree.errorHints.length === 0 && row.atReal.errorHints.length > 0) slot.flipsToError++;
      if (row.atThree.errorHints.length > 0 && row.atReal.errorHints.length === 0) slot.flipsFromError++;
      byRound.set(row.round, slot);
    });
  }
  const rows = [...byRound.entries()].sort((a, b) => a[0] - b[0]).map(([round, s]) => ({ round, turns: s.three.turns, atRound3: s.three, atRealRound: s.real, newErrorTurns: s.flipsToError, errorTurnsCleared: s.flipsFromError }));
  console.log(JSON.stringify({ debatesRead: debates, skipped, note: 'saved entries, not first drafts; counts only', rows }, null, 2));
}

if (process.argv[1] && process.argv[1].endsWith('validationRoundEval.ts')) main();
