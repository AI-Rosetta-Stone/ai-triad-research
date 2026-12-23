// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/678 (PI decision 5e, t/574#13; TL p/10#315): a source's full text and file are sign-in only. The server says so
// either with 403 reason `anon_route_blocked` (/api/snapshots/:sourceId, /api/source-documents/:docId/file) or with
// `signInRequired: true` on the /api/source-documents/:docId resolution. The renderer shows a sign-in prompt in
// either case, never the raw 403 or an empty pane.

/** True when a bridge error is the server's sign-in-required refusal for an anonymous caller. */
export function isSignInRequiredError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { httpStatus?: number; problem?: unknown; message?: unknown };
  if (e.httpStatus !== 403) return false;
  return /anon_route_blocked/.test(`${String(e.problem ?? '')} ${String(e.message ?? '')}`);
}

/** t/1986: true when a bridge error is HTTP 401 or 403 (the server refused this caller). A poller that gets one stops for good: asking again changes nothing. */
export function isAuthRefusalError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { httpStatus?: unknown }).httpStatus;
  return status === 401 || status === 403;
}

export type SnapshotResult = { content: string; signInRequired?: boolean } | null;

/** The web snapshot load: a sign-in refusal becomes `{ signInRequired }`; any other failure takes `onOtherError`. */
export function snapshotOrSignIn(request: Promise<unknown>, onOtherError: (err: unknown) => SnapshotResult): Promise<SnapshotResult> {
  return request
    .then((r) => r as SnapshotResult)
    .catch((err: unknown) => (isSignInRequiredError(err) ? { content: '', signInRequired: true } : onOtherError(err)));
}

/** t/2836: the request path for a route keyed by a source or document id. An id that is a URL goes as `?id=`: in the path, the hosted edge decodes `%2F` and
 *  merges `//`, so the route is not matched (404). The server turns the query form back into the path form (t/2835). Every other id stays in the path. */
export function urlIdRequestPath(base: string, id: string, suffix = '', query = ''): string {
  if (!id.includes('/')) return `${base}/${encodeURIComponent(id)}${suffix}${query ? `?${query}` : ''}`;
  return `${base}${suffix}?id=${encodeURIComponent(id)}${query ? `&${query}` : ''}`;
}
