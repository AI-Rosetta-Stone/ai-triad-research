// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2053 (PI request): find a debate by its id. A pasted full id, an id prefix of 8 or more characters, or a debate URL
// matches the debate whose id it names, in the My and Community lists. Pure, so the list filters and the tests share it.

/** A debate id is a UUID: hex digits and dashes. A prefix shorter than this is ordinary search text, not an id. */
export const MIN_ID_PREFIX = 8;

const MAX_ID_LENGTH = 36;
const ID_TOKEN = /^[0-9a-f][0-9a-f-]*$/;
const URL_ID_SEGMENT = /\/debate\/([0-9a-f][0-9a-f-]*)(?=$|[/?#])/;

/** The id (or id prefix) a query names: the id segment of a debate URL, or the whole query when it looks like an id of 8+ characters. Null for ordinary search text. */
export function debateIdFromQuery(query: string): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const fromUrl = q.match(URL_ID_SEGMENT)?.[1];
  const token = fromUrl ?? q;
  if (!ID_TOKEN.test(token)) return null;
  if (token.length < MIN_ID_PREFIX || token.length > MAX_ID_LENGTH) return null;
  return token;
}

/** True when `ids` holds an id the query names: an exact match, or the query is an id prefix. */
export function matchesDebateId(ids: ReadonlyArray<string | null | undefined>, query: string): boolean {
  const wanted = debateIdFromQuery(query);
  if (!wanted) return false;
  return ids.some(id => typeof id === 'string' && id.toLowerCase().startsWith(wanted));
}
