// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The setup files' types, taken from what the bridge answers: the renderer reads lib/topic only through its browser entry.

import type { TopicFlowRead, TopicScopeRead, TopicStatus } from '../../../shared/topicSetupContract';

export type SetupFlow = Extract<TopicFlowRead, { state: 'ok' }>['flow'];
export type SetupScope = Extract<TopicScopeRead, { state: 'ok' }>['scope'];
export type StageId = TopicStatus['stages'][number]['stage'];
