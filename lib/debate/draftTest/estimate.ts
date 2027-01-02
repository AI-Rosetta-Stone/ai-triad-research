// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What testing some passages will cost and how long it will take (t/4003), as a range: nobody knows before the start
// which passages will draw an objection. Browser-safe: the caller gives the prices.
//
// A reader's prompt is the whole draft plus the camp's idea list, so the draft's length drives the cost and the
// passage's own length hardly matters. Sizes and times come from two runs on claude-sonnet-5-6, 2027-01-01: S. 2691,
// four passages ($2.52, t/4009#7), and five passages of S. 3312, a bill six times as long ($6.37, t/4013#3). The idea
// list was measured as it is sent since t/3983. Other models are priced with the same sizes; no time is given for them.
//
// On Claude a critic's draft is stored once per passage and re-read after that (t/4017), measured on one passage of S. 3312.

import type { TokenUsage } from '../../ai-client/types.js';
import { draftCallCounts, draftWording, type DraftCallCounts } from './callCount.js';
import { MAX_ROUNDS, MAX_ROUNDS_FIXED } from './runPart.js';
import type { DraftPart, DraftTest } from './types.js';

const TIMED_MODEL = 'claude-sonnet-5-6';

/** The top of each range is raised by this much: it rests on two runs, and a retest must not cost more than was said. */
const TOP_MARGIN = 1.15;

const CHARS_PER_TOKEN = 3.2;

/** What a reader's prompt holds besides the draft and the passage: its values, the idea list and the task. */
const READER_CHARS = { low: 28_000, high: 36_000 } as const;

/** The most of the EARLIER PARTS text a reader is sent; none is sent for the first passage. */
const EARLIER_CHARS = 6_000;

/** For a model that stores (t/4017): what a reader's prompt holds besides the draft in the stored text, and after it
 *  besides the passage and the earlier parts. */
const STORED_CHARS = { low: 22_000, high: 30_000 } as const;
const NEW_CHARS = { low: 2_000, high: 8_000 } as const;

/** One step of a passage: tokens out and seconds, and for a step that does not read the draft, tokens in. */
interface Step { tokensOut: number; seconds: number }

const MEASURED = {
  /** A turn that objects to nothing. */
  quietTurn: { tokensOut: 250, seconds: 2 },
  turn: { tokensOut: 1_700, seconds: 13 },
  why: { tokensOut: 2_800, seconds: 20 },
  summary: { tokensIn: 6_500, tokensOut: 5_600, seconds: 27 },
  check: { tokensIn: 8_000, tokensOut: 2_300, seconds: 11 },
  join: { tokensIn: 3_000, tokensOut: 200, seconds: 2 },
  mark: { tokensIn: 6_500, tokensOut: 1_900, seconds: 10 },
  /** From 54 calls on public passages (t/4030#12), a little above the median; it does not read the draft. */
  wording: { tokensIn: 3_500, tokensOut: 3_000, seconds: 18 },
} as const;

export interface DraftEstimateOptions {
  /** How many debaters the debate has. */
  debaters: number;
  /** The model that runs the debate, and the one that reads the list a second time. */
  model: string;
  checkModel: string;
  /** Dollars for one call; undefined when the model has no price. */
  price: (model: string, usage: TokenUsage) => number | undefined;
  /** Whether the debate's model stores the text it is told to and charges less to read it again: Claude (t/4017). */
  stores?: boolean;
}

export interface DraftRange { low: number; high: number }

export interface DraftEstimate {
  calls: DraftCallCounts;
  /** Absent when either model has no price: show no dollars. */
  usd?: DraftRange;
  /** Absent when the debate model's calls have not been timed: show no time. */
  seconds?: DraftRange;
}

/** `tokensIn` is the input paid at the usual price; `stored` and `reread` are the draft's, on a model that stores. */
interface Call extends Step { tokensIn: number; model: string; stored?: number; reread?: number }

/** The calls for one passage: the fewest (one round, no objection) and the most (every round, then the whole list). */
function passageCalls(part: DraftPart, draftChars: number, o: DraftEstimateOptions): { low: Call[]; high: Call[] } {
  const passage = part.text.length;
  const reading = (chars: number): number => Math.ceil((chars + draftChars + passage) / CHARS_PER_TOKEN);
  const call = (step: Step, tokensIn: number, model: string = o.model): Call => ({ tokensOut: step.tokensOut, seconds: step.seconds, tokensIn, model });
  const listing = (step: Step & { tokensIn: number }, model?: string): Call => call(step, step.tokensIn + Math.ceil(passage / CHARS_PER_TOKEN), model);
  const each = (n: number, c: Call): Call[] => Array.from({ length: n }, () => c);
  const rounds = part.fixed ? MAX_ROUNDS_FIXED : MAX_ROUNDS;
  const tokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);
  const full = reading(READER_CHARS.high + EARLIER_CHARS);
  // Each critic's first call on a passage stores its draft; its later rounds and its reasons re-read it.
  const readers = (step: Step, count: number, size: 'low' | 'high', uses: 'stored' | 'reread'): Call[] => {
    if (!o.stores) return each(count, call(step, size === 'low' ? reading(READER_CHARS.low) : full));
    const after = passage + NEW_CHARS[size] + (size === 'high' ? EARLIER_CHARS : 0);
    return each(count, { ...call(step, tokens(after)), [uses]: tokens(draftChars + STORED_CHARS[size]) });
  };
  return {
    low: readers(MEASURED.quietTurn, o.debaters, 'low', 'stored'),
    high: [
      ...readers(MEASURED.turn, o.debaters, 'high', 'stored'),
      ...readers(MEASURED.turn, o.debaters * (rounds - 1), 'high', 'reread'),
      listing(MEASURED.summary),
      listing(MEASURED.check, o.checkModel),
      listing(MEASURED.join),
      listing(MEASURED.mark),
      ...(draftWording.inApp && !part.fixed ? [listing(MEASURED.wording)] : []),
      ...readers(MEASURED.why, o.debaters, 'high', 'reread'),
    ],
  };
}

function dollars(calls: readonly Call[], price: DraftEstimateOptions['price']): number | undefined {
  let sum = 0;
  for (const c of calls) {
    const usd = price(c.model, {
      promptTokens: c.tokensIn,
      completionTokens: c.tokensOut,
      ...(c.stored ? { cacheWriteTokens: c.stored } : {}),
      ...(c.reread ? { cachedTokens: c.reread } : {}),
    });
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
  // Every reader is sent the whole draft, whichever passages are ticked.
  const draftChars = test.parts.reduce((sum, p) => sum + p.text.length, 0);
  const passages = test.parts.filter(p => partIds.includes(p.id)).map(p => passageCalls(p, draftChars, options));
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
