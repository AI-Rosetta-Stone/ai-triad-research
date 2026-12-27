// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3552: parity cases for prompts/reflectionScoped.ts (see ../harness.ts, ../registry.ts). Its constants are snapshotted automatically.
import type { CaseMap } from '../harness.js';
import { renderNodeHistory } from '../../prompts/reflectionScoped.js';

export const cases: CaseMap = {
  'reflectionScoped.renderNodeHistory': () => renderNodeHistory({ record: { used: 25, challenged: 16 }, earlier_wordings: [{ date: '2026-12-11', debate_title: 'Political ads', description: 'AI progress compounds.' }] }),
};

export const excluded: Record<string, string> = {};
