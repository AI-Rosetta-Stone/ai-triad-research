// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2970: a debate's comments and glossary files (and what an earlier index rebuild made of them,
 * `debate-undefined.json`) start with `debate-` but are NOT debates, and neither is a CLI run's `-diagnostics.json` (t/3010). Never scanned, moved or deleted.
 */
export function isDebateSidecarFile(fileName: string): boolean {
  return fileName.endsWith('-comments.json') || fileName.endsWith('-glossary.json') || fileName === 'debate-undefined.json' || fileName.endsWith('-diagnostics.json');
}

/**
 * t/2996: a CLI run's output slug must not be `debate` or start with `debate-`, the name of a stored debate. Otherwise the list scan cannot tell
 * `debate-on-x-debate.json` (CLI output, to move to `debate-{id}.json`) from a stored debate, and `-diagnostics.json` and the run's
 * other files look like debates too.
 */
export function cliOutputSlug(slug: string): string {
  const lower = slug.toLowerCase();
  return lower === 'debate' || lower.startsWith('debate-') ? `run-${slug}` : slug;
}
