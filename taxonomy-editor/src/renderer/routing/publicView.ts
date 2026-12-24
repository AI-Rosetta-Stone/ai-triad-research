// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-4: which public (no app shell) page a path names. Lifted out of index.tsx so it can be tested; index.tsx maps the kind to its view. The path is the
// page's path with any topic prefix already removed (`pagePath()` in lib/siteAddress.ts), so a link under /t/<id>/ picks the same page as the unprefixed one.

export type PublicViewKind = 'sourceMark' | 'pov' | 'opedIndex' | 'oped' | 'inquiry' | 'communityDraft';

export function publicViewOf(path: string): PublicViewKind | null {
  if (path.startsWith('/share/pov/')) return 'pov';
  if (path === '/share/source-mark') return 'sourceMark'; // t/3155: the page that explains the 'No source' mark
  if (path === '/share/opeds' || path === '/share/opeds/') return 'opedIndex';
  if (path.startsWith('/share/oped/')) return 'oped';
  if (path.startsWith('/inquiries/')) return 'inquiry';
  if (path.startsWith('/community/draft/')) return 'communityDraft'; // t/924: signed-in review page for a community draft
  return null;
}
