// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// GLOSSARY_LINK_KINDS on the desktop (t/1884, PI bug t/1883): the ONE place main decides whether a glossary term may
// link to a non-entity item (organization, vocabulary, lineage). Prod turned term links on (D-102) and every reader
// of the glossary file carries the validator, so the desktop default is ON. An explicit 0, false, off or no (any case)
// is the rollback switch; any other value, or none, leaves it on. The same answer gates the search (which kinds are
// offered), the validator and the registry add, so what the picker offers is always what a save accepts.
// The server keeps its own reader (lib/debate/glossaryLinks.ts glossaryLinkKindsEnabled, off unless set).

const OFF_VALUES = new Set(['0', 'false', 'off', 'no']);

export function desktopLinkKindsEnabled(env: Record<string, string | undefined>): boolean {
  const v = env.GLOSSARY_LINK_KINDS;
  if (typeof v !== 'string') return true;
  return !OFF_VALUES.has(v.trim().toLowerCase());
}
