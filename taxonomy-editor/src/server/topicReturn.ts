// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2383 (PA t/2383#1, Security's rule for the draft link t/929#2): a sign-in started under /t/<id>/ returns to /t/<id>/. Nothing the visitor controls is ever a redirect target: the prefix is
// REBUILT here from the topic id the request resolved to (the prefix step's validated, listed id), never read from a parameter. The default topic has no prefix, so every unprefixed address keeps
// the exact strings it has always had.

import { isTopicId } from '../../../lib/topic/topicId.js';

/** The URL prefix of a NON-default topic (`/t/<id>`), or '' for the default topic (no id) and for anything that is not a valid topic id. */
export function topicUrlPrefix(topicId: string | undefined): string {
  return typeof topicId === 'string' && isTopicId(topicId) ? `/t/${topicId}` : '';
}

