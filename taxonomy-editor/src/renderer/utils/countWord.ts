// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** A topic has two to five perspectives (lib/topic/schema.ts); the sentences that count them say the number as a word (t/3348). */
export const countWord = (n: number): string => ['zero', 'one', 'two', 'three', 'four', 'five'][n] ?? String(n);
