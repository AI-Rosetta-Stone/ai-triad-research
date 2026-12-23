// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 condition 1: on the web, a Markdown, text, PDF or package export reads the debate with the asking component's camps. Without them it
// is refused with an ActionableError that names the bridge, never built with no topic; a JSON export needs none.

import { describe, it, expect } from 'vitest';
import { api } from './web-bridge';
import { ActionableError } from '@lib/debate/errors';

const session = { id: 'd1', title: 'T', created_at: 'x', updated_at: 'x', phase: 'complete', topic: { original: 'o', final: 'f' }, active_povers: [], user_is_pover: false, transcript: [] };

describe('exportDebateToFile on the web without camps (t/2778)', () => {
  it.each(['markdown', 'text', 'pdf', 'package'] as const)('%s is refused with an ActionableError naming the bridge', async (format) => {
    let err: unknown;
    try { await api.exportDebateToFile(session, format, { includeTaxonomyRefs: true }); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ActionableError);
    expect(err).toMatchObject({
      goal: `Export the debate as ${format}`,
      problem: "The export options carry no topic camps, so the synthesis brief cannot be built for the debate's topic",
      location: 'src/renderer/bridge/web-bridge.ts exportDebateToFile',
      nextSteps: ['Pass the camps of the topic the debate is read under (useTopic()) in the export options, as DebateTab does'],
    });
  });
});
