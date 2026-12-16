// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2364 (PI D-188; Debate Engine p/245#84; Second Opinion p/355#35 condition 1): the budget of the lead image PHRASE call, the one model call the pick may
// make when the title queries find nothing. Per signed-in user per UTC day and $0.50 per UTC day site-wide (runtimeConfig `leadImageQuery`), on the server's own
// key. It is its OWN instance of the daily budget, with its own record prefixes, so neither the glossary drafts nor the round titles draw on it. A refused
// admission is never an error: the pick goes on with the title cascade alone (ai/leadImageQueryPick.ts).

import { createDailyAiBudget } from './dailyAiBudget.js';

export const LEAD_IMAGE_QUERY_COUNTER_PREFIX = 'lead-image-query-counter';
export const LEAD_IMAGE_QUERY_SPEND_PREFIX = 'lead-image-query-spend';
export const LEAD_IMAGE_QUERY_BUDGET_INVALID_INPUT = 'LEAD_IMAGE_QUERY_BUDGET_INVALID_INPUT';
export const LEAD_IMAGE_QUERY_BUDGET_RECORD_INVALID = 'LEAD_IMAGE_QUERY_BUDGET_RECORD_INVALID';

export const leadImageQueryBudget = createDailyAiBudget({
  counterPrefix: LEAD_IMAGE_QUERY_COUNTER_PREFIX,
  spendPrefix: LEAD_IMAGE_QUERY_SPEND_PREFIX,
  logComponent: 'lead-image-query-budget',
  what: 'lead image phrase call',
  invalidInputCode: LEAD_IMAGE_QUERY_BUDGET_INVALID_INPUT,
  recordInvalidCode: LEAD_IMAGE_QUERY_BUDGET_RECORD_INVALID,
});
