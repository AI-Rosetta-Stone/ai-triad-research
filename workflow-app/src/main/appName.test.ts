// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2197: the displayed names come from the topic; the AI topic's strings stay character for character.

import { describe, it, expect, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/index.js';
import { appNames, displayTopicName, FALLBACK_TOPIC_NAME } from './appName';

describe('appNames', () => {
  it('AI topic: every displayed string is what it was before the change (parity rule)', () => {
    const warn = vi.fn();
    expect(appNames(BUILTIN_AI_CONTEXT, warn)).toEqual({
      appName: 'AI Triad Workflow',
      welcomeHeading: 'AI Triad Workflow Pipeline',
      cannotStart: 'AI Triad Workflow cannot start',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('another topic: its own name shows, nothing of the AI name', () => {
    const names = appNames({ name: 'Energy Policy' });
    expect(names.appName).toBe('Energy Policy Workflow');
    expect(JSON.stringify(names)).not.toContain('AI Triad');
  });

  it.each([undefined, '', '   '])('a missing or blank name (%j) falls back to today\'s text and WARNs', (name) => {
    const warn = vi.fn();
    expect(displayTopicName({ name: name as unknown as string }, warn)).toBe(FALLBACK_TOPIC_NAME);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/^WARN workflow-app: .*no name/);
  });
});
