// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import type { TopicContext } from '../topic/browser.js';

/**
 * The one narrow slice of a topic that the engine's leaf functions take (t/2778, PA ruling t/2778#9 and #17 condition 4): the camps (key, id prefix) and their
 * keys in declared order. Both a pack's context and a page's context have these members, so a function that takes a CampSlice works for either, and never
 * reads a member a page context would throw on.
 */
export type CampSlice = Pick<TopicContext, 'id' | 'camps' | 'campKeys'>;
