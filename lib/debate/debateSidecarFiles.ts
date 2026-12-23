// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2970: a debate's comments and glossary files (and what an earlier index rebuild made of them,
 * `debate-undefined.json`) start with `debate-` but are NOT debates. Never scanned, moved or deleted.
 */
export function isDebateSidecarFile(fileName: string): boolean {
  return fileName.endsWith('-comments.json') || fileName.endsWith('-glossary.json') || fileName === 'debate-undefined.json';
}
