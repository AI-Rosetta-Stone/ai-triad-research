// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2069 (platform separation phase 2): the topic-wrapper row of the camp-literal report, built from the JSON that
// lib/eslint-rules/count-topic-wrappers.mjs prints (t/2067): { tag, total, wrappers, byArea, skipped, perFile }.
//
// This count is NOT a "may only go down" measure: it RISES when a slice turns an export into a wrapper (its callers become
// visible) and is zero at the end of phase 2. So the row carries NO baseline, NO change and NO UP/down verdict (PA t/2069#5,
// option a). It shows the total, the number of wrappers, each area's count, and any area that could not be counted.
// An area in `skipped` is "not counted", never 0. The second number (imports of BUILTIN_AI_CONTEXT, t/2067 criterion 2b) is read
// from `builtinContextImports` ({ total, byArea, files, edges, perFile }, Shared Lib #6900) when the script prints it, else shown
// as "not available" (never 0). Present but malformed is an error, not "not available". The edge list's length is shown beside it,
// so a longer list of excluded edges is visible in review (PA t/2069#6).
// Anything unreadable throws: the caller turns it into the report's warning plus a "could not run" row.

const isCount = (n) => typeof n === 'number' && Number.isInteger(n) && n >= 0;

function builtinContextText(v) {
  if (v === undefined) return 'not available';
  if (v === null || typeof v !== 'object' || Array.isArray(v) || !isCount(v.total) || !Array.isArray(v.edges)) {
    throw new Error('"builtinContextImports" is present but is not { total: <whole number>, edges: [...] }');
  }
  return `${v.total} file${v.total === 1 ? '' : 's'} import the built-in context (${v.edges.length} named edge${v.edges.length === 1 ? '' : 's'} excluded)`;
}

/** @param {unknown} json parsed output of count-topic-wrappers.mjs. @returns {{ total: number, wrappers: number, areas: string, skipped: string[], second: string }} */
export function topicWrapperSummary(json) {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) throw new Error('the wrapper count did not print a JSON object');
  const { total, wrappers, byArea, skipped } = json;
  if (!isCount(total)) throw new Error(`the wrapper count's total is ${JSON.stringify(total)}, not a non-negative whole number`);
  if (!Array.isArray(wrappers)) throw new Error('the wrapper count printed no "wrappers" list');
  if (byArea === null || typeof byArea !== 'object' || Array.isArray(byArea)) throw new Error('the wrapper count printed no "byArea" object');
  const skippedList = Array.isArray(skipped) ? skipped.map(String) : [];
  const areaNames = Object.keys(byArea);
  for (const a of areaNames) {
    if (!isCount(byArea[a])) throw new Error(`the wrapper count for area ${JSON.stringify(a)} is ${JSON.stringify(byArea[a])}, not a non-negative whole number`);
  }
  if (areaNames.length === 0) throw new Error(`no area was counted${skippedList.length ? ` (skipped: ${skippedList.join(', ')})` : ''}`);
  const sum = areaNames.reduce((s, a) => s + byArea[a], 0);
  if (sum !== total) throw new Error(`the areas sum to ${sum} but the total is ${total}`);
  const second = builtinContextText(json.builtinContextImports);
  return { total, wrappers: wrappers.length, areas: areaNames.map((a) => `${a} ${byArea[a]}`).join(', '), skipped: skippedList, second };
}

/** The ::notice:: line and the summary-table cells. Counts of this kind are never rendered as a regression. */
export function topicWrapperRow(json) {
  const s = topicWrapperSummary(json);
  const skipped = s.skipped.length ? `; not counted: ${s.skipped.join(', ')}` : '';
  const detail = `${s.wrappers} wrapper${s.wrappers === 1 ? '' : 's'}; ${s.areas}${skipped}; built-in context imports: ${s.second}`;
  return {
    notice: `::notice::t/2069 topic-wrapper references: ${s.total} (${detail}; rises when a slice adds a wrapper, no baseline)`,
    cells: { name: 'Topic wrappers (references)', now: String(s.total), note: detail },
  };
}
