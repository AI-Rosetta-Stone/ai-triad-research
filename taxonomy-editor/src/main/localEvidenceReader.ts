// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1426 (t/1423): the desktop EvidenceReader for lib/claims/documentEvidence.getDocumentEvidence.
// Reads text files relative to the local data root. Pure fs, no electron, so it is testable alone.
// Contract (t/1423#4): `readText` returns null when the file does not exist and THROWS on any other I/O error.

import fs from 'fs';
import path from 'path';

export interface LocalEvidenceReader {
  readText(relPath: string): Promise<string | null>;
}

/** A path relative to `root`, as lib passes it (e.g. 'claims/v2/<doc>/current.json'). Anything that is absolute,
 *  has a `..` segment, a NUL, or resolves (after symlinks) outside `root` is refused, never read. */
export function createLocalEvidenceReader(root: string): LocalEvidenceReader {
  const rootReal = fs.realpathSync(root);
  return {
    async readText(relPath: string): Promise<string | null> {
      const segments = relPath.split(/[\\/]/);
      if (!relPath || relPath.includes('\0') || path.isAbsolute(relPath) || segments.some(s => s === '..' || s === '')) {
        throw new Error(`evidence reader: refusing path outside the data root: ${JSON.stringify(relPath)}`);
      }
      const full = path.join(root, ...segments);
      // A missing file is the normal answer for a non-pilot document, so it is tested for, not caught: only a
      // real I/O error throws (the contract above), and nothing is swallowed into a default.
      if (!fs.existsSync(full)) return null;
      const real = await fs.promises.realpath(full);
      if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
        throw new Error(`evidence reader: ${JSON.stringify(relPath)} resolves outside the data root`);
      }
      return fs.promises.readFile(real, 'utf-8');
    },
  };
}
