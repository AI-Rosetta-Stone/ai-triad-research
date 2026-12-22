// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2461 (PI UX t/2459, Design's table t/2460#2): a debate entry no camp and no person wrote says its debate role, never "System".
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { debateRoleLabel, humaniseType, resetRoleLabelWarnings, INDEPENDENT_EVALUATOR } from './debateRoleLabel.js';
import { debateToText, debateToMarkdown, type ExportableDebateSession } from './debateExport.js';
import { formatDebateMarkdown } from './formatters.js';
import { setGlobalRecorder, clearGlobalRecorder, type FlightRecorder } from '../flight-recorder/index.js';
import type { DebateSession } from './types.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
const MOD = '--color-moderator';
const SEC = '--text-secondary';

describe('debateRoleLabel: Design\'s table, row by row', () => {
  it.each([
    ['system', 'system', 'Moderator', '', MOD],
    ['statement', 'system', 'Moderator', 'Statement', MOD],
    ['opening', 'system', 'Moderator', 'Opening statement', MOD],
    ['question', 'system', 'Moderator', 'Question', MOD],
    ['probing', 'system', 'Moderator', 'Probing questions', MOD],
    ['intervention', 'system', 'Moderator', 'Intervention', MOD],
    ['answer', 'system', 'Moderator', 'Answer', MOD],
    ['reflection', 'system', 'Moderator', 'Reflection', MOD],
    ['clarification', 'system', 'Moderator', 'Clarification', MOD],
    ['concluding', 'system', 'Rapporteur', 'Final positions', SEC],
    ['synthesis', 'system', 'Rapporteur', 'Synthesis', SEC],
    ['fact-check', 'system', 'Fact-checker', 'Fact check', SEC],
  ])('%s (speaker %s) is %s, kind %j, colour %s', (type, speaker, who, kind, colour) => {
    expect(debateRoleLabel({ speaker, type })).toEqual({ speaker: who, kind, colourToken: colour });
  });

  it('the neutral evaluation panel has its own constant', () => {
    expect(INDEPENDENT_EVALUATOR).toEqual({ speaker: 'Independent evaluator', kind: 'Persona-free reading', colourToken: SEC });
  });

  it('an entry by the moderator speaker is the Moderator; an unmapped type shows humanised as its kind, with no WARN, and a mapped type keeps its row', () => {
    expect(debateRoleLabel({ speaker: 'moderator', type: 'odd_type' })).toEqual({ speaker: 'Moderator', kind: 'Odd type', colourToken: MOD });
    expect(debateRoleLabel({ speaker: 'moderator', type: 'question' })).toEqual({ speaker: 'Moderator', kind: 'Question', colourToken: MOD });
    expect(debateRoleLabel({ speaker: 'moderator', type: 'concluding' })?.speaker).toBe('Rapporteur');
  });

  it.each(['accelerationist', 'safetyist', 'skeptic', 'user', 'a-new-camp'])('%s keeps its own label: null', (speaker) => {
    expect(debateRoleLabel({ speaker, type: 'statement' })).toBeNull();
    expect(debateRoleLabel({ speaker, type: 'system' })).toBeNull();
  });

  it('never says System', () => {
    for (const type of ['system', 'statement', 'opening', 'reflection', 'clarification', 'concluding', 'synthesis', 'fact-check', 'question', 'probing', 'intervention', 'answer', 'weird']) {
      for (const speaker of ['system', 'moderator']) expect(JSON.stringify(debateRoleLabel({ speaker, type }))).not.toMatch(/System/);
    }
  });
});

describe('the fallback', () => {
  const record = vi.fn();
  beforeEach(() => { record.mockClear(); resetRoleLabelWarnings(); setGlobalRecorder({ record } as unknown as FlightRecorder); });
  afterEach(() => clearGlobalRecorder());

  it('an unknown type is a "Debate note", its type humanised in the kind, with ONE WARN per type', () => {
    expect(debateRoleLabel({ speaker: 'system', type: 'peer_review' })).toEqual({ speaker: 'Debate note', kind: 'Peer review', colourToken: SEC });
    debateRoleLabel({ speaker: 'system', type: 'peer_review' });
    debateRoleLabel({ speaker: 'system', type: 'peer_review' });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toMatchObject({ level: 'warn', component: 'debate-role-label', data: { entry_type: 'peer_review' } });
    debateRoleLabel({ speaker: 'system', type: 'debate_aside' });
    expect(record).toHaveBeenCalledTimes(2);
  });
  it('humaniseType: separators become spaces, first letter capital, empty is Unknown', () => {
    expect(humaniseType('peer_review')).toBe('Peer review');
    expect(humaniseType('fact-check-extra')).toBe('Fact check extra');
    expect(humaniseType('')).toBe('Unknown');
  });
});

describe('the exports (t/2461)', () => {
  const entry = (id: string, speaker: string, type: string, content: string) => ({ id, timestamp: 't', type, speaker, content, taxonomy_refs: [] });
  const transcript = [
    entry('1', 'system', 'system', 'Consider exploring the licensing question.'),
    entry('2', 'accelerationist', 'statement', 'A camp statement.'),
    entry('3', 'system', 'reflection', 'The camps reflected.'),
    entry('4', 'system', 'concluding', 'Final positions here.'),
    entry('5', 'system', 'peer_review', 'An unmapped entry.'),
  ];
  const session = { id: 'd', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: 't', phase: 'closed', topic: { original: 'Q?', final: 'Q?' }, active_povers: ['accelerationist', 'safetyist', 'skeptic'], user_is_pover: false, transcript } as unknown as ExportableDebateSession;

  it('the text export headings name the role and the kind; a camp keeps its name; no System', () => {
    const out = debateToText(session, { camps: BUILTIN_AI_CONTEXT });
    expect(out).toContain('[Moderator]');
    expect(out).toContain('[Moderator — Reflection]');
    expect(out).toContain('[Rapporteur — Final positions]');
    expect(out).toContain('[Debate note — Peer review]');
    expect(out).toContain('[Accelerationist — Statement]');
    expect(out).not.toContain('System');
  });
  it('the Markdown exports keep a camp\'s name and print no "System"', () => {
    expect(debateToMarkdown(session, { camps: BUILTIN_AI_CONTEXT })).not.toMatch(/\bSystem\b/);
    const md = formatDebateMarkdown({ ...session, transcript: [entry('9', 'system', 'statement', 'Framing the debate.'), entry('8', 'system', 'opening', 'Opening the debate.')] } as unknown as DebateSession, BUILTIN_AI_CONTEXT);
    expect(md).toContain('### Moderator');
    expect(md).not.toMatch(/\bSystem\b/);
  });
});
