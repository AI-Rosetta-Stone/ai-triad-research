// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The wording and intro contract's public names, re-exported by both browser.ts and index.ts so the two entries cannot drift.

export {
  AUDIENCE_IDS, CAMP_BLOCK_PROMPT_IDS, PROMPT_TEXT, WORDING_FORMAT, WORDING_LIMITS, WORDING_SLOTS, WORDING_SLOT_IDS, WORKED_EXAMPLE_PROMPT_IDS, WordingFileSchema, checkWording, readWording, wordingSlotProblems, wordingSlotsJson,
  type WordingCheckIssue, type WordingFile, type WordingIfAbsent, type WordingKind, type WordingManifestFacts, type WordingRead, type WordingSlotId, type WordingSlotMeta, type WordingSlots,
} from './wording.js';
export {
  INTRO_FIELD_IDS, INTRO_FORMAT, INTRO_LIMITS, IntroFieldsSchema, IntroFileSchema, checkIntro, readIntro,
  type IntroCheckIssue, type IntroFieldId, type IntroFields, type IntroRead,
} from './intro.js';
export { readCampRecord, writeCampRecord, type CampRecordContext, type CampRecordRead } from './campRecords.js';
export { allOf, listOf, neutralCopy, numberWord, type NeutralCopy, type NeutralInput, type NeutralStep } from './neutralCopy.js';
export { BUILTIN_AI_CAMP_WORLDVIEW } from './builtinAiWording.js';
export { renderRegistry } from './renderRegistry.js';
export type { RenderRegistryEntry } from './promptRender.js';
