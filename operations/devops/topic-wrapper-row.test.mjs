// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// t/2069: pins topicWrapperSummary / topicWrapperRow (the pure part of the topic-wrapper row).
// Run: node --test operations/devops/topic-wrapper-row.test.mjs   (gate-self-health runs operations/devops/*.test.mjs)
import assert from 'node:assert/strict';
import test from 'node:test';
import { topicWrapperRow, topicWrapperSummary } from './topic-wrapper-row.mjs';

const OK = { tag: '[topic-wrapper]', total: 89, wrappers: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], byArea: { lib: 5, 'taxonomy-editor': 84 }, skipped: ['summary-viewer'], perFile: {} };

test('the real shape: total, 8 wrappers, per-area numbers, summary-viewer not counted', () => {
  const s = topicWrapperSummary(OK);
  assert.deepEqual(s, { total: 89, wrappers: 8, areas: 'lib 5, taxonomy-editor 84', skipped: ['summary-viewer'], second: 'not available' });
});

test('the second number: read from builtinContextImports ({ total, edges }); "not available" when absent, never 0', () => {
  const second = (v) => topicWrapperSummary({ ...OK, builtinContextImports: v }).second;
  assert.equal(second({ total: 2, byArea: {}, files: ['x', 'y'], edges: ['1', '2', '3', '4', '5'], perFile: {} }), '2 files import the built-in context (5 named edges excluded)');
  assert.equal(second({ total: 1, edges: ['e'] }), '1 file import the built-in context (1 named edge excluded)');
  assert.equal(second({ total: 0, files: [], edges: [] }), '0 files import the built-in context (0 named edges excluded)');
  assert.equal(topicWrapperSummary(OK).second, 'not available');
});

test('a builtinContextImports that is present but malformed is an error, never "not available" or 0', () => {
  for (const bad of [null, 3, 'many', [], { total: 'x', edges: [] }, { total: 2 }, { total: -1, edges: [] }]) {
    assert.throws(() => topicWrapperSummary({ ...OK, builtinContextImports: bad }), /"builtinContextImports" is present but/, JSON.stringify(bad));
  }
});

test('zero is a valid total once phase 2 ends, and the row says so without a verdict word', () => {
  const r = topicWrapperRow({ total: 0, wrappers: ['a'], byArea: { lib: 0, 'taxonomy-editor': 0 }, skipped: [] });
  assert.match(r.notice, /: 0 \(1 wrapper; lib 0, taxonomy-editor 0; built-in context imports: not available;/);
  assert.ok(!/\bUP\b|down \(good\)|regress/i.test(r.notice));
});

test('a skipped area is named, never counted as 0; no skipped list is fine', () => {
  assert.match(topicWrapperRow(OK).cells.note, /not counted: summary-viewer/);
  assert.ok(!/not counted/.test(topicWrapperRow({ ...OK, skipped: undefined }).cells.note));
});

test('errors, never 0: not an object, bad total, no wrappers list, no byArea, bad area value, sum mismatch, nothing counted', () => {
  for (const bad of [null, [], 'x', 7]) assert.throws(() => topicWrapperSummary(bad), /JSON object/);
  assert.throws(() => topicWrapperSummary({ ...OK, total: '89' }), /total is "89"/);
  assert.throws(() => topicWrapperSummary({ ...OK, total: -1 }), /total is -1/);
  assert.throws(() => topicWrapperSummary({ ...OK, wrappers: undefined }), /no "wrappers" list/);
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: undefined }), /no "byArea"/);
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: { lib: 'x', 'taxonomy-editor': 84 } }), /area "lib"/);
  assert.throws(() => topicWrapperSummary({ ...OK, total: 90 }), /sum to 89 but the total is 90/);
  assert.throws(() => topicWrapperSummary({ total: 0, wrappers: [], byArea: {}, skipped: ['lib'] }), /no area was counted \(skipped: lib\)/);
});

// ---- Quality's pins on #6904 (p/119#346, via the Lead p/233#1274): test only ----
test('pin: a FRACTION is not a count: total 1.5 and a byArea value of 1.5 (with a matching total of 1.5) each throw (the integer test in isCount)', () => {
  assert.throws(() => topicWrapperSummary({ tag: 'x', total: 1.5, wrappers: [], byArea: { lib: 2 }, skipped: [] }), /total is 1\.5, not a non-negative whole number/);
  assert.throws(() => topicWrapperSummary({ tag: 'x', total: 1.5, wrappers: [], byArea: { lib: 1.5 }, skipped: [] }), /total is 1\.5, not a non-negative whole number/);
  // the total here is a whole number, so ONLY the per-area check can refuse the fraction
  assert.throws(() => topicWrapperSummary({ tag: 'x', total: 2, wrappers: [], byArea: { lib: 1.5, other: 0.5 }, skipped: [] }), /area "lib" is 1\.5, not a non-negative whole number/);
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: { lib: 1.5, 'taxonomy-editor': 87.5 }, total: 89 }), /area "lib" is 1\.5/);
});

test('pin: byArea must be an OBJECT: [] and [3] (even with a total of 3) throw, they are not areas', () => {
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: [] }), /no "byArea" object/);
  assert.throws(() => topicWrapperSummary({ tag: 'x', total: 3, wrappers: [], byArea: [3], skipped: [] }), /no "byArea" object/);
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: null }), /no "byArea" object/);
  assert.throws(() => topicWrapperSummary({ ...OK, byArea: 'lib' }), /no "byArea" object/);
});
