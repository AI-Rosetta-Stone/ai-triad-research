// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2892 (Debate Engine 2, CL 2): the text the debaters' policy-action list is ranked against, so the desktop debaters see the policies the debate topic
// calls for, as the engine path does (lib/debate/debateEngine/taxonomyContext.ts). Without a debate the query is empty and the fixed list stays.

import { policyQueryText } from '@lib/debate/policySelect';
import type { DebateSession } from '../types/debate';

/** The policy query of a debate: its topic, title, description and background (URLs dropped). */
export function debatePolicyQuery(debate: Pick<DebateSession, 'topic'> | null | undefined): string | undefined {
  const t = debate?.topic;
  if (!t) return undefined;
  return policyQueryText([t.final, t.title, t.description, t.background]);
}
