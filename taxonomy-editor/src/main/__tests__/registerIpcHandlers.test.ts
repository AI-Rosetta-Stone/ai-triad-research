// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1971 slice 2 (Quality pin): registerIpcHandlers(ctx) installs the taxonomy, entity and inquiry
 * handler groups with the context it was given. Every registrar is replaced by a spy.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/index.js';

const h = vi.hoisted(() => {
  const state = { calls: [] as { group: string; args: unknown[] }[] };
  return { state, spy: (group: string) => (...args: unknown[]): void => { state.calls.push({ group, args }); } };
});

vi.mock('../ipc/taxonomyHandlers.js', () => ({ registerTaxonomyHandlers: h.spy('taxonomy') }));
vi.mock('../ipc/reflectionReviewHandlers.js', () => ({ registerReflectionReviewHandlers: h.spy('reflectionReview') })); // t/3564
vi.mock('../ipc/sourceHandlers.js', () => ({ registerSourceHandlers: h.spy('source') }));
vi.mock('../ipc/aiHandlers.js', () => ({ registerAiHandlers: h.spy('ai') }));
vi.mock('../ipc/debateHandlers.js', () => ({ registerDebateHandlers: h.spy('debate') }));
vi.mock('../ipc/chatHandlers.js', () => ({ registerChatHandlers: h.spy('chat') }));
vi.mock('../ipc/apiKeyHandlers.js', () => ({ registerApiKeyHandlers: h.spy('apiKey') }));
vi.mock('../ipc/dataRepoHandlers.js', () => ({ registerDataRepoHandlers: h.spy('dataRepo') }));
vi.mock('../ipc/organizationHandlers.js', () => ({ registerOrganizationHandlers: h.spy('organization') }));
vi.mock('../ipc/entityHandlers.js', () => ({ registerEntityHandlers: h.spy('entity') }));
vi.mock('../ipc/mentionHandlers.js', () => ({ registerMentionHandlers: h.spy('mention') }));
vi.mock('../ipc/flightRecorderHandlers.js', () => ({ registerFlightRecorderHandlers: h.spy('flightRecorder') }));
vi.mock('../ipc/debateRoundTitlesHandler.js', () => ({ registerDebateRoundTitlesHandler: h.spy('debateRoundTitles') })); // t/2292
vi.mock('../ipc/communityHandlers.js', () => ({ registerCommunityHandlers: h.spy('community') }));
vi.mock('../ipc/systemHandlers.js', () => ({ registerSystemHandlers: h.spy('system') }));
vi.mock('../ipc/prefsHandlers.js', () => ({ registerPrefsHandlers: h.spy('prefs') }));
vi.mock('../ipc/ollamaHandlers.js', () => ({ registerOllamaHandlers: h.spy('ollama') }));
vi.mock('../ipc/opedHandlers.js', () => ({ registerOpEdHandlers: h.spy('oped') }));
vi.mock('../ipc/briefExportHandlers.js', () => ({ registerBriefExportHandlers: h.spy('briefExport') }));
vi.mock('../ipc/inquiryHandlers.js', () => ({ registerInquiryHandlers: h.spy('inquiry') }));
vi.mock('../ipc/debateLeadImageHandler.js', () => ({ registerDebateLeadImageHandler: h.spy('debateLeadImage') })); // t/2249
vi.mock('../ipc/topicHandlers.js', () => ({ registerTopicHandlers: h.spy('topic') })); // t/3047
vi.mock('../ipc/topicSetupHandlers.js', () => ({ registerTopicSetupHandlers: h.spy('topicSetup') })); // t/3191
vi.mock('../ipc/newTopicHandlers.js', () => ({ registerNewTopicHandlers: h.spy('newTopic'), setupFolder: () => null })); // t/3190
vi.mock('../ipc/topicSwitchHandlers.js', () => ({ registerTopicSwitchHandlers: h.spy('topicSwitch') })); // t/3344

import { registerIpcHandlers } from '../ipcHandlers.js';

describe('registerIpcHandlers(ctx)', () => {
  beforeEach(() => { h.state.calls = []; });

  it('installs every group once', () => {
    registerIpcHandlers(BUILTIN_AI_CONTEXT);
    expect(h.state.calls.map(c => c.group).sort()).toEqual([
      'ai', 'apiKey', 'briefExport', 'chat', 'community', 'dataRepo', 'debate', 'debateLeadImage', 'debateRoundTitles', 'entity', 'flightRecorder', 'inquiry',
      'mention', 'newTopic', 'ollama', 'oped', 'organization', 'prefs', 'reflectionReview', 'source', 'system', 'taxonomy', 'topic', 'topicSetup', 'topicSwitch',
    ]);
  });

  it.each(['taxonomy', 'entity', 'inquiry', 'reflectionReview'])('hands the %s group the context it was given', (group) => {
    registerIpcHandlers(BUILTIN_AI_CONTEXT);
    expect(h.state.calls.find(c => c.group === group)?.args).toEqual([BUILTIN_AI_CONTEXT]);
    expect(h.state.calls.find(c => c.group === group)?.args[0]).toBe(BUILTIN_AI_CONTEXT);
  });
});
