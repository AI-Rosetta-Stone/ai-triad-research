// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3465: what the page reads back from a status, and the folders the commands are told about.

import { describe, it, expect } from 'vitest';
import { COMMANDS } from '../topicSetup/commandTable.js';
import { baseEnv } from '../topicSetup/psEnv.js';

describe('Get-TopicStatus result', () => {
  const shape = COMMANDS['Get-TopicStatus'].shapeResult!;

  it('gets the contract\'s names, keeps a null measure and drops an empty next action', () => {
    expect(shape({ State: 'Ready', SpentUsd: 0, Stages: [], Measures: { Documents: 979, IndexCurrent: null }, NextAction: null }))
      .toEqual({ state: 'Ready', spentUsd: 0, stages: [], measures: { documents: 979, indexCurrent: null } });
  });

  it('leaves anything that is not an object as it is', () => {
    expect(shape('text')).toBe('text');
  });
});

describe('the folders a command is told about', () => {
  it('are passed on, and a key is not', () => {
    expect(baseEnv({ AI_TRIAD_DATA_ROOT: 'd', AI_TRIAD_SOURCES_ROOT: 's', AI_API_KEY: 'k' })).toEqual({ AI_TRIAD_DATA_ROOT: 'd', AI_TRIAD_SOURCES_ROOT: 's' });
  });
});
