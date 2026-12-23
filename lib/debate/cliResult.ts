// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3019: the session file a CLI run wrote, from the result object the CLI prints last on stdout. Null when there is none, so the caller
 * never substitutes some other debate for this run's.
 */
export function cliDebatePath(stdout: string): string | null {
  const text = stdout.replace(/\r\n/g, '\n');
  const start = text.lastIndexOf('{\n  "success"');
  if (start < 0) return null;
  const end = text.indexOf('\n}', start);
  if (end < 0) return null;
  try {
    const result = JSON.parse(text.slice(start, end + 2)) as { files?: { debate?: unknown } };
    return typeof result.files?.debate === 'string' ? result.files.debate : null;
  } catch (err) {
    console.warn(`[cli-result] the CLI result could not be parsed: ${String(err)}`);
    return null;
  }
}
