// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { parseDraftReply, type ReplyContext, renderStatement } from './reply.js';

const ctx: ReplyContext = { kind: 'first', part: 'Agencies must report. Fines apply.', toJudge: [], problemIds: [], ownIds: [], knownTaxonomyId: () => true };
const problem = (quote: string, what: string) => ({ quote, what_goes_wrong: what });
const one = [problem('Fines apply.', 'No ceiling is set')];
const two = [...one, problem('Agencies must report.', 'No date is set')];

function fixNames(problems: unknown[], ...names: string[]): string[] | string {
  const raw = JSON.stringify({ position: 'objection', problems, fixes: names.map(problem => ({ problem, change: 'Say it' })) });
  const out = parseDraftReply(raw, ctx);
  return 'fault' in out ? out.fault : out.reply.fixes.map(f => f.problem);
}

describe('which problem a fix answers (t/3821)', () => {
  it('reads a bare or lower-case number as the new problem', () => {
    expect(fixNames(two, '2', 'n1')).toEqual(['N2', 'N1']);
  });
  it('reads a lone fix beside a lone problem as its fix, even when it repeats the text', () => {
    expect(fixNames(one, 'No ceiling is set')).toEqual(['N1']);
    expect(fixNames(one, '1')).toEqual(['N1']);
    expect(fixNames(one, 'N1')).toEqual(['N1']);
  });
  it('drops an unmatched fix by itself and keeps the rest of the answer', () => {
    expect(fixNames(two, 'the ceiling', 'N1')).toEqual(['N1']);
    expect(fixNames(two, '3')).toEqual([]);
  });
  it("does not let a dropped fix turn a 'none' with a fix into a clean 'none'", () => {
    const raw = JSON.stringify({ position: 'none', problems: [], fixes: [{ problem: 'the ceiling', change: 'Say it' }] });
    expect(parseDraftReply(raw, ctx)).toEqual({ fault: "'none' with a problem or a fix" });
  });
});

describe('why a first reading has no objection (t/4008)', () => {
  const parsed = (position: string, why_none: string) => {
    const problems = position === 'none' ? [] : [{ quote: 'Fines apply.', what_goes_wrong: 'No ceiling.' }];
    const result = parseDraftReply(JSON.stringify({ position, why_none, problems, fixes: [] }), ctx);
    if ('fault' in result) throw new Error(result.fault);
    return result.reply;
  };

  it('is kept on the reply and left out of the statement others read', () => {
    const reply = parsed('none', 'It only asks for a report.');
    expect(reply.why_none).toBe('It only asks for a report.');
    expect(renderStatement(reply, id => id)).toBe('No objection to this part.');
  });

  it('may be missing, and is not kept on a reading that objects', () => {
    expect(parsed('none', '')).not.toHaveProperty('why_none');
    expect(parsed('objection', 'Stray.')).not.toHaveProperty('why_none');
  });

  it('is not kept on a later round, whatever the reply carries', () => {
    const raw = JSON.stringify({ position: 'none', why_none: 'Stray.', new_problems: [], new_fixes: [], verdicts: [], own: [] });
    const result = parseDraftReply(raw, { ...ctx, kind: 'later' });
    expect(result).not.toHaveProperty('fault');
    expect(result).not.toHaveProperty('reply.why_none');
  });
});
