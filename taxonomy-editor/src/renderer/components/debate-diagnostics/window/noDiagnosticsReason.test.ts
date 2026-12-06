// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1323: the entry pane names the real reason an entry has no diagnostics, and never claims 'before always-on'.

import { describe, it, expect } from 'vitest';
import { noDiagnosticsReason, noDiagnosticsOverviewReason, NO_DIAGNOSTICS_TEXT } from './noDiagnosticsReason';

describe('noDiagnosticsReason (t/1323)', () => {
  it('community copy: diagnostics are not published', () => {
    const r = noDiagnosticsReason({ community_metadata: { submitted_by_display: 'x' } } as never, false);
    expect(r.kind).toBe('community');
    expect(r.text).toBe("Diagnostics aren't published with community debates.");
  });

  it('community wins over anonymous (a signed-out reader of a community debate)', () => {
    expect(noDiagnosticsReason({ community_metadata: {} } as never, true).kind).toBe('community');
  });

  it('a personal copy made from a community debate is not a community copy', () => {
    const r = noDiagnosticsReason({ community_metadata: {}, copied_from_community: 'c1' } as never, false);
    expect(r.kind).toBe('missing-entry');
  });

  it('anonymous reader and no diagnostics object at all: not kept without signing in', () => {
    const r = noDiagnosticsReason({}, true);
    expect(r.kind).toBe('anonymous');
    expect(r.text).toBe("Diagnostics aren't kept after a debate is saved without signing in. Sign in to keep them.");
  });

  it('anonymous reader but the debate HAS a diagnostics object: only this entry is missing', () => {
    expect(noDiagnosticsReason({ diagnostics: { entries: {} } }, true).kind).toBe('missing-entry');
  });

  it('signed-in (or unknown) reader, diagnostics exist, entry missing', () => {
    const r = noDiagnosticsReason({ diagnostics: { entries: {} } }, false);
    expect(r.kind).toBe('missing-entry');
    expect(r.text).toBe('No diagnostics were recorded for this turn.');
  });

  it('signed-in reader with no diagnostics object at all is not called anonymous', () => {
    expect(noDiagnosticsReason({}, false).kind).toBe('missing-entry');
  });

  // Overview line (Design p/86#14): only when the WHOLE debate has none; the single-missing-entry case stays in the pane.
  describe('noDiagnosticsOverviewReason', () => {
    it('community copy with no diagnostics: the community line', () => {
      expect(noDiagnosticsOverviewReason({ community_metadata: {} } as never, false)?.kind).toBe('community');
    });
    it('anonymous with no diagnostics object: the anonymous line', () => {
      expect(noDiagnosticsOverviewReason({}, true)?.kind).toBe('anonymous');
    });
    it('a debate that has captured entries gets no line, even a community copy', () => {
      expect(noDiagnosticsOverviewReason({ community_metadata: {}, diagnostics: { entries: { e1: {} } } } as never, false)).toBeNull();
    });
    it('the single-missing-entry case never gets an overview line', () => {
      expect(noDiagnosticsOverviewReason({ diagnostics: { entries: {} } }, false)).toBeNull();
      expect(noDiagnosticsOverviewReason({}, false)).toBeNull();
    });
  });

  it('no reason claims the turn predates always-on capture', () => {
    for (const t of Object.values(NO_DIAGNOSTICS_TEXT)) expect(t).not.toMatch(/always-on|before diagnostics/i);
  });
});
