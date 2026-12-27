// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3552: parity cases for prompts/reflectionSections.ts (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { reflectionSections } from '../../prompts/reflectionSections.js';

const CAMPS = { topic: 'AI policy', camps: [{ prefix: 'acc' }, { prefix: 'saf' }] } as unknown as Parameters<typeof reflectionSections>[1];

export const cases: CaseMap = {
  'reflectionSections.reflectionSections@classic': () => reflectionSections('classic', CAMPS),
  'reflectionSections.reflectionSections@scoped': () => reflectionSections('scoped', CAMPS),
  'reflectionSections.reflectionSections@operations': () => reflectionSections('operations', CAMPS),
};

export const excluded: Record<string, string> = {};
