// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3809: creating a Test my draft debate sends the draft to no model, so no title is drafted for it.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { draftDebateTitle, record } = vi.hoisted(() => ({ draftDebateTitle: vi.fn().mockResolvedValue(null), record: vi.fn() }));
vi.mock('@lib/debate/debateTitle', async orig => ({ ...await orig<object>(), draftDebateTitle }));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('../shared/modelConfig', () => ({ getCritiqueModel: (m: string) => m }));

import { runInteractiveTitleDraft } from '../shared/debateTitleRun';
import { recordPersonalLoad } from '../shared/loadDebateSteps';

const run = (use?: string) => runInteractiveTitleDraft(() => ({ communityReadOnly: false, activeDebate: { id: 'd1', title: 'T', source_type: 'document', source_content: 'The draft.', topic: { final: 'Discuss: x' }, transcript: [], use } }), vi.fn(), 'm', 'T');

describe('the automatic title (t/3809)', () => {
  beforeEach(() => draftDebateTitle.mockClear());

  it('is not drafted for a Test my draft debate', async () => {
    await run('test_draft');
    expect(draftDebateTitle).not.toHaveBeenCalled();
  });

  it('is still drafted for any other document debate', async () => {
    await run(undefined);
    expect(draftDebateTitle).toHaveBeenCalledTimes(1);
  });
});

describe('reopening a debate (t/3809)', () => {
  const topicLogged = (use?: string) => {
    record.mockClear();
    recordPersonalLoad({ use, topic: { final: 'My unpublished first line' }, transcript: [] } as never, 'd1', 'r1');
    return record.mock.calls.map(c => c[0]).find(e => e.message === 'debate.start').data.topic;
  };
  it('logs no line of a draft debate', () => expect(topicLogged('test_draft')).toBe('Test my draft'));
  it('logs an ordinary debate\'s topic as before', () => expect(topicLogged(undefined)).toBe('My unpublished first line'));
});
