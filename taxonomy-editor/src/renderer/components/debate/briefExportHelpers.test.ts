// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import {
  CURRENT, buildExportBody, errorText, failureMessage, jobFailureMessage, modelFields, nextPollStep,
  optionalFields, pickTemplateId, recordOutcome, resolveTemplateFields, type ExportFormValues,
} from './briefExportHelpers';
import type { BriefExportJobView, BriefExportRecord } from '../../bridge/types';

const view = (over: Partial<BriefExportJobView> = {}): BriefExportJobView =>
  ({ status: 'narrating', progressPct: 1, warnings: [], error: null, errorCode: null, exportId: null, ...over }) as BriefExportJobView;
const rec = (over: Partial<BriefExportRecord> = {}): BriefExportRecord => ({ exportId: 'e', status: 'done', ...over }) as BriefExportRecord;
const vals = (over: Partial<ExportFormValues> = {}): ExportFormValues => ({
  preset: 'conference', modelChoice: CURRENT, geminiModel: 'g', makerChecker: false, checkerModel: '', framingMeta: true, skipNarration: false, ...over,
});

describe('briefExportHelpers (t/1873)', () => {
  it('CURRENT sentinel', () => { expect(CURRENT).toBe('__current__'); });

  it('failureMessage prefers reason, then code, then unknown gate; null counts as missing', () => {
    expect(failureMessage('r', 'c')).toBe('Export failed: r');
    expect(failureMessage(undefined, 'c')).toBe('Export failed: c');
    expect(failureMessage(null, 'c')).toBe('Export failed: c');
    expect(failureMessage(null, null)).toBe('Export failed: unknown gate');
    expect(failureMessage()).toBe('Export failed: unknown gate');
    expect(failureMessage('', 'c')).toBe('Export failed: '); // ?? keeps an empty string
  });

  it('errorText: Error.message, else String()', () => {
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(errorText('plain')).toBe('plain');
    expect(errorText(42)).toBe('42');
    expect(errorText({ message: 'not an Error' })).toBe('[object Object]');
  });

  it('recordOutcome: failed record carries its message; done, missing, non-failed records are done', () => {
    expect(recordOutcome(rec({ status: 'failed', reason: 'why' }))).toEqual({ phase: 'failed', error: 'Export failed: why' });
    expect(recordOutcome(rec({ status: 'failed', errorCode: 'C' as never }))).toEqual({ phase: 'failed', error: 'Export failed: C' });
    expect(recordOutcome(rec({ status: 'failed' }))).toEqual({ phase: 'failed', error: 'Export failed: unknown gate' });
    expect(recordOutcome(rec({ status: 'done' }))).toEqual({ phase: 'done' });
    expect(recordOutcome(null)).toEqual({ phase: 'done' });
  });

  it('nextPollStep: finish only for done + exportId; fail for failed; otherwise wait', () => {
    expect(nextPollStep(view({ status: 'done', exportId: 'x' }))).toBe('finish');
    expect(nextPollStep(view({ status: 'done', exportId: null }))).toBe('wait');
    expect(nextPollStep(view({ status: 'done', exportId: '' }))).toBe('wait');
    expect(nextPollStep(view({ status: 'failed', exportId: 'x' }))).toBe('fail');
    expect(nextPollStep(view({ status: 'failed' }))).toBe('fail');
    expect(nextPollStep(view({ status: 'rendering', exportId: 'x' }))).toBe('wait');
  });

  it('jobFailureMessage: verbatim error, else code, else unknown gate', () => {
    expect(jobFailureMessage(view({ error: 'verbatim', errorCode: 'C' as never }))).toBe('verbatim');
    expect(jobFailureMessage(view({ error: null, errorCode: 'C' as never }))).toBe('Export failed: C');
    expect(jobFailureMessage(view())).toBe('Export failed: unknown gate');
  });

  it('pickTemplateId: web returns the selection (empty → undefined); desktop never does', () => {
    expect(pickTemplateId(false, 'tpl')).toBe('tpl');
    expect(pickTemplateId(false, '')).toBeUndefined();
    expect(pickTemplateId(true, 'tpl')).toBeUndefined();
  });

  it('resolveTemplateFields: desktop+file → bytes only; every other case → templateId only', async () => {
    const file = { arrayBuffer: async () => new Uint8Array([4, 5]).buffer };
    const d = await resolveTemplateFields(file, true, 'tpl');
    expect(d).toEqual({ templateBytes: new Uint8Array([4, 5]) });
    expect(d.templateBytes).toBeInstanceOf(Uint8Array);
    expect(d).not.toHaveProperty('templateId');
    expect(await resolveTemplateFields(null, true, 'tpl')).toEqual({ templateId: undefined });
    expect(await resolveTemplateFields(file, false, 'tpl')).toEqual({ templateId: 'tpl' });
    expect(await resolveTemplateFields(null, false, 'tpl')).toEqual({ templateId: 'tpl' });
    expect(await resolveTemplateFields(file, false, '')).toEqual({ templateId: undefined });
    expect(await resolveTemplateFields(null, false, '')).toEqual({ templateId: undefined });
  });

  it('modelFields: current → global with the app model (empty → undefined); explicit → explicit', () => {
    expect(modelFields(CURRENT, 'g')).toEqual({ model: 'g', modelSource: 'global' });
    expect(modelFields(CURRENT, '')).toEqual({ model: undefined, modelSource: 'global' });
    expect(modelFields(CURRENT, undefined)).toEqual({ model: undefined, modelSource: 'global' });
    expect(modelFields('pro', 'g')).toEqual({ model: 'pro', modelSource: 'explicit' });
  });

  it('optionalFields: each key only when its condition holds', () => {
    expect(optionalFields(vals(), {})).toEqual({});
    expect(optionalFields(vals({ makerChecker: true, checkerModel: 'c' }), {})).toEqual({ checkerModel: 'c' });
    expect(optionalFields(vals({ makerChecker: true, checkerModel: '' }), {})).toEqual({});
    expect(optionalFields(vals({ makerChecker: false, checkerModel: 'c' }), {})).toEqual({});
    expect(optionalFields(vals({ preset: 'classroom', framingMeta: false }), {})).toEqual({ framingMeta: false });
    expect(optionalFields(vals({ preset: 'classroom', framingMeta: true }), {})).toEqual({});
    expect(optionalFields(vals({ preset: 'policymaker', framingMeta: false }), {})).toEqual({});
    expect(optionalFields(vals(), { templateId: 't' })).toEqual({ templateId: 't' });
    const bytes = new Uint8Array([1]);
    expect(optionalFields(vals(), { templateBytes: bytes })).toEqual({ template: bytes });
    expect(optionalFields(vals(), { templateId: '' })).toEqual({});
  });

  it('buildExportBody assembles preset, model, options and the optional keys', () => {
    expect(buildExportBody(vals(), {})).toEqual({
      preset: 'conference', model: 'g', modelSource: 'global', options: { skipNarration: false },
    });
    const bytes = new Uint8Array([1]);
    expect(buildExportBody(vals({ preset: 'classroom', modelChoice: 'pro', makerChecker: true, checkerModel: 'c', framingMeta: false, skipNarration: true }), { templateBytes: bytes, templateId: 't' })).toEqual({
      preset: 'classroom', model: 'pro', modelSource: 'explicit', checkerModel: 'c', framingMeta: false, options: { skipNarration: true }, templateId: 't', template: bytes,
    });
  });
});
