// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2471 (PI UX t/2470): a debate's restore point holds the debate as it was before the first delete, so it carries the DELETED text. No export may print it.
import { describe, it, expect } from 'vitest';
import { stripRestorePoint } from './restorePoint.js';
import { debateToText, debateToMarkdown, debateToHtml, debateToPackage, type ExportableDebateSession } from './debateExport.js';
import { formatDebateMarkdown } from './formatters.js';
import type { DebateSession } from './types.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the export takes the topic's camps (condition 1)
const SECRET = 'DELETED-TEXT-ZEBRA-9931';
const entry = (id: string, speaker: string, type: string, content: string) => ({ id, timestamp: 't', type, speaker, content, taxonomy_refs: [] });
const base = {
  id: 'd1', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: 't', phase: 'closed',
  topic: { original: 'Q?', final: 'Q?' }, active_povers: ['accelerationist', 'safetyist'], user_is_pover: false,
};
const snapshot = { ...base, transcript: [entry('1', 'accelerationist', 'statement', `Kept words. ${SECRET}`), entry('2', 'safetyist', 'statement', 'Second words.')] };
const withPoint = (): ExportableDebateSession => ({
  ...base,
  transcript: [entry('2', 'safetyist', 'statement', 'Second words.')],
  restore_point: { taken_at: '2026-01-02T00:00:00Z', reason: 'delete', session: snapshot },
}) as unknown as ExportableDebateSession;

describe('stripRestorePoint', () => {
  it('returns the very same object when there is no restore point (an ordinary export is untouched)', () => {
    const s = { ...base, transcript: [] };
    expect(stripRestorePoint(s)).toBe(s);
  });
  it('returns a copy without the key and leaves the original alone', () => {
    const s = withPoint();
    const out = stripRestorePoint(s);
    expect('restore_point' in out).toBe(false);
    expect(out.transcript).toBe(s.transcript);
    expect('restore_point' in s).toBe(true);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
  it('an explicitly undefined key is dropped too', () => {
    expect('restore_point' in stripRestorePoint({ ...base, restore_point: undefined })).toBe(false);
  });
});

describe('every export prints none of the snapshot (t/2471)', () => {
  it('text, Markdown and HTML', () => {
    for (const out of [debateToText(withPoint(), { camps: BUILTIN_AI_CONTEXT }), debateToMarkdown(withPoint(), { camps: BUILTIN_AI_CONTEXT }), debateToHtml(withPoint(), { camps: BUILTIN_AI_CONTEXT })]) {
      expect(out).not.toContain(SECRET);
      expect(out).toContain('Second words.');
    }
  });
  it('the Markdown formatter (formatters.ts)', () => {
    const out = formatDebateMarkdown(withPoint() as unknown as DebateSession, BUILTIN_AI_CONTEXT);
    expect(out).not.toContain(SECRET);
    expect(out).toContain('Second words.');
  });
  it('the package: its JSON, Markdown and HTML files', async () => {
    const zipBytes = await debateToPackage(withPoint(), { camps: BUILTIN_AI_CONTEXT });
    // @ts-ignore: jszip types resolve at runtime through taxonomy-editor/node_modules (as in debateExport.ts)
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(zipBytes);
    const names = Object.keys(zip.files);
    expect(names.length).toBeGreaterThan(1);
    for (const name of names) {
      const text = await zip.files[name].async('string');
      expect(text, name).not.toContain(SECRET);
      expect(text, name).not.toContain('restore_point');
    }
  });
});
