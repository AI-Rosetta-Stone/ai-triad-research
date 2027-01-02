// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3792: parity cases for draftTest (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { draftTurnPrompt, draftSoulBlock, draftFirstLookPrompt, draftSummaryPrompt, draftCheckPrompt, draftWhyPrompt, draftJoinPrompt, draftMarkPrompt, draftWordingPrompt, type DraftTurnKind, type SoulValues } from '../../prompts/draftTest.js';

const SOUL: SoulValues = { value_hierarchy: ['Safety before speed'], epistemic_stance: ['Treat absence of proof as open'], boundaries: { hardcoded: ['No irreversible deployment'], softcoded: ['Licensing is needed'] } };

const turn = (kind: DraftTurnKind, list?: string): string => draftTurnPrompt({
  kind, partId: 'P2', viewpoint: 'You argue as the safetyist.', soul: SOUL, draft: 'A caseworker reviews every refusal.\n\nThe vendor keeps records.',
  part: 'The vendor keeps records.', grounding: '[saf-beliefs-001] Oversight decays.', earlier: kind === 'first' ? '' : 'Review: It becomes a signature.', list,
});

const listed = [
  { part: 1, fromWording: false, quote: 'words  that\nwrap', what: 'Fixture problem one.' },
  { part: 2, fromWording: true, quote: 'other words', what: 'Fixture problem two.' },
];

const summary = (fixed: boolean): string => draftSummaryPrompt({
  partId: 'P2', part: 'The vendor keeps records.', fixed,
  statements: [{ view: 'skeptic', answer: 'objection', text: 'I object to this part.' }, { view: 'safetyist', answer: 'none', text: 'No objection to this part.' }],
});

export const cases: CaseMap = {
  'draftTest.draftCheckPrompt': () => draftCheckPrompt({
    part: 'The vendor keeps records.',
    statements: [{ name: 'S1', view: 'skeptic', round: 1, text: 'Nobody reads them.' }, { name: 'S3', view: 'skeptic', round: 2, text: 'Name a reader.' }],
    claims: [{ id: 'C1', kind: 'problem', statements: ['S1'], text: 'No one reads the records.' }, { id: 'C2', kind: 'fix', statements: ['S1', 'S3'], text: 'Name a reader.' }],
  }),
  'draftTest.draftSoulBlock': () => draftSoulBlock(SOUL),
  'draftTest.draftWhyPrompt': () => draftWhyPrompt({
    partId: 'P2', viewpoint: 'You argue as the safetyist.', soul: SOUL, grounding: '[saf-beliefs-001] Oversight decays.',
    draft: 'A caseworker reviews every refusal.\n\nThe vendor keeps records.', part: 'The vendor keeps records.',
    statements: [{ round: 1, text: 'I object to this part.' }, { round: 0, text: 'Change: Name a reader.' }, { round: 2, text: 'Nothing to add.' }],
    listed: [{ quote: 'keeps records', what: 'No one reads them.', yours: true }, { quote: 'The vendor', what: 'No one checks the vendor.', yours: false }],
  }),
  'draftTest.draftWordingPrompt': () => draftWordingPrompt('P2', 'The vendor keeps records.', [
    { marked: 'keeps records', what: 'No one reads them.', change: 'Name a reader.', critics: [{ camp: 'skeptic', words: 'Name who reads them.' }] },
    { marked: 'The vendor', what: 'Unchecked.', change: 'Add an audit.', critics: [{ camp: 'skeptic', words: 'Audit it.' }, { camp: 'safetyist', words: 'Audit the vendor yearly.' }] },
  ]),
  'draftTest.draftJoinPrompt': () => draftJoinPrompt(listed),
  'draftTest.draftMarkPrompt': () => draftMarkPrompt([{ part: 1, text: '  Fixture part one.\n' }, { part: 2, text: 'Fixture part two.' }], listed),
  'draftTest.draftSummaryPrompt': () => summary(false),
  'draftTest.draftSummaryPrompt@fixed': () => summary(true),
  'draftTest.draftFirstLookPrompt': () => draftFirstLookPrompt({
    viewpoint: 'You argue as the safetyist.', soul: SOUL, grounding: '[saf-beliefs-001] Oversight decays.',
    numberedParts: 'PART 1\nA caseworker reviews every refusal.\n\nPART 2\nThe vendor keeps records.',
  }),
  'draftTest.draftTurnPrompt@first': () => turn('first'),
  'draftTest.draftTurnPrompt@firstFixed': () => turn('firstFixed'),
  'draftTest.draftTurnPrompt@later': () => turn('later', 'X1. On "keeps records": Nobody reads them. (raised by skeptic)'),
  'draftTest.draftTurnPrompt@laterFixed': () => turn('laterFixed', 'X1. On "keeps records": Nobody reads them. (raised by skeptic)'),
};
export const excluded: Record<string, string> = {};
