// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1969 S2: the routing of the topic loader's warnings (carried from the S1b gate, p/376#35): error -> error level, anything else -> warn, component 'topic'.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { errorMock, warnMock } = vi.hoisted(() => ({ errorMock: vi.fn(), warnMock: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { server: { error: errorMock, warn: warnMock, info: vi.fn(), debug: vi.fn() } } }));
import { logTopicWarning } from '../topicWarn.js';

beforeEach(() => { errorMock.mockClear(); warnMock.mockClear(); });

describe('logTopicWarning (t/1969 S2)', () => {
  it('an error-level topic message is logged at ERROR with component topic, and not at warn', () => {
    logTopicWarning('error', 'topic manifest (ref main): invalid');
    expect(errorMock).toHaveBeenCalledWith({ component: 'topic' }, 'topic manifest (ref main): invalid');
    expect(warnMock).not.toHaveBeenCalled();
  });
  it('a warn-level topic message is logged at WARN with component topic, and not at error', () => {
    logTopicWarning('warn', 'topic manifest (ref main): topic.json is absent');
    expect(warnMock).toHaveBeenCalledWith({ component: 'topic' }, 'topic manifest (ref main): topic.json is absent');
    expect(errorMock).not.toHaveBeenCalled();
  });
});
