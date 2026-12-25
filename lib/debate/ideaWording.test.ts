// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { computeDescriptionHash } from './debateTestedHash.js';
import { citedIdeaIds, recordIdeaWording } from './ideaWording.js';
import type { DebateSession } from './types.js';

const idea = (id: string, description: string) => ({ id, label: id, description });
const taxonomy = (text: string) => ({
  camps: { growth: { nodes: [idea('gro-B-001', text)] } },
  situations: { nodes: [idea('cc-001', 'A blackout.')] },
}) as never;

describe('recordIdeaWording (t/3327)', () => {
  it('records each loaded idea once, keeping the wording first used', () => {
    const session = { transcript: [] } as unknown as DebateSession;
    recordIdeaWording(session, taxonomy('Old wording.'), ['gro-B-001', 'cc-001', 'gro-B-999']);
    recordIdeaWording(session, taxonomy('New wording.'), ['gro-B-001']);
    expect(session.idea_wording_hashes).toEqual({
      'gro-B-001': computeDescriptionHash('Old wording.'),
      'cc-001': computeDescriptionHash('A blackout.'),
    });
  });

  it('adds no field when nothing loaded was used', () => {
    const session = { transcript: [] } as unknown as DebateSession;
    recordIdeaWording(session, taxonomy('x'), ['nothing']);
    expect('idea_wording_hashes' in session).toBe(false);
  });

  it('reads cited ids from turns and from the argument network', () => {
    const session = {
      transcript: [{ taxonomy_refs: [{ node_id: 'gro-B-001' }] }],
      argument_network: { nodes: [{ taxonomy_refs: ['cc-001'] }, {}] },
    } as unknown as DebateSession;
    expect(citedIdeaIds(session)).toEqual(['gro-B-001', 'cc-001']);
  });
});
