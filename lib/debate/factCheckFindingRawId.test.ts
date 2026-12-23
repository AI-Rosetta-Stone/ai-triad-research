// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 (tests first): the fact-check finding's raw-identifier rule on the AI topic, pinned before the camp prefixes come from the topic.
// A finding is dropped when it names a node id of an AI camp (acc-, saf-, skp-) or a cross-cutting one (cc-), a conflict id, an arXiv id or
// a URL, case-insensitively; a point may carry an id (it is the speaker's).

import { describe, it, expect } from 'vitest';
import { parseFactCheckFinding, RAW_ID } from './factCheckFinding.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the fact-check rule takes the topic's camps (condition 1)
const finding = (text: string) => parseFactCheckFinding({ finding: `Accurate. ${text}`, finding_points: ['a'] }, 'supported', BUILTIN_AI_CONTEXT);

describe('parseFactCheckFinding raw identifiers on the AI topic (t/2778 pins)', () => {
  it.each(['acc-beliefs-012', 'saf-desires-001', 'skp-intentions-123', 'cc-beliefs-004', 'SAF-Beliefs-001'])('drops a finding that names %s', (id) => {
    expect(finding(`The claim matches ${id} closely enough here.`)).toEqual({ dropped: `finding contains a raw identifier ('${id}')` });
  });

  it.each(['conflict-abc123def', '2601.11699v4', 'https://example.org/report'])('drops a finding that names %s', (id) => {
    expect(finding(`The claim matches ${id} closely enough here.`).dropped).toBe(`finding contains a raw identifier ('${id}')`);
  });

  it('keeps a finding that names another prefix or a near miss', () => {
    for (const text of ['The claim matches grw-beliefs-001 closely enough.', 'The claim matches acc-beliefs-01 closely enough.', 'Seen in sit-beliefs-001 closely enough.']) {
      expect(finding(text).dropped, text).toBeUndefined();
    }
  });

  it('a point may carry a node id', () => {
    expect(parseFactCheckFinding({ finding: 'Accurate. The figure holds across the full period.', finding_points: ['As acc-beliefs-012 says.'] }, 'supported', BUILTIN_AI_CONTEXT).dropped).toBeUndefined();
  });

  it('RAW_ID stays the AI pattern', () => {
    expect(RAW_ID.source).toBe('\\b\\d{4}\\.\\d{4,5}(?:v\\d+)?\\b|\\b(?:acc|saf|skp|cc)-[a-z]+-\\d{3}\\b|\\bconflict-[a-z0-9-]{6,}|https?:\\/\\/\\S+');
    expect(RAW_ID.flags).toBe('i');
  });
});
