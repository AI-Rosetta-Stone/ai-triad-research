// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2293 (TL p/16#1147): the budget of the hosted round-titles run: 20 runs per signed-in user per UTC day and $1.00 per UTC day site-wide
// (runtimeConfig `roundTitles`), on the server's own key only. It is its OWN instance of the daily budget the glossary draft uses, with its own
// record prefixes, so a busy day of round titles never locks an admin out of the glossary drafts and the reverse. When a limit is reached the run
// is `skipped` (the route says so in `round_titles_attempt`, with a WARN); it is never an error to the user.

import { createDailyAiBudget } from './dailyAiBudget.js';

export const ROUND_TITLES_COUNTER_PREFIX = 'round-titles-counter';
export const ROUND_TITLES_SPEND_PREFIX = 'round-titles-spend';
export const ROUND_TITLES_BUDGET_INVALID_INPUT = 'ROUND_TITLES_BUDGET_INVALID_INPUT';
export const ROUND_TITLES_BUDGET_RECORD_INVALID = 'ROUND_TITLES_BUDGET_RECORD_INVALID';

export const roundTitlesBudget = createDailyAiBudget({
  counterPrefix: ROUND_TITLES_COUNTER_PREFIX,
  spendPrefix: ROUND_TITLES_SPEND_PREFIX,
  logComponent: 'round-titles-budget',
  what: 'round titles run',
  invalidInputCode: ROUND_TITLES_BUDGET_INVALID_INPUT,
  recordInvalidCode: ROUND_TITLES_BUDGET_RECORD_INVALID,
});
