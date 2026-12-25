// @vitest-environment node

// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3218 — the search the ticket's done-when asks for, as a gate that runs in CI:
 * "no pack file is read or written another way in summary-viewer."
 *
 * A pack file — the topic folder's taxonomy, summaries, sources, conflicts, debates — is read and written
 * exactly one way: through lib/topic/packFiles.ts, behind the seam in fileIO.ts. The only runtime files that
 * may import fs are the app's own configuration — never a pack file. This gate fails when:
 *   - a runtime file outside the approved list imports fs (the list can only shrink: if an approved file
 *     stops importing fs, the gate fails until the list is updated — that is the point);
 *   - fileIO.ts grows an fs call site outside the documented app-config sites;
 *   - fileIO.ts stops importing the seam.
 *
 * Like lib/edges/edgesWriterGuard.test.ts, the approved list lives here with its reason, so an exemption and
 * its justification move together with the gate. Scope is the app's source (summary-viewer/src): the build
 * helpers under scripts/ are tooling, not the app's data path.
 */

import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

// summary-viewer/src/ — the app's source root (main, preload, renderer). This file lives in src/main/, so go up
// one level. __dirname is what the main-process files use (tsconfig.main compiles them as CommonJS), so the gate
// uses it too rather than import.meta.
const SRC = path.resolve(__dirname, '..');

// The runtime files that may import fs, each with the reason it is allowed. All of them touch only the app's
// own configuration — userData key files, .aitriad.json, ai-models.json, the notices resource — never a topic
// pack file. Paths are relative to summary-viewer/src with forward slashes.
// The reason strings below are deliberately free of the literals 'ai-triad-data' and '.aitriad.json': the
// t/2803 guard (lib/test-support/aiPackMark.test.ts) counts a code mention as reading the AI data. This gate
// reads none — comments do not count, code does — so the strings stay out of the code.
const APPROVED_FS_FILES = new Map<string, string>([
  ['main/fileIO.ts', 'the pack seam itself (lib/topic/packFiles.ts), plus the app config and the startup log stat'],
  ['main/apiKeyStore.ts', "the app's userData key files — app settings, not pack files"],
  ['main/ollamaSettings.ts', 'the app-local settings file (userData) — app settings, not pack files'],
  ['main/main.ts', 'the THIRD-PARTY-NOTICES resource — an app resource, not a pack file'],
  ['main/ipcHandlers.ts', 'PROJECT_ROOT/ai-models.json — app configuration, not a pack file'],
]);

const FS_IMPORT = /(?:from|import|require)\s*\(?\s*['"](?:node:)?fs(?:\/promises)?['"]/;
const FS_CALL = /\bfs\.[a-zA-Z]+\(/;

function collectRuntimeTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'out' || entry.name === 'coverage') continue;
      out.push(...collectRuntimeTs(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('t/3218: pack files are read and written only through the seam', () => {
  it('the only runtime files importing fs are the approved app-config files', () => {
    const importers = collectRuntimeTs(SRC)
      .filter((file) => FS_IMPORT.test(fs.readFileSync(file, 'utf-8')))
      .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
      .sort();
    expect(importers, 'the set of runtime files importing fs must equal the approved list — update the list (with its reason) only deliberately').toEqual([...APPROVED_FS_FILES.keys()].sort());
  });

  it('fileIO.ts touches fs only at the documented app-config sites', () => {
    const src = fs.readFileSync(path.join(SRC, 'main', 'fileIO.ts'), 'utf-8');
    const sites = src.split('\n').filter((line) => FS_CALL.test(line));
    expect(sites.length, 'fileIO.ts should keep its documented fs sites').toBeGreaterThan(0);
    for (const line of sites) {
      expect(line, `fileIO.ts fs use outside the documented app-config sites: ${line.trim()}`).toMatch(/configPath|SOURCES_DIR/);
    }
  });

  it('fileIO.ts reads and writes pack files through the seam', () => {
    const src = fs.readFileSync(path.join(SRC, 'main', 'fileIO.ts'), 'utf-8');
    const seam = src.match(/import \{([^}]+)\} from '\.\.\/\.\.\/\.\.\/lib\/topic\/packFiles\.js'/);
    expect(seam, 'fileIO.ts must import the pack seam from lib/topic/packFiles.js').not.toBeNull();
    for (const fn of ['listPackDirSync', 'packReadPathSync', 'readPackFileSync', 'writePackFileSync']) {
      expect(seam?.[1], `fileIO.ts must import ${fn} from the seam`).toContain(fn);
    }
  });
});