// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for prompts/shared-instructions.ts (see ../harness.ts, ../registry.ts).
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';
import type { CaseMap } from '../harness.js';
import type { DebatePhase } from '../../types.js';
import { advanceRule, allInstructions, sourceContext, sourceReminder, openingChallengeRule, statementParagraphs, truncationNotice } from '../../prompts/shared-instructions.js';
import { SOURCE_CONTENT } from '../scenario.js';

const PHASES: DebatePhase[] = ['confrontation', 'argumentation', 'concluding'];
/** A document longer than the truncation limit, with headings, so sourceContext truncates and names the last heading it kept. */
const LONG_DOC = (() => {
  const para = 'The licensing regime would apply to any model trained above the threshold, with a federal review of each deployment.\n';
  return `# Overview\n${para.repeat(10)}\n## Scope\n${para.repeat(1000)}\n## Enforcement\n${para.repeat(1000)}`;
})();

export const cases: CaseMap = {
  'shared-instructions.openingChallengeRule@general': () => openingChallengeRule('general_public'),
  'shared-instructions.openingChallengeRule@policymakers': () => openingChallengeRule('policymakers'),
  'shared-instructions.statementParagraphs@general': () => statementParagraphs('general_public'),
  'shared-instructions.statementParagraphs@policymakers': () => statementParagraphs('policymakers'),
  'shared-instructions.advanceRule@argumentation': () => advanceRule('argumentation'),
  'shared-instructions.advanceRule@concluding': () => advanceRule('concluding'),
  'shared-instructions.allInstructions@none': () => allInstructions(BUILTIN_AI_CONTEXT),
  ...Object.fromEntries(PHASES.map(p => [`shared-instructions.allInstructions@${p}`, () => allInstructions(BUILTIN_AI_CONTEXT, p)])),
  'shared-instructions.truncationNotice@with-heading': () => truncationNotice('# Overview\nText.\n## Scope\nMore text here.\n## Enforcement\nEnd.', 40),
  'shared-instructions.truncationNotice@no-heading': () => truncationNotice('Plain text with no headings at all in it.', 20),
  'shared-instructions.sourceContext@short': () => sourceContext(SOURCE_CONTENT),
  'shared-instructions.sourceContext@truncated': () => sourceContext(LONG_DOC),
  'shared-instructions.sourceContext@none': () => sourceContext(undefined),
  'shared-instructions.sourceReminder@with-source': () => sourceReminder(SOURCE_CONTENT),
  'shared-instructions.sourceReminder@none': () => sourceReminder(undefined),
};

export const excluded: Record<string, string> = { capsLength: 'a yes/no on the audience and the moderator move, not a prompt', planLength: 'the counts and spacing the plan builders insert; its text is PLAN_LENGTH_RULE, snapshotted as a constant' };
