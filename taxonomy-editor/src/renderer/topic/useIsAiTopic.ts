// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3509: the camp profiles, their one-line summaries and the camp tags are the AI topic's own. A camp's key does not say whose
// camp it is (a new topic may have a `skeptic`), so anything that shows them asks which topic is open.

import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTopic } from './TopicProvider';

export const useIsAiTopic = (): boolean => isBuiltinTopic(useTopic());
