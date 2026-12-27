// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// IPC registrar (ADR-007 file-size-budget split, t/1689).
//
// This file was a single 1762-LOC function registering all main-process IPC
// handlers. Per ADR-007 it is now a thin registrar: the handlers live in
// cohesive per-domain modules under ./ipc/, each exporting a registerXHandlers()
// function, and this file installs each group. The SET of registered channel
// names is identical before/after — that identity is the no-behavior-change
// proof (mirrors the web-bridge/electron-bridge contract). Add new handlers to
// the appropriate ./ipc/ module (or a new one wired here), not inline.

import { registerReflectionReviewHandlers } from './ipc/reflectionReviewHandlers.js';
import { registerTaxonomyHandlers } from './ipc/taxonomyHandlers.js';
import { registerSourceHandlers } from './ipc/sourceHandlers.js';
import { registerAiHandlers } from './ipc/aiHandlers.js';
import { registerDebateHandlers } from './ipc/debateHandlers.js';
import { registerDebateRoundTitlesHandler } from './ipc/debateRoundTitlesHandler.js';
import { registerChatHandlers } from './ipc/chatHandlers.js';
import { registerApiKeyHandlers } from './ipc/apiKeyHandlers.js';
import { registerDataRepoHandlers } from './ipc/dataRepoHandlers.js';
import { registerTopicSwitchHandlers } from './ipc/topicSwitchHandlers.js';
import { registerOrganizationHandlers } from './ipc/organizationHandlers.js';
import { registerTopicSetupHandlers } from './ipc/topicSetupHandlers.js';
import { registerNewTopicHandlers, setupFolder } from './ipc/newTopicHandlers.js';
import { registerEntityHandlers } from './ipc/entityHandlers.js';
import { registerMentionHandlers } from './ipc/mentionHandlers.js';
import { registerFlightRecorderHandlers } from './ipc/flightRecorderHandlers.js';
import { registerCommunityHandlers } from './ipc/communityHandlers.js';
import { registerSystemHandlers } from './ipc/systemHandlers.js';
import { registerPrefsHandlers } from './ipc/prefsHandlers.js';
import { registerOllamaHandlers } from './ipc/ollamaHandlers.js';
import { registerOpEdHandlers } from './ipc/opedHandlers.js';
import { registerBriefExportHandlers } from './ipc/briefExportHandlers.js';
import { registerInquiryHandlers } from './ipc/inquiryHandlers.js';
import { registerDebateLeadImageHandler } from './ipc/debateLeadImageHandler.js';
import type { TopicContext } from '../../../lib/topic/index.js';
import { registerTopicHandlers } from './ipc/topicHandlers.js';

export function registerIpcHandlers(ctx: TopicContext): void {
  registerPrefsHandlers();
  registerOllamaHandlers();
  registerTaxonomyHandlers(ctx);
  registerReflectionReviewHandlers(ctx); // t/3564
  registerTopicHandlers(); // t/3047
  registerSourceHandlers();
  registerAiHandlers();
  registerDebateHandlers(ctx);
  registerDebateRoundTitlesHandler(ctx); // t/2292
  registerChatHandlers();
  registerApiKeyHandlers();
  registerDataRepoHandlers();
  registerTopicSwitchHandlers();
  registerOrganizationHandlers();
  registerEntityHandlers(ctx);
  registerNewTopicHandlers(registerTopicSetupHandlers(undefined, setupFolder)); // t/3191, t/3190
  registerMentionHandlers();
  registerFlightRecorderHandlers();
  registerCommunityHandlers(ctx);
  registerSystemHandlers();
  registerOpEdHandlers();
  registerBriefExportHandlers();
  registerInquiryHandlers(ctx);
  registerDebateLeadImageHandler(ctx); // t/2249
}
