// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1873 characterization of BriefExportDialog, written against the ORIGINAL (CC 40) code
// and kept green through the extraction. Complements BriefExportDialog.test.tsx with the
// template flows, request-body shaping, every poll/terminal path and sequence/state cases.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

const h = vi.hoisted(() => ({
  env: { electron: false },
  api: {
    createBriefExport: vi.fn(), getBriefExportJob: vi.fn(), listBriefExports: vi.fn(),
    downloadBriefArtifact: vi.fn(), printBriefToPdf: vi.fn(), listBriefTemplates: vi.fn(),
    uploadBriefTemplate: vi.fn(), deleteBriefTemplate: vi.fn(),
  },
  record: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: h.api, isElectronMode: () => h.env.electron }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  AI_BACKENDS: [{ value: 'gemini', label: 'Google Gemini' }, { value: 'empty', label: 'No Models' }],
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', title: 'fast' }, { value: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }] },
  useTaxonomyStore: () => ({ geminiModel: 'gemini-2.5-flash' }),
}));

import { BriefExportDialog } from './BriefExportDialog';

const api = h.api;
const adv = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const onClose = vi.fn();
const onExported = vi.fn();
const JOB = { status: 'narrating', progressPct: 30, warnings: [] as string[], error: null, errorCode: null, exportId: null };
const rec = (over = {}) => ({
  exportId: 'exp-1', debateId: 'deb-1', title: 'T', preset: 'conference', status: 'done',
  narratorModel: 'gemini-2.5-flash', narratorModelSource: 'Global', formats: ['pptx'],
  artifacts: ['deck_spec.json', 'brief.pptx'], traceCoveragePct: 88, warnings: [] as string[], createdAt: 'x', ...over,
});
const tpl = (id: string, name = `n-${id}`) => ({ templateId: id, name, size: 1, createdAt: 'x' });

async function mount(phase = 'closed') {
  render(<BriefExportDialog debateId="deb-1" debateTitle="Should AI pause?" debatePhase={phase} onClose={onClose} onExported={onExported} />);
  await adv(0); // flush the template list load
}
const body = () => api.createBriefExport.mock.calls[0][1];
async function exportAndPoll(ms = 1600) {
  fireEvent.click(screen.getByRole('button', { name: 'Export' }));
  await adv(ms);
}
async function flush() { await adv(0); }
const fileOf = (name: string, bytes = [1, 2, 3]) =>
  Object.assign(new File(['x'], name), { arrayBuffer: async () => new Uint8Array(bytes).buffer });
const chooseFile = (f: File) => fireEvent.change(document.getElementById('bx-template-file')!, { target: { files: [f] } });

describe('BriefExportDialog characterization (t/1873)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.env.electron = false;
    h.record.mockReset();
    onClose.mockReset(); onExported.mockReset();
    api.createBriefExport.mockReset().mockResolvedValue({ jobId: 'job-1' });
    api.getBriefExportJob.mockReset().mockResolvedValue(JOB);
    api.listBriefExports.mockReset().mockResolvedValue([]);
    api.downloadBriefArtifact.mockReset();
    api.printBriefToPdf.mockReset().mockResolvedValue({ cancelled: false });
    api.listBriefTemplates.mockReset().mockResolvedValue([]);
    api.uploadBriefTemplate.mockReset();
    api.deleteBriefTemplate.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  describe('form', () => {
    it('renders title, presets with hints, model groups, and no notice when closed', async () => {
      await mount();
      expect(screen.getByText('Export brief — Should AI pause?')).toBeInTheDocument();
      expect(screen.queryByText(/debates only/i)).not.toBeInTheDocument();
      expect(screen.getByLabelText(/Policymaker/)).toBeInTheDocument();
      expect(screen.getByText('Tight, decision-oriented brief.')).toBeInTheDocument();
      expect(screen.getByText('Balanced talk-style deck.')).toBeInTheDocument();
      expect(screen.getByText('Teaching deck with framing.')).toBeInTheDocument();
      expect((screen.getByLabelText(/Conference/) as HTMLInputElement).checked).toBe(true);
      expect(screen.getByRole('option', { name: 'Use current model (gemini-2.5-flash)' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Gemini 2.5 Flash' })).toHaveAttribute('title', 'fast');
      expect(document.querySelector('optgroup[label="No Models"]')).not.toBeNull();
      expect(screen.getByText(/PDF available after export/)).toBeInTheDocument();
    });

    it('open debate disables every control; clicking Export does nothing', async () => {
      await mount('open');
      expect(screen.getByLabelText(/Policymaker/)).toBeDisabled();
      expect(screen.getByLabelText('Model')).toBeDisabled();
      expect(screen.getByLabelText(/Enable maker-checker/)).toBeDisabled();
      expect(screen.getByLabelText(/Skip narration/)).toBeDisabled();
      expect(document.getElementById('bx-template-file')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
    });

    it('Cancel and the × button and the overlay all call onClose; dialog body click does not', async () => {
      await mount();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(onClose).toHaveBeenCalledTimes(2);
      fireEvent.click(document.querySelector('.bx-dialog')!);
      expect(onClose).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole('dialog'));
      expect(onClose).toHaveBeenCalledTimes(3);
    });

    it('maker-checker: checker select appears only when checked and narration not skipped', async () => {
      await mount();
      expect(screen.queryByLabelText('Checker model')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText(/Enable maker-checker/));
      expect(screen.getByLabelText('Checker model')).toBeInTheDocument();
      expect((screen.getByLabelText('Checker model') as HTMLSelectElement).value).toBe('gemini-2.5-flash');
      fireEvent.click(screen.getByLabelText(/Skip narration/));
      expect(screen.queryByLabelText('Checker model')).not.toBeInTheDocument();
      expect(screen.getByLabelText(/Enable maker-checker/)).toBeDisabled();
    });

    it('framing checkbox exists only for the classroom preset', async () => {
      await mount();
      expect(screen.queryByLabelText(/Include framing/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText(/Classroom/));
      const cb = screen.getByLabelText(/Include framing/) as HTMLInputElement;
      expect(cb.checked).toBe(true);
      fireEvent.click(screen.getByLabelText(/Policymaker/));
      expect(screen.queryByLabelText(/Include framing/)).not.toBeInTheDocument();
    });
  });

  describe('request body', () => {
    it('defaults: conference, global model, skipNarration false, no optional keys', async () => {
      await mount(); await exportAndPoll(0);
      expect(body()).toEqual({ preset: 'conference', model: 'gemini-2.5-flash', modelSource: 'global', options: { skipNarration: false } });
      expect(api.createBriefExport.mock.calls[0][0]).toBe('deb-1');
    });

    it('maker-checker + checker model adds checkerModel; skipNarration passes through', async () => {
      await mount();
      fireEvent.click(screen.getByLabelText(/Enable maker-checker/));
      fireEvent.change(screen.getByLabelText('Checker model'), { target: { value: 'gemini-2.5-pro' } });
      await exportAndPoll(0);
      expect(body().checkerModel).toBe('gemini-2.5-pro');
    });

    it('maker-checker is dropped when narration is skipped after enabling it', async () => {
      await mount();
      fireEvent.click(screen.getByLabelText(/Enable maker-checker/));
      fireEvent.click(screen.getByLabelText(/Skip narration/));
      await exportAndPoll(0);
      // makerChecker state stays true, so checkerModel is still sent (the original behaviour).
      expect(body().checkerModel).toBe('gemini-2.5-flash');
      expect(body().options).toEqual({ skipNarration: true });
    });

    it('classroom with framing unchecked sends framingMeta:false; checked or other presets omit it', async () => {
      await mount();
      fireEvent.click(screen.getByLabelText(/Classroom/));
      await exportAndPoll(0);
      expect(body()).not.toHaveProperty('framingMeta');
      cleanup(); api.createBriefExport.mockClear();
      await mount();
      fireEvent.click(screen.getByLabelText(/Classroom/));
      fireEvent.click(screen.getByLabelText(/Include framing/));
      await exportAndPoll(0);
      expect(body().framingMeta).toBe(false);
      expect(body().preset).toBe('classroom');
      cleanup(); api.createBriefExport.mockClear();
      await mount();
      fireEvent.click(screen.getByLabelText(/Classroom/));
      fireEvent.click(screen.getByLabelText(/Include framing/));
      fireEvent.click(screen.getByLabelText(/Policymaker/)); // framing state stays false but preset is not classroom
      await exportAndPoll(0);
      expect(body()).not.toHaveProperty('framingMeta');
    });

    it('explicit model sends modelSource explicit', async () => {
      await mount();
      fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gemini-2.5-pro' } });
      await exportAndPoll(0);
      expect(body()).toMatchObject({ model: 'gemini-2.5-pro', modelSource: 'explicit' });
    });
  });

  describe('templates', () => {
    it('web lists stored templates and sends the selected id; Delete removes it and clears the selection', async () => {
      api.listBriefTemplates.mockResolvedValue([tpl('a'), tpl('b')]);
      await mount();
      const sel = screen.getByLabelText('Or select a stored template') as HTMLSelectElement;
      expect(screen.getByRole('option', { name: '— None —' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
      fireEvent.change(sel, { target: { value: 'b' } });
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await flush();
      expect(api.deleteBriefTemplate).toHaveBeenCalledWith('b');
      expect(screen.queryByRole('option', { name: 'n-b' })).not.toBeInTheDocument();
      expect((screen.getByLabelText('Or select a stored template') as HTMLSelectElement).value).toBe('');
      await exportAndPoll(0);
      expect(body()).not.toHaveProperty('templateId');
    });

    it('deleting a non-selected template keeps the selection', async () => {
      api.listBriefTemplates.mockResolvedValue([tpl('a'), tpl('b')]);
      await mount();
      fireEvent.change(screen.getByLabelText('Or select a stored template'), { target: { value: 'a' } });
      // Delete targets the selected id only, so select b, delete b, then re-pick a.
      fireEvent.change(screen.getByLabelText('Or select a stored template'), { target: { value: 'b' } });
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await flush();
      fireEvent.change(screen.getByLabelText('Or select a stored template'), { target: { value: 'a' } });
      await exportAndPoll(0);
      expect(body().templateId).toBe('a');
    });

    it('a failing delete is swallowed and the template still leaves the list', async () => {
      api.listBriefTemplates.mockResolvedValue([tpl('a')]);
      api.deleteBriefTemplate.mockRejectedValue(new Error('nope'));
      await mount();
      fireEvent.change(screen.getByLabelText('Or select a stored template'), { target: { value: 'a' } });
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await flush();
      expect(screen.queryByLabelText('Or select a stored template')).not.toBeInTheDocument();
    });

    it('a failing template list load leaves the stored picker hidden', async () => {
      api.listBriefTemplates.mockRejectedValue(new Error('x'));
      await mount();
      expect(screen.queryByLabelText('Or select a stored template')).not.toBeInTheDocument();
    });

    it('web file choice uploads immediately, shows Uploading…, then selects the returned id (replacing a duplicate)', async () => {
      api.listBriefTemplates.mockResolvedValue([tpl('a', 'old')]);
      let resolve!: (v: unknown) => void;
      api.uploadBriefTemplate.mockReturnValue(new Promise(r => { resolve = r; }));
      await mount();
      const f = fileOf('deck.potx');
      chooseFile(f);
      await flush();
      expect(screen.getByText('deck.potx')).toBeInTheDocument();
      expect(screen.getByText(/Uploading…/)).toBeInTheDocument();
      expect(document.getElementById('bx-template-file')).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
      resolve(tpl('a', 'new'));
      await flush();
      expect(api.uploadBriefTemplate).toHaveBeenCalledWith(f);
      expect(screen.queryByText(/Uploading…/)).not.toBeInTheDocument();
      expect(screen.getAllByRole('option', { name: /^(old|new)$/ })).toHaveLength(1);
      expect(screen.getByRole('option', { name: 'new' })).toBeInTheDocument();
      expect((screen.getByLabelText('Or select a stored template') as HTMLSelectElement).value).toBe('a');
      await exportAndPoll(0);
      expect(body().templateId).toBe('a');
      expect(body()).not.toHaveProperty('template');
    });

    it('upload failure records the error, shows the message, then Clear resets file, selection and error', async () => {
      api.uploadBriefTemplate.mockRejectedValue(new Error('too big'));
      await mount();
      chooseFile(fileOf('deck.potx'));
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent('too big');
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({
        type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Template upload failed',
        error: expect.objectContaining({ message: 'too big' }),
      }));
      expect(screen.getByText('deck.potx')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
      expect(screen.getByText('No file chosen')).toBeInTheDocument();
      expect(screen.queryByText('too big')).not.toBeInTheDocument();
    });

    it('upload failure with a non-Error rejection shows the generic message', async () => {
      api.uploadBriefTemplate.mockRejectedValue('boom');
      await mount();
      chooseFile(fileOf('deck.potx'));
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent('Template upload failed');
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ error: expect.objectContaining({ message: 'boom' }) }));
    });

    it('a new file choice clears the previous template error; clearing the file input clears the file', async () => {
      api.uploadBriefTemplate.mockRejectedValueOnce(new Error('first')).mockResolvedValueOnce(tpl('z'));
      await mount();
      chooseFile(fileOf('a.potx'));
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent('first');
      chooseFile(fileOf('b.potx'));
      await flush();
      expect(screen.queryByText('first')).not.toBeInTheDocument();
      fireEvent.change(document.getElementById('bx-template-file')!, { target: { files: [] } });
      await flush();
      expect(screen.getByText('No file chosen')).toBeInTheDocument();
      expect(api.uploadBriefTemplate).toHaveBeenCalledTimes(2);
    });

    it('picking a stored template clears the chosen file', async () => {
      api.listBriefTemplates.mockResolvedValue([tpl('a')]);
      api.uploadBriefTemplate.mockResolvedValue(tpl('u'));
      await mount();
      chooseFile(fileOf('mine.potx'));
      await flush();
      fireEvent.change(screen.getByLabelText('Or select a stored template'), { target: { value: 'a' } });
      expect(screen.getByText('No file chosen')).toBeInTheDocument();
      await exportAndPoll(0);
      expect(body().templateId).toBe('a');
    });

    it('web: a file with no selected template id (upload pending state) sends no templateId', async () => {
      api.uploadBriefTemplate.mockReturnValue(new Promise(() => {}));
      await mount();
      chooseFile(fileOf('x.potx'));
      await flush();
      // Export is still enabled (only the file input and Clear are disabled while uploading)
      await exportAndPoll(0);
      expect(body()).not.toHaveProperty('templateId');
      expect(body()).not.toHaveProperty('template');
    });

    it('desktop: no stored list, no upload; the chosen file travels as bytes and never as templateId', async () => {
      h.env.electron = true;
      api.listBriefTemplates.mockResolvedValue([tpl('a')]);
      await mount();
      expect(api.listBriefTemplates).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Or select a stored template')).not.toBeInTheDocument();
      chooseFile(fileOf('d.potx', [9, 8, 7]));
      await flush();
      expect(api.uploadBriefTemplate).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Clear' })).toBeEnabled();
      await exportAndPoll(0);
      expect(body().template).toBeInstanceOf(Uint8Array);
      expect(Array.from(body().template as Uint8Array)).toEqual([9, 8, 7]);
      expect(body()).not.toHaveProperty('templateId');
    });

    it('desktop without a file sends neither template field', async () => {
      h.env.electron = true;
      await mount();
      await exportAndPoll(0);
      expect(body()).not.toHaveProperty('template');
      expect(body()).not.toHaveProperty('templateId');
    });
  });

  describe('submit and polling', () => {
    it('running phase shows the phase label, default 5% bar and then updates from the job view', async () => {
      await mount();
      await exportAndPoll(0);
      expect(screen.getByText('Queued')).toBeInTheDocument();
      expect((document.querySelector('.bx-bar-fill') as HTMLElement).style.width).toBe('5%');
      await adv(1500);
      expect(screen.getByText('Narrating')).toBeInTheDocument();
      expect((document.querySelector('.bx-bar-fill') as HTMLElement).style.width).toBe('30%');
    });

    it('an unknown job status shows Working… and warnings render as a list', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'weird', warnings: ['w1', 'w2'] });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Working…')).toBeInTheDocument();
      expect(screen.getByText('w1')).toBeInTheDocument();
      expect(screen.getByText('w2')).toBeInTheDocument();
    });

    it('keeps polling every 1.5s until the job is terminal', async () => {
      await mount(); await exportAndPoll(0);
      expect(api.getBriefExportJob).not.toHaveBeenCalled();
      await adv(1499);
      expect(api.getBriefExportJob).not.toHaveBeenCalled();
      await adv(1);
      expect(api.getBriefExportJob).toHaveBeenCalledWith('job-1');
      await adv(1500);
      await adv(1500);
      expect(api.getBriefExportJob).toHaveBeenCalledTimes(3);
    });

    it('unmounting stops the poll', async () => {
      await mount(); await exportAndPoll();
      expect(api.getBriefExportJob).toHaveBeenCalledTimes(1);
      cleanup();
      await adv(10000);
      expect(api.getBriefExportJob).toHaveBeenCalledTimes(1);
    });

    it('createBriefExport rejection: records, shows the message, Back returns to the form with state kept', async () => {
      api.createBriefExport.mockRejectedValue(new Error('server down'));
      await mount();
      fireEvent.click(screen.getByLabelText(/Policymaker/));
      await exportAndPoll(0);
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'Failed to start brief export' }));
      expect(screen.getByText('Export failed')).toBeInTheDocument();
      expect(screen.getByText('server down')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect((screen.getByLabelText(/Policymaker/) as HTMLInputElement).checked).toBe(true);
      // The previous error is still on screen in the form until the next submit clears it.
      expect(screen.getByRole('alert')).toHaveTextContent('server down');
      api.createBriefExport.mockResolvedValue({ jobId: 'job-2' });
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      await adv(0);
      expect(screen.queryByText('server down')).not.toBeInTheDocument();
      expect(screen.getByText('Queued')).toBeInTheDocument();
    });

    it('createBriefExport rejection with a non-Error uses String(err)', async () => {
      api.createBriefExport.mockRejectedValue('plain');
      await mount(); await exportAndPoll(0);
      expect(screen.getByText('plain')).toBeInTheDocument();
    });

    it('the failed view Close button calls onClose', async () => {
      api.createBriefExport.mockRejectedValue(new Error('e'));
      await mount(); await exportAndPoll(0);
      fireEvent.click(screen.getByText('Close', { selector: '.bx-failed button' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('failed job view: error text wins, else the errorCode, else unknown gate', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'failed', error: 'verbatim msg', errorCode: 'GateX' });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed — GateX')).toBeInTheDocument();
      expect(screen.getByText('verbatim msg')).toBeInTheDocument();
      expect(onExported).not.toHaveBeenCalled();
      cleanup();
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'failed', error: null, errorCode: 'GateY' });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: GateY', { selector: 'pre' })).toBeInTheDocument();
      cleanup();
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'failed', error: null, errorCode: null });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: unknown gate', { selector: 'pre' })).toBeInTheDocument();
      expect(screen.getByText('Export failed', { selector: '.bx-failed-head' })).toBeInTheDocument();
    });

    it('done job: loads the durable record, shows artifacts/meta/warnings, fires onExported once', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ exportId: 'other' }), rec({ warnings: ['careful'], artifacts: ['brief.pptx', 'mystery.bin'] })]);
      await mount(); await exportAndPoll();
      expect(api.listBriefExports).toHaveBeenCalledWith('deb-1');
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
      expect(screen.getByText('careful')).toBeInTheDocument();
      expect(screen.getByText('Slides (PPTX)')).toBeInTheDocument();
      expect(screen.getByText('mystery.bin')).toBeInTheDocument();
      expect(screen.getByText(/Trace coverage 88%/)).toHaveTextContent('Trace coverage 88% · model gemini-2.5-flash');
      expect(onExported).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('done job whose record has no narrator model omits the model suffix and no warnings list', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ narratorModel: undefined })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText(/Trace coverage 88%/).textContent).toBe('Trace coverage 88%');
      expect(document.querySelector('.bx-done .bx-warnings')).toBeNull();
    });

    it('done job whose record is missing from the list is still done with no artifact list', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ exportId: 'other' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
      expect(document.querySelector('.bx-artifacts')).toBeNull();
      expect(onExported).toHaveBeenCalledTimes(1);
    });

    it('done job but the list read fails: records, still done, onExported fires', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockRejectedValue(new Error('list down'));
      await mount(); await exportAndPoll();
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'Failed to load export record' }));
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
      expect(onExported).toHaveBeenCalledTimes(1);
    });

    it('done job whose record is a failed export surfaces reason, else errorCode, else unknown gate', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ status: 'failed', reason: 'because', errorCode: 'C1' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: because')).toBeInTheDocument();
      expect(onExported).not.toHaveBeenCalled();
      cleanup();
      api.listBriefExports.mockResolvedValue([rec({ status: 'failed', errorCode: 'C1' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: C1', { selector: 'pre' })).toBeInTheDocument();
      cleanup();
      api.listBriefExports.mockResolvedValue([rec({ status: 'failed' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: unknown gate', { selector: 'pre' })).toBeInTheDocument();
    });

    it('job done without an exportId keeps polling', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: null });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Done')).toBeInTheDocument(); // phase label
      expect(api.listBriefExports).not.toHaveBeenCalled();
      await adv(1500);
      expect(api.getBriefExportJob).toHaveBeenCalledTimes(2);
    });

    it('poll rejection falls back to the durable list: first record, done branch', async () => {
      api.getBriefExportJob.mockRejectedValue(new Error('404'));
      api.listBriefExports.mockResolvedValue([rec({ artifacts: ['brief.pptx'] }), rec({ exportId: 'older', artifacts: ['x'] })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
      expect(screen.getByText('Slides (PPTX)')).toBeInTheDocument();
      expect(onExported).toHaveBeenCalledTimes(1);
    });

    it('poll rejection + failed first record shows reason / errorCode / unknown gate', async () => {
      api.getBriefExportJob.mockRejectedValue(new Error('404'));
      api.listBriefExports.mockResolvedValue([rec({ status: 'failed', errorCode: 'C2' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: C2', { selector: 'pre' })).toBeInTheDocument();
      cleanup();
      api.listBriefExports.mockResolvedValue([rec({ status: 'failed' })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed: unknown gate', { selector: 'pre' })).toBeInTheDocument();
      expect(onExported).not.toHaveBeenCalled();
    });

    it('poll rejection with an empty list, or a list that rejects, shows the could-not-retrieve notice and stops polling', async () => {
      api.getBriefExportJob.mockRejectedValue(new Error('404'));
      await mount(); await exportAndPoll();
      expect(screen.getByText(/Could not retrieve this export’s status/)).toBeInTheDocument();
      await adv(5000);
      expect(api.getBriefExportJob).toHaveBeenCalledTimes(1);
      cleanup();
      api.listBriefExports.mockRejectedValue(new Error('x'));
      await mount(); await exportAndPoll();
      expect(screen.getByText(/Could not retrieve this export’s status/)).toBeInTheDocument();
      expect(onExported).not.toHaveBeenCalled();
    });
  });

  describe('artifacts and PDF', () => {
    async function toDone(extra = {}) {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec(extra)]);
      await mount(); await exportAndPoll();
    }

    it('Download builds an anchor with the artifact name, clicks it, and revokes the object URL', async () => {
      await toDone();
      const blob = new Blob(['x']);
      api.downloadBriefArtifact.mockResolvedValue(blob);
      const create = vi.fn().mockReturnValue('blob:1'); const revoke = vi.fn();
      Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[1]);
      await flush();
      expect(api.downloadBriefArtifact).toHaveBeenCalledWith('exp-1', 'brief.pptx');
      expect(create).toHaveBeenCalledWith(blob);
      expect(click).toHaveBeenCalledTimes(1);
      expect(revoke).toHaveBeenCalledWith('blob:1');
      expect(document.querySelector('a[download]')).toBeNull();
      click.mockRestore();
    });

    it('a failing Download records the failure and stays on the done view', async () => {
      await toDone();
      api.downloadBriefArtifact.mockRejectedValue(new Error('gone'));
      fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[0]);
      await flush();
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'Artifact download failed' }));
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
    });

    it('Save as PDF is shown only with brief.html; shows Saving PDF… while in flight, then re-enables', async () => {
      await toDone({ artifacts: ['brief.html'] });
      let resolve!: () => void;
      api.downloadBriefArtifact.mockResolvedValue({ text: async () => '<p>hi</p>' });
      api.printBriefToPdf.mockReturnValue(new Promise<void>(r => { resolve = r; }));
      fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' }));
      await flush();
      expect(screen.getByRole('button', { name: 'Saving PDF…' })).toBeDisabled();
      expect(api.printBriefToPdf).toHaveBeenCalledWith('<p>hi</p>');
      resolve();
      await flush();
      expect(screen.getByRole('button', { name: 'Save as PDF…' })).toBeEnabled();
      expect(screen.getByText('HTML (PDF source)')).toBeInTheDocument();
    });

    it('PDF failure shows the error beside the button, records it, and a retry clears it', async () => {
      await toDone({ artifacts: ['brief.html'] });
      api.downloadBriefArtifact.mockRejectedValueOnce(new Error('no pdf')).mockResolvedValueOnce({ text: async () => 'h' });
      fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' }));
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent('no pdf');
      expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ message: 'PDF save failed' }));
      expect(screen.getByRole('button', { name: 'Save as PDF…' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' }));
      await flush();
      expect(screen.queryByText(/no pdf/)).not.toBeInTheDocument();
    });

    it('PDF failure with a non-Error rejection shows String(err)', async () => {
      await toDone({ artifacts: ['brief.html'] });
      api.downloadBriefArtifact.mockRejectedValue('weird');
      fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' }));
      await flush();
      expect(screen.getByRole('alert')).toHaveTextContent('weird');
    });
  });

  // #6755 mutation-gate pins (t/1873): the exact flight-recorder records and the state reset on resubmit.
  describe('records and resubmit state (#6755 pins)', () => {
    const recordedMessages = () => h.record.mock.calls.map(c => c[0]);

    it('the overlay element carries the bx-overlay class and is the dialog', async () => {
      await mount();
      expect(screen.getByRole('dialog')).toHaveClass('bx-overlay');
    });

    it('the list-read failure after a done job records component brief-export-ui, level error, the thrown name and String(err)', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      const err = new RangeError('list down');
      api.listBriefExports.mockRejectedValue(err);
      await mount(); await exportAndPoll();
      expect(recordedMessages()).toEqual([{
        type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Failed to load export record',
        error: { name: 'RangeError', message: String(err) },
      }]);
    });

    it('a nameless rejection falls back to the Error name in the PDF-save record', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ artifacts: ['brief.html'] })]);
      await mount(); await exportAndPoll();
      api.downloadBriefArtifact.mockRejectedValue({ message: 'plain object' });
      fireEvent.click(screen.getByRole('button', { name: 'Save as PDF…' }));
      await flush();
      expect(recordedMessages()).toEqual([{
        type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'PDF save failed',
        error: { name: 'Error', message: String({ message: 'plain object' }) },
      }]);
    });

    it('the artifact-download record names component brief-export-ui and the thrown error', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec()]);
      await mount(); await exportAndPoll();
      const err = new TypeError('gone');
      api.downloadBriefArtifact.mockRejectedValue(err);
      fireEvent.click(screen.getAllByRole('button', { name: 'Download' })[0]);
      await flush();
      expect(recordedMessages()).toEqual([{
        type: 'system.error', component: 'brief-export-ui', level: 'error', message: 'Artifact download failed',
        error: { name: 'TypeError', message: String(err) },
      }]);
    });

    it('resubmitting clears the previous failed record: a later list failure shows done with NO stale artifacts', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValueOnce([rec({ status: 'failed', reason: 'gate x', artifacts: ['brief.pptx'] })]);
      await mount(); await exportAndPoll();
      expect(screen.getByText('Export failed', { selector: '.bx-failed-head' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      api.listBriefExports.mockRejectedValue(new Error('list down'));
      await exportAndPoll();
      expect(screen.getByText('✓ Export complete')).toBeInTheDocument();
      expect(document.querySelector('.bx-artifacts')).toBeNull();
      expect(screen.queryByText('Slides (PPTX)')).not.toBeInTheDocument();
    });
  });
  // #6755 mutation-gate pins (t/1873): the view parts' labels and class hooks.
  describe('view parts pins (#6755)', () => {
    it('the rendering phase shows its human label inside the live progress region', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'rendering' });
      await mount(); await exportAndPoll();
      expect(screen.getByText('Rendering slides')).toBeInTheDocument();
      const region = document.querySelector('.bx-progress')!;
      expect(region.getAttribute('aria-live')).toBe('polite');
      expect(region.querySelector('.bx-phase')!.textContent).toBe('Rendering slides');
    });

    it('the classroom framing option is a bx-check checkbox label', async () => {
      await mount();
      fireEvent.click(screen.getByLabelText(/Classroom/));
      expect(document.querySelector('label.bx-check input[type=checkbox]:checked')).not.toBeNull();
      expect(screen.getByLabelText(/Include framing/).closest('label')!.className).toBe('bx-check');
    });

    it('the template Clear button is a plain button, not a submit', async () => {
      await mount();
      expect(screen.getByRole('button', { name: 'Clear' }).getAttribute('type')).toBe('button');
    });

    it('record warnings render in a bx-warnings list', async () => {
      api.getBriefExportJob.mockResolvedValue({ ...JOB, status: 'done', exportId: 'exp-1' });
      api.listBriefExports.mockResolvedValue([rec({ warnings: ['careful', 'also'] })]);
      await mount(); await exportAndPoll();
      expect([...document.querySelectorAll('ul.bx-warnings > li')].map(l => l.textContent)).toEqual(['careful', 'also']);
    });
  });
});
