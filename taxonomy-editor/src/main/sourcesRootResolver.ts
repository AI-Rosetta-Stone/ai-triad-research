// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Where the main process reads sources from (t/1550). AI_TRIAD_SOURCES_ROOT wins over .aitriad.json
// sources_root, like summary-viewer's fileIO and server/config.ts, so a capture that points the data
// root at a scratch copy cannot read (or write) the real sources tree. No Electron import: unit-testable.

import fs from 'fs';
import path from 'path';

export interface SourcesRootInputs {
  /** process.env.AI_TRIAD_SOURCES_ROOT */
  env: string | undefined;
  /** .aitriad.json sources_root */
  configRoot: string | undefined;
  projectRoot: string;
  /** Optional last resort (data_root/sources_dir). */
  legacyDir?: string;
  exists?: (p: string) => boolean;
}

function absolute(p: string, projectRoot: string): string {
  return path.isAbsolute(p) ? p : path.resolve(projectRoot, p);
}

/** Order: env var, then .aitriad.json sources_root, then the legacy dir. Each must be an existing
 *  directory to count; an env var naming a missing directory falls through to the next entry. */
export function resolveSourcesRoot(i: SourcesRootInputs): string | null {
  const exists = i.exists ?? fs.existsSync;
  const candidates = [
    i.env ? absolute(i.env, i.projectRoot) : undefined,
    i.configRoot ? absolute(i.configRoot, i.projectRoot) : undefined,
    i.legacyDir,
  ];
  for (const c of candidates) if (c && exists(c)) return c;
  return null;
}
