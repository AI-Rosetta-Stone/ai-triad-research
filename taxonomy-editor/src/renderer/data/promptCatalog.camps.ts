// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { CampSlice } from '@lib/debate/campSlice';

/** t/2754: the catalog shows templates, so the camp names in the prompts' examples are placeholders, not any topic's camps. */
export const CATALOG_CAMPS = {
  id: '{topic_id}',
  campKeys: ['{camp_a}', '{camp_b}', '{camp_c}'],
  camps: ['a', 'b', 'c'].map(n => ({ key: `{camp_${n}}`, label: `{Camp ${n.toUpperCase()}}`, prefix: `{camp_${n}}` })),
} as unknown as CampSlice;
