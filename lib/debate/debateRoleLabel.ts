// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2461 (PI UX t/2459; Design's table, t/2460#2, implemented verbatim): a debate entry that no camp and no person wrote stops saying "System" and says the
 * debate role it plays instead. Only the SPEAKER part of the `{Speaker} · {Kind}` header changes here; `kind` is the label after the dot.
 *
 *   system, statement, opening, reflection, clarification, question, probing, intervention, answer          -> Moderator   (`--color-moderator`)
 *   concluding, synthesis                                                                              -> Rapporteur  (`--text-secondary`)
 *   fact-check                                                                                         -> Fact-checker (`--text-secondary`)
 *   anything else                                                                                      -> Debate note (`--text-secondary`), kind = the humanised type, and ONE WARN per type
 *
 * A camp's entry or the user's returns null: those surfaces keep the label they have (the camp's name, the user's). The neutral evaluation panel is not a
 * transcript entry; it takes {@link INDEPENDENT_EVALUATOR}. Model-input labels (helpers.ts, tieredCompression.ts) are NOT changed and stay 'System'.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';

/** The only two colour tokens the table uses: the moderator's own purple, and the secondary text colour (colour belongs to the camps). */
export type RoleColourToken = '--color-moderator' | '--text-secondary';

export interface DebateRoleLabel {
  /** The speaker part of the header. Never 'System'. */
  speaker: string;
  /** The label after the dot, as it is today ('' when the entry type has none worth showing, such as a plain procedural note). */
  kind: string;
  colourToken: RoleColourToken;
}

/** The neutral evaluation panel's reading, which is not a transcript entry (Design t/2460#2). */
export const INDEPENDENT_EVALUATOR: DebateRoleLabel = { speaker: 'Independent evaluator', kind: 'Persona-free reading', colourToken: '--text-secondary' };

const MODERATOR = (kind: string): DebateRoleLabel => ({ speaker: 'Moderator', kind, colourToken: '--color-moderator' });
const RAPPORTEUR = (kind: string): DebateRoleLabel => ({ speaker: 'Rapporteur', kind, colourToken: '--text-secondary' });

/** Entry type -> role, for an entry no camp and no person wrote. The kinds are today's labels (debateExport's entryTypeLabel, Design's table). */
const BY_TYPE: Record<string, DebateRoleLabel> = {
  system: MODERATOR(''),
  statement: MODERATOR('Statement'),
  opening: MODERATOR('Opening statement'),
  question: MODERATOR('Question'),
  probing: MODERATOR('Probing questions'),
  intervention: MODERATOR('Intervention'),
  answer: MODERATOR('Answer'),
  reflection: MODERATOR('Reflection'),
  clarification: MODERATOR('Clarification'),
  concluding: RAPPORTEUR('Final positions'),
  synthesis: RAPPORTEUR('Synthesis'),
  'fact-check': { speaker: 'Fact-checker', kind: 'Fact check', colourToken: '--text-secondary' },
};

/** A speaker that is a camp or a person, not a debate-written entry. 'moderator' and 'system' are the only non-camp, non-user speakers. */
const isRoleSpeaker = (speaker: string): boolean => speaker === 'system' || speaker === 'moderator';

/** `peer_review` -> `Peer review`: the unmapped type shows in the kind so it is findable. */
export function humaniseType(type: string): string {
  const spaced = type.replace(/[_-]+/g, ' ').trim();
  return spaced === '' ? 'Unknown' : spaced[0].toUpperCase() + spaced.slice(1);
}

const warnedTypes = new Set<string>();
/** For tests: the one-WARN-per-type memory. */
export function resetRoleLabelWarnings(): void { warnedTypes.clear(); }

function warnUnknown(type: string): void {
  if (warnedTypes.has(type)) return;
  warnedTypes.add(type);
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'debate-role-label', level: 'warn',
    message: `Debate role label: no role is mapped for entry type "${type}"; it shows as "Debate note"`,
    data: { entry_type: type },
  });
}

/**
 * The role of a non-camp, non-user entry, or null for an entry a camp or the user wrote (its surface keeps its label). An entry of a type the table names has that
 * role; an unmapped type by the moderator speaker is the Moderator with the humanised type as its kind (`Moderator · Question`); any other unmapped type is a
 * "Debate note" with one WARN.
 */
export function debateRoleLabel(entry: { speaker: string; type: string }): DebateRoleLabel | null {
  if (!isRoleSpeaker(entry.speaker)) return null;
  const mapped = BY_TYPE[entry.type];
  if (mapped) return mapped;
  if (entry.speaker === 'moderator') return MODERATOR(humaniseType(entry.type));
  warnUnknown(entry.type);
  return { speaker: 'Debate note', kind: humaniseType(entry.type), colourToken: '--text-secondary' };
}
