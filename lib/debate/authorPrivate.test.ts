// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3772 (t/3770#2, #3): the author's private answers reach no prompt and leave in no export.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { stripRestorePoint } from './restorePoint.js';
import { debateToMarkdown, debateToText, debateToPackage, type ExportableDebateSession } from './debateExport.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const root = path.dirname(fileURLToPath(import.meta.url));
/** The only files that may name the field: its declaration and the strip. */
const MAY_NAME_IT = new Set(['restorePoint.ts', path.join('types', 'session.ts')]);

const session = (): ExportableDebateSession & { author_private: { decides: string; fixed: string } } => ({
  id: 'd1', title: 'T', created_at: '2026-01-02T03:04:05Z', updated_at: '2026-01-02T03:04:05Z', phase: 'closed',
  topic: { original: 'Q?' }, active_povers: ['safetyist'], user_is_pover: false,
  transcript: [{ id: 'e1', timestamp: '2026-01-02T03:04:05Z', type: 'opening', speaker: 'safetyist', content: '', taxonomy_refs: [], status: 'stopped' }],
  author_private: { decides: 'ZZPRIVATE-WHO', fixed: 'ZZPRIVATE-FIXED' },
});

describe('the author\u2019s private answers', () => {
  it('are named by no engine source file but the type and the strip, so no prompt can read them', () => {
    const named = fs.readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('node_modules') && !f.startsWith('scratch'))
      .filter(f => !MAY_NAME_IT.has(f) && fs.readFileSync(path.join(root, f), 'utf8').includes('author_private'));
    expect(named).toEqual([]);
  });

  it('are dropped by the strip every export and share copy calls, without touching the saved debate', () => {
    const saved = session();
    expect(JSON.stringify(stripRestorePoint(saved))).not.toContain('ZZPRIVATE');
    expect(saved.author_private.decides).toBe('ZZPRIVATE-WHO');
  });

  it('are in no text, Markdown or package export', async () => {
    const camps = { camps: BUILTIN_AI_CONTEXT };
    expect(debateToText(session(), camps) + debateToMarkdown(session(), camps)).not.toContain('ZZPRIVATE');
    const JSZip = (await import('jszip' as string)).default;
    const zip = await JSZip.loadAsync(await debateToPackage(session(), camps));
    for (const file of Object.values(zip.files) as Array<{ name: string; async(t: 'string'): Promise<string> }>) {
      expect(await file.async('string'), file.name).not.toContain('ZZPRIVATE');
    }
  });

  it('a stopped opening is printed by no export (t/3774)', () => {
    expect(debateToText(session(), { camps: BUILTIN_AI_CONTEXT })).not.toContain('Opening Statement');
    expect(debateToMarkdown(session(), { camps: BUILTIN_AI_CONTEXT })).not.toContain('Opening Statement');
  });
});
