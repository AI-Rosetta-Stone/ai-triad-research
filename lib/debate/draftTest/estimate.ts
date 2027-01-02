// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What testing some passages will cost and how long it will take (t/4003), as a range: nobody knows before the start
// which passages will draw an objection. Browser-safe: the caller gives the prices.
//
// Sizes and times were measured on one run of S. 2691, four passages, on claude-sonnet-5-6, 2027-01-01 (t/4009#7,
// $2.52). The prompts are mostly the idea list, so a passage's own length adds little. Other models are priced with the
// same sizes; no time is given for them.

import { draftCallCounts, type DraftCallCounts } from './callCount.js';
import { MAX_ROUNDS, MAX_ROUNDS_FIXED } from './runPart.js';
import type { DraftPart, DraftTest } from './types.js';

const TIMED_MODEL = 'claude-sonnet-5-6';

/** The top of each range is raised by this much: it rests on one run, and a retest must not cost more than was said. */
const TOP_MARGIN = 1.15;

interface Size { tokensIn: number; tokensOut: number; seconds: number }

const size = (tokensIn: number, tokensOut: number, seconds: number): Size => ({ tokensIn, tokensOut, seconds });

/** One call of each step, without the passage's own text. */
const MEASURED = {
  /** A turn that objects to nothing. */
  quietTurn: size(13_500, 250, 3),
  turn: size(18_500, 1_500, 12),
  summary: size(5_500, 4_900, 27),
  check: size(6_500, 2_000, 11),
  join: size(1_500, 200, 2),
  mark: size(3_000, 1_400, 10),
  why: size(19_000, 2_700, 19),
} as const;

export interface DraftEstimateOptions {
  /** How many debaters the debate has. */
  debaters: number;
  /** The model that runs the debate, and the one that reads the list a second time. */
  model: string;
  checkModel: string;
  /** Dollars for one call; undefined when the model has no price. */
  price: (model: string, tokensIn: number, tokensOut: number) => number | undefined;
}

export interface DraftRange { low: number; high: number }

export interface DraftEstimate {
  calls: DraftCallCounts;
  /** Absent when either model has no price: show no dollars. */
  usd?: DraftRange;
  /** Absent when the debate model's calls have not been timed: show no time. */
  seconds?: DraftRange;
}

interface Call extends Size { model: string }

/** The calls for one passage: the fewest (one round, no objection) and the most (every round, then the whole list). */
function passageCalls(part: DraftPart, o: DraftEstimateOptions): { low: Call[]; high: Call[] } {
  const passage = Math.ceil(part.text.length / 4);
  const call = (s: Size, model: string = o.model, extra = passage): Call => ({ ...s, tokensIn: s.tokensIn + extra, model });
  const each = (n: number, c: Call): Call[] => Array.from({ length: n }, () => c);
  const rounds = part.fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS;
  return {
    low: each(o.debaters, call(MEASURED.quietTurn)),
    high: [
      ...each(o.debaters * rounds, call(MEASURED.turn)),
      call(MEASURED.summary),
      call(MEASURED.check, o.checkModel),
      call(MEASURED.join, o.model, 0),
      call(MEASURED.mark),
      ...each(o.debaters, call(MEASURED.why)),
    ],
  };
}

function dollars(calls: readonly Call[], price: DraftEstimateOptions['price']): number | undefined {
  let sum = 0;
  for (const c of calls) {
    const usd = price(c.model, c.tokensIn, c.tokensOut);
    if (usd === undefined) return undefined;
    sum += usd;
  }
  return sum;
}

const seconds = (calls: readonly Call[]): number => calls.reduce((sum, c) => sum + c.seconds, 0);

/**
 * The estimate for these passages: all the ticked ones before a test, or the one being tested again. The calls run one
 * after another. The first look at the whole draft is not in it. Ids that are not passages of this draft add nothing.
 */
export function draftEstimate(test: DraftTest, partIds: readonly string[], options: DraftEstimateOptions): DraftEstimate {
  const passages = test.parts.filter(p => partIds.includes(p.id)).map(p => passageCalls(p, options));
  const low = passages.flatMap(p => p.low);
  const high = passages.flatMap(p => p.high);
  const lowUsd = dollars(low, options.price);
  const highUsd = dollars(high, options.price);
  return {
    calls: draftCallCounts(test, partIds, options.debaters),
    ...(lowUsd === undefined || highUsd === undefined ? {} : { usd: { low: lowUsd, high: highUsd * TOP_MARGIN } }),
    ...(options.model === TIMED_MODEL ? { seconds: { low: seconds(low), high: seconds(high) * TOP_MARGIN } } : {}),
  };
}
