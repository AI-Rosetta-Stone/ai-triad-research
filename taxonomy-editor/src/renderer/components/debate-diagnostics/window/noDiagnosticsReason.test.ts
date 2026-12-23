// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1323, t/1332: the entry pane names the real reason an entry has no diagnostics, and never claims 'before always-on'.
// D-26: anonymous hosted saves keep diagnostics now, so there is no 'anonymous' reason; an old anonymous debate that
// lacks them gets the generic sentence.

import { describe, it, expect } from 'vitest';
import { noDiagnosticsReason, noDiagnosticsOverviewReason, NO_DIAGNOSTICS_TEXT } from './noDiagnosticsReason';

describe('noDiagnosticsReason (t/1323, t/1332)', () => {
  it('community copy: diagnostics are not published', () => {
    const r = noDiagnosticsReason({ community_metadata: { submitted_by_display: 'x' } });
    expect(r.kind).toBe('community');
    expect(r.text).toBe("Diagnostics weren't published with this debate.");
  });

  it('community copy: the server status picks the reason (t/3054)', () => {
    const copy = (diagnostics_status: string) => noDiagnosticsReason({ community_metadata: {}, diagnostics_status } as object).kind;
    expect(copy('not_published')).toBe('community');
    expect(copy('over_cap')).toBe('community-too-large');
    expect(copy('published')).toBe('community-not-loaded');
    expect(noDiagnosticsReason({ community_metadata: {}, diagnostics_status: 'published', diagnostics: { entries: { e1: {} } } } as object).kind).toBe('missing-entry');
  });

  it('a personal copy made from a community debate is not a community copy', () => {
    expect(noDiagnosticsReason({ community_metadata: {}, copied_from_community: 'c1' }).kind).toBe('missing-entry');
  });

  it('anything else: the generic "saved" sentence, with or without a diagnostics object', () => {
    for (const d of [{ diagnostics: { entries: {} } }, {}]) {
      const r = noDiagnosticsReason(d);
      expect(r.kind).toBe('missing-entry');
      expect(r.text).toBe('No diagnostics were saved for this turn.');
    }
  });

  // Overview line (Design p/86#14, p/86#21): when the WHOLE debate has none: a community copy, or an old anonymous save.
  describe('noDiagnosticsOverviewReason', () => {
    const turns = [{ id: 'e1' }];
    it('community copy with no diagnostics: the community line', () => {
      expect(noDiagnosticsOverviewReason({ community_metadata: {}, transcript: turns } as never)?.kind).toBe('community');
    });
    it('an old anonymous debate with no diagnostics at all: the generic line', () => {
      for (const d of [{ transcript: turns }, { diagnostics: { entries: {} }, transcript: turns }]) {
        const r = noDiagnosticsOverviewReason(d);
        expect(r?.kind).toBe('missing-entry');
        expect(r?.text).toBe('No diagnostics were saved for this turn.');
      }
    });
    it('a debate that has captured entries gets no line, even a community copy', () => {
      expect(noDiagnosticsOverviewReason({ community_metadata: {}, diagnostics: { entries: { e1: {} } }, transcript: turns } as never)).toBeNull();
      expect(noDiagnosticsOverviewReason({ diagnostics: { entries: { e1: {} } }, transcript: turns })).toBeNull();
    });
    it('a debate with no turns yet gets no line (nothing to explain)', () => {
      expect(noDiagnosticsOverviewReason({ transcript: [] })).toBeNull();
      expect(noDiagnosticsOverviewReason({})).toBeNull();
    });
  });

  it('no reason claims the turn predates always-on capture, or that signing in keeps diagnostics', () => {
    for (const t of Object.values(NO_DIAGNOSTICS_TEXT)) {
      expect(t).not.toMatch(/always-on|before diagnostics|sign/i);
    }
  });
});
