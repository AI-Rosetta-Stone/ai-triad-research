// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3894: the data-repo commit. Fix A — refuse when no data-producing step ran (f9cb8ef4,
// 09-29, was a lone git-commit step that committed the shared checkout's accumulated WIP,
// 78 files, as "pipeline(adhoc)"). C+D — the in-process commit, against a real temp repo.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BUILTIN_AI_CONTEXT, createTopicContext } from '../../../lib/topic/index.js';
import { buildCommitMessage, buildPsCommand, campOptions, getDataRoot, getPipelineSteps, PIPELINE_STEPS, planPush, markEmbeddingsWrittenForTest, povFiles, resetDataRootWarnings, restoreEmbeddingsFile, restoreEmbeddingsIfAbandoned, recordDataStep, resetPipelineState, runGitCommit, runGitPush } from './pipeline';

const BASE = { surfaces: ['summaries'], runId: 'r1', commitSummary: 'did it', baselineAt: '2026-10-04T00:00:00.000Z' };

describe('buildCommitMessage — zero-step refusal (t/3894 fix A)', () => {
  it('refuses when no data-producing step ran (the f9cb8ef4 shape)', () => {
    expect(() => buildCommitMessage({ ...BASE, steps: [] })).toThrow(/Refusing to commit: no data-producing pipeline step ran/);
  });

  it('names the real steps and carries the Baseline-At trailer', () => {
    const msg = buildCommitMessage({ ...BASE, steps: ['summarize'] });
    expect(msg.split('\n')[0]).toBe('pipeline(summarize): did it');
    expect(msg).toContain('Steps: summarize');
    expect(msg).toContain('Surfaces: summaries');
    expect(msg).toContain('Baseline-At: 2026-10-04T00:00:00.000Z');
    expect(msg).not.toContain('pipeline(adhoc)');
  });
});

// t/2196 characterisation: for the AI pack the files and the surfaces are exactly what the hard-coded list gave.
describe('the pipeline reads its taxonomy files from the topic context (t/2196)', () => {
  const AI_FILES = ['accelerationist', 'safetyist', 'skeptic', 'situations'].map(f => `taxonomy/Origin/${f}.json`);

  it('AI pack: the same four files in the same order', () => {
    expect(povFiles(BUILTIN_AI_CONTEXT)).toEqual(AI_FILES);
  });

  it('AI pack: every step writes what it wrote before', () => {
    const w = (id: string) => getPipelineSteps(BUILTIN_AI_CONTEXT).find(s => s.id === id)!.writes;
    expect(w('import')).toEqual(['.summarise-queue.json', 'summaries', 'calibration/core/extraction-metrics.jsonl', 'taxonomy/Origin/policy_actions.json', ...AI_FILES]);
    expect(w('steelman')).toEqual(AI_FILES.slice(0, 3));
    expect(w('embeddings')).toEqual(['taxonomy/Origin/embeddings.json']);
    expect(w('edges')).toEqual(['taxonomy/Origin/edges.json', 'taxonomy/Origin/edge_discovery_log.json']);
    expect(PIPELINE_STEPS).toEqual(getPipelineSteps(BUILTIN_AI_CONTEXT));
  });

  it('AI pack: the POV tag options are the three camps, key and label, in the old order', () => {
    expect(campOptions(BUILTIN_AI_CONTEXT)).toEqual([
      { key: 'accelerationist', label: 'Accelerationist' },
      { key: 'safetyist', label: 'Safetyist' },
      { key: 'skeptic', label: 'Skeptic' },
    ]);
  });

  it('another topic: its camps, its situations file and its taxonomy dir, and no AI camp name', () => {
    const m = structuredClone(BUILTIN_AI_CONTEXT.manifest);
    m.topic.taxonomyDir = 'taxonomy/Other';
    // Four camps (the AI pack has three), the last one's file ending in the situations file's name: the situations filter must match the whole name.
    m.camps = [0, 1, 2, 3].map(i => ({ ...m.camps[i % 3], key: `k${i}`, prefix: `p${i}`, taxonomyFile: i === 3 ? 'xsits.json' : `camp${i}.json` }));
    m.situations.file = 'sits.json';
    const other = createTopicContext(m, { packRoot: 'C:/x' });
    const campFiles = ['camp0.json', 'camp1.json', 'camp2.json', 'xsits.json'].map(f => `taxonomy/Other/${f}`);
    expect(povFiles(other)).toEqual([...campFiles, 'taxonomy/Other/sits.json']);
    expect(getPipelineSteps(other).find(s => s.id === 'steelman')!.writes).toEqual(campFiles);
    expect(JSON.stringify(getPipelineSteps(other))).not.toContain('Origin');
  });
});

describe('restoreEmbeddingsFile runs git without a shell (t/2196, TL p/7#833)', () => {
  it('a taxonomyDir full of shell metacharacters is one path argument: the file is restored and nothing else runs', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-restore-'));
    const sh = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
    sh('init', '-q');
    sh('config', 'user.email', 'test@example.com');
    sh('config', 'user.name', 'Test');
    sh('config', 'commit.gpgsign', 'false');
    const dir = '-tax & echo pwned; x'; // a leading dash would be an option without the `--`
    fs.mkdirSync(path.join(repo, dir), { recursive: true });
    fs.writeFileSync(path.join(repo, dir, 'embeddings.json'), 'old');
    sh('add', '-A');
    sh('commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(repo, dir, 'embeddings.json'), 'changed');
    const m = structuredClone(BUILTIN_AI_CONTEXT.manifest);
    m.topic.taxonomyDir = dir;
    expect(() => restoreEmbeddingsFile(createTopicContext(m, { packRoot: 'C:/x' }), repo)).not.toThrow();
    expect(fs.readFileSync(path.join(repo, dir, 'embeddings.json'), 'utf8')).toBe('old');
    expect(fs.existsSync(path.join(repo, 'pwned'))).toBe(false);
    fs.rmSync(repo, { recursive: true, force: true });
  });
});

// Quality p/56#94: the topic must reach the commit, push, record and abandon paths. Every test above uses the AI pack, so passing the wrong topic was invisible.
describe('a non-AI topic reaches the record, commit, push and abandon paths (t/2196)', () => {
  const other = (() => {
    const m = structuredClone(BUILTIN_AI_CONTEXT.manifest);
    m.topic.taxonomyDir = 'taxonomy/Other';
    return createTopicContext(m, { packRoot: 'C:/x' });
  })();
  let base: string;
  let repo: string;
  let remote: string;
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };

  beforeEach(() => {
    resetPipelineState();
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-other-'));
    remote = path.join(base, 'remote.git');
    repo = path.join(base, 'data');
    fs.mkdirSync(remote);
    sh(remote, 'init', '-q', '--bare');
    fs.mkdirSync(repo);
    sh(repo, 'init', '-q', '-b', 'main');
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    sh(repo, 'config', 'commit.gpgsign', 'false');
    write('taxonomy/Other/embeddings.json', 'old');
    sh(repo, 'add', '-A');
    sh(repo, 'commit', '-q', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'push', '-q', '-u', 'origin', 'main');
  });

  afterEach(() => {
    resetPipelineState();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("commit: the run's surfaces are the other topic's paths, so its embeddings.json commits (the AI topic would refuse it)", () => {
    recordDataStep(other, 'embeddings', repo);
    write('taxonomy/Other/embeddings.json', 'new');
    let err = '';
    const r = runGitCommit(other, repo, { runId: 'r', commitSummary: 's' }, () => {}, t => { err += t; });
    expect(err).toBe('');
    expect(r.exitCode).toBe(0);
    const body = sh(repo, 'log', '-1', '--format=%B');
    expect(body).toContain('Surfaces: taxonomy/Other/embeddings.json');
    expect(body).not.toContain('taxonomy/Origin');
  });

  it('commit: the AI topic refuses the same change, because for it the file is outside the run surfaces', () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'embeddings', repo);
    write('taxonomy/Other/embeddings.json', 'new');
    let err = '';
    expect(runGitCommit(BUILTIN_AI_CONTEXT, repo, { runId: 'r', commitSummary: 's' }, () => {}, t => { err += t; }).exitCode).toBe(1);
    expect(err).toMatch(/outside what its steps write.*taxonomy\/Other\/embeddings\.json/);
  });

  it("push: the plan's surfaces are the other topic's, so its commit is published (the AI topic's surfaces would refuse it)", () => {
    recordDataStep(other, 'embeddings', repo);
    write('taxonomy/Other/embeddings.json', 'new');
    expect(runGitCommit(other, repo, { runId: 'r', commitSummary: 's' }, () => {}, () => {}).exitCode).toBe(0);
    let err = '';
    const r = runGitPush(other, repo, () => {}, t => { err += t; });
    expect(err).toBe('');
    expect(r.exitCode).toBe(0);
    expect(sh(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n')).toContain('taxonomy/Other/embeddings.json');
  });

  it('abandon: the other topic\'s embeddings.json is the file restored', () => {
    write('taxonomy/Other/embeddings.json', 'changed');
    markEmbeddingsWrittenForTest();
    expect(restoreEmbeddingsIfAbandoned(other, repo)).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'taxonomy/Other/embeddings.json'), 'utf8')).toBe('old');
  });
});

describe('getDataRoot: AI_TRIAD_DATA_ROOT wins over .aitriad.json (t/2226)', () => {
  let base: string;
  let proj: string;
  let cfgRoot: string;
  let envRoot: string;
  let warns: string[];
  const warn = (m: string) => { warns.push(m); };

  beforeEach(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-root-'));
    proj = path.join(base, 'proj');
    cfgRoot = path.join(base, 'cfg-data');
    envRoot = path.join(base, 'env-data');
    for (const d of [proj, cfgRoot, envRoot]) fs.mkdirSync(d, { recursive: true });
    warns = [];
    resetDataRootWarnings();
  });
  afterEach(() => { fs.rmSync(base, { recursive: true, force: true }); });
  const writeConfig = (dataRoot: string) => fs.writeFileSync(path.join(proj, '.aitriad.json'), JSON.stringify({ data_root: dataRoot }));

  it('both set and different: the variable wins, with one WARN naming both roots and the winner', () => {
    writeConfig(cfgRoot);
    expect(getDataRoot({ AI_TRIAD_DATA_ROOT: envRoot }, proj, warn)).toBe(envRoot);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain(envRoot);
    expect(warns[0]).toContain(cfgRoot);
    expect(warns[0]).toMatch(/using AI_TRIAD_DATA_ROOT/);
  });

  it('the WARN is printed once per process for one (variable, config) pair, and again for a different pair', () => {
    writeConfig(cfgRoot);
    for (let i = 0; i < 7; i++) expect(getDataRoot({ AI_TRIAD_DATA_ROOT: envRoot }, proj, warn)).toBe(envRoot);
    expect(warns).toHaveLength(1);
    const other = path.join(base, 'env-data-2');
    fs.mkdirSync(other);
    getDataRoot({ AI_TRIAD_DATA_ROOT: other }, proj, warn);
    getDataRoot({ AI_TRIAD_DATA_ROOT: other }, proj, warn);
    expect(warns).toHaveLength(2);
  });

  it('Windows: the same folder in a different letter case is the same folder (no WARN); on Linux it is a different one', () => {
    writeConfig(cfgRoot);
    const swapped = cfgRoot.toUpperCase();
    expect(getDataRoot({ AI_TRIAD_DATA_ROOT: swapped }, proj, warn, 'win32')).toBe(swapped);
    expect(warns).toEqual([]);
    getDataRoot({ AI_TRIAD_DATA_ROOT: swapped }, proj, warn, 'linux');
    expect(warns).toHaveLength(1);
  });

  it('both set and the same folder: the variable wins, no WARN', () => {
    writeConfig(envRoot);
    expect(getDataRoot({ AI_TRIAD_DATA_ROOT: envRoot }, proj, warn)).toBe(envRoot);
    expect(warns).toEqual([]);
  });

  it('only the variable: it is used, no WARN, even when the config names a folder that does not exist', () => {
    writeConfig(path.join(base, 'missing'));
    expect(getDataRoot({ AI_TRIAD_DATA_ROOT: envRoot }, proj, warn)).toBe(envRoot);
    expect(warns).toEqual([]);
  });

  it('only the config: its folder, no WARN', () => {
    writeConfig(cfgRoot);
    expect(getDataRoot({}, proj, warn)).toBe(cfgRoot);
    expect(warns).toEqual([]);
  });

  it('neither: the sibling ai-triad-data folder, no WARN', () => {
    expect(getDataRoot({}, proj, warn)).toBe(path.resolve(proj, '..', 'ai-triad-data'));
    expect(warns).toEqual([]);
  });
});

describe('PIPELINE_STEPS writes', () => {
  it('declares no surface that would let D pass a whole-tree change', () => {
    for (const step of PIPELINE_STEPS) {
      for (const w of step.writes) expect(w, `${step.id}: ${w}`).toMatch(/^[\w.-]+(\/[\w.-]+)*$/);
    }
  });
});

describe('runGitCommit — C+D in a real repo (t/3894)', () => {
  let repo: string;
  let out: string;
  let err: string;
  const sh = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const commit = () => runGitCommit(BUILTIN_AI_CONTEXT, repo, { runId: 'run-1', commitSummary: 'test' }, t => { out += t; }, t => { err += t; });
  const headSubject = () => sh('log', '-1', '--format=%s').trim();

  beforeEach(() => {
    resetPipelineState();
    out = '';
    err = '';
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-pipe-'));
    sh('init', '-q');
    sh('config', 'user.email', 'test@example.com');
    sh('config', 'user.name', 'Test');
    sh('config', 'commit.gpgsign', 'false');
    write('summaries/existing.json', '1');
    write('taxonomy/Origin/edges.json', '{}');
    sh('add', 'summaries/existing.json', 'taxonomy/Origin/edges.json');
    sh('commit', '-q', '-m', 'init');
  });

  afterEach(() => {
    resetPipelineState();
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('refuses a lone git-commit with no data step since the last commit (fix A, main-side)', () => {
    write('summaries/stray.json', 'someone else');
    expect(commit().exitCode).toBe(1);
    expect(err).toMatch(/no data-producing pipeline step ran/);
    expect(headSubject()).toBe('init');
  });

  it('a read-only step does not open a run', () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'health', repo);
    write('summaries/stray.json', 'someone else');
    expect(commit().exitCode).toBe(1);
    expect(headSubject()).toBe('init');
  });

  it("commits exactly the run's paths with provenance, leaving prior WIP and staged peers alone", () => {
    write('summaries/peer-wip.json', 'peer');
    write('notes/peer-staged.txt', 'peer');
    sh('add', 'notes/peer-staged.txt');
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/new.json', 'mine');
    expect(commit().exitCode).toBe(0);
    expect(sh('show', '--name-only', '--format=', 'HEAD').trim()).toBe('summaries/new.json');
    const body = sh('log', '-1', '--format=%B');
    expect(body).toMatch(/^pipeline\(summarize\): test/);
    expect(body).toMatch(/Baseline-At: \d{4}-\d\d-\d\dT/);
    expect(body).toContain('Run-Id: run-1');
    expect(sh('diff', '--cached', '--name-only').trim()).toBe('notes/peer-staged.txt');
    expect(out).toContain('summaries/new.json');
  });

  it('closes the run on success: a second commit with no new step is refused', () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/new.json', 'mine');
    expect(commit().exitCode).toBe(0);
    write('summaries/later.json', 'someone else');
    expect(commit().exitCode).toBe(1);
  });

  it("refuses a change outside the ran steps' surfaces (fix D)", () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/new.json', 'mine');
    write('taxonomy/Origin/edges.json', '{"concurrent":true}');
    expect(commit().exitCode).toBe(1);
    expect(err).toMatch(/outside what its steps write.*taxonomy\/Origin\/edges\.json/);
    expect(headSubject()).toBe('init');
  });

  it("a hook-refused commit leaves none of the run's paths staged in the shared index", () => {
    write('.githooks/pre-commit', '#!/bin/sh\necho "refused by test hook" >&2\nexit 1\n');
    fs.chmodSync(path.join(repo, '.githooks/pre-commit'), 0o755);
    sh('add', '.githooks/pre-commit');
    sh('commit', '-q', '--no-verify', '-m', 'hook');
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/new.json', 'mine');
    expect(commit().exitCode).toBe(1);
    expect(err).toMatch(/refused by test hook/);
    expect(headSubject()).toBe('hook');
    expect(sh('diff', '--cached', '--name-only').trim()).toBe('');
    expect(fs.readFileSync(path.join(repo, 'summaries/new.json'), 'utf8')).toBe('mine');
  });
});

// t/683: the push publishes only the pipeline's own commits (Security, t/651).
describe('planPush — pure (t/683)', () => {
  const SURF = ['summaries', 'taxonomy/Origin'];
  it('accepts a commit this pipeline made, under a declared surface', () => {
    expect(planPush([{ sha: 'a1', paths: ['summaries/x.json'] }], new Set(['a1']), SURF).ok).toBe(true);
  });
  it('refuses a commit the pipeline did not make, naming it and its paths', () => {
    const r = planPush([{ sha: 'b2222222222222', paths: ['chats/x.json'] }], new Set(['a1']), SURF);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/not made by this pipeline run[\s\S]*chats\/x\.json/);
  });
  it('refuses a pipeline commit that touches a path outside the surfaces', () => {
    const r = planPush([{ sha: 'a1', paths: ['chats/x.json'] }], new Set(['a1']), SURF);
    expect(r.ok).toBe(false);
  });
  it('does not treat a prefix sibling as inside a surface', () => {
    expect(planPush([{ sha: 'a1', paths: ['summariesX/y.json'] }], new Set(['a1']), SURF).ok).toBe(false);
  });
});

describe('runGitPush — real repo with an upstream (t/683)', () => {
  let repo: string;
  let remote: string;
  let out: string;
  let err: string;
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };
  const remoteHas = (rel: string) => {
    const files = sh(remote, 'ls-tree', '-r', '--name-only', 'main');
    return files.split('\n').includes(rel);
  };

  beforeEach(() => {
    resetPipelineState();
    out = '';
    err = '';
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-push-'));
    remote = path.join(base, 'remote.git');
    repo = path.join(base, 'data');
    fs.mkdirSync(remote);
    sh(remote, 'init', '-q', '--bare');
    fs.mkdirSync(repo);
    sh(repo, 'init', '-q', '-b', 'main');
    sh(repo, 'config', 'user.email', 'test@example.com');
    sh(repo, 'config', 'user.name', 'Test');
    sh(repo, 'config', 'commit.gpgsign', 'false');
    write('summaries/existing.json', '1');
    sh(repo, 'add', 'summaries/existing.json');
    sh(repo, 'commit', '-q', '-m', 'init');
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'push', '-q', '-u', 'origin', 'main');
  });

  afterEach(() => {
    resetPipelineState();
    fs.rmSync(path.dirname(repo), { recursive: true, force: true });
  });

  it('pushes a commit the pipeline made', () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/new.json', '2');
    expect(runGitCommit(BUILTIN_AI_CONTEXT, repo, { runId: 'r', commitSummary: 's' }, () => {}, () => {}).exitCode).toBe(0);
    const r = runGitPush(BUILTIN_AI_CONTEXT, repo, t => { out += t; }, t => { err += t; });
    expect(r.exitCode).toBe(0);
    expect(remoteHas('summaries/new.json')).toBe(true);
  });

  it('refuses a pre-existing local commit adding chats/x.json, and pushes nothing', () => {
    write('chats/x.json', '{"user":"private"}');
    sh(repo, 'add', 'chats/x.json');
    sh(repo, 'commit', '-q', '-m', 'electron auto-commit');
    const r = runGitPush(BUILTIN_AI_CONTEXT, repo, t => { out += t; }, t => { err += t; });
    expect(r.exitCode).toBe(1);
    expect(err).toMatch(/chats\/x\.json/);
    expect(remoteHas('chats/x.json')).toBe(false);
  });

  it("does not publish a commit made after the check (Security, t/683): pushes the checked SHA only", () => {
    recordDataStep(BUILTIN_AI_CONTEXT, 'summarize', repo);
    write('summaries/checked.json', '2');
    expect(runGitCommit(BUILTIN_AI_CONTEXT, repo, { runId: 'r', commitSummary: 's' }, () => {}, () => {}).exitCode).toBe(0);
    const checked = sh(repo, 'rev-parse', 'HEAD').trim();
    // An electron-auto commit lands between the check and the push.
    const r = runGitPush(BUILTIN_AI_CONTEXT, repo, t => { out += t; }, t => { err += t; }, () => {
      write('chats/late.json', '{"user":"private"}');
      sh(repo, 'add', 'chats/late.json');
      sh(repo, 'commit', '-q', '-m', 'electron auto-commit after check');
    });
    expect(r.exitCode).toBe(0);
    expect(remoteHas('summaries/checked.json')).toBe(true);
    expect(remoteHas('chats/late.json')).toBe(false);
    expect(sh(remote, 'rev-parse', 'main').trim()).toBe(checked);
    expect(sh(repo, 'rev-parse', 'HEAD').trim()).not.toBe(checked);
  });

  it('refuses when the branch has no upstream', () => {
    sh(repo, 'branch', '--unset-upstream');
    const r = runGitPush(BUILTIN_AI_CONTEXT, repo, t => { out += t; }, t => { err += t; });
    expect(r.exitCode).toBe(1);
    expect(err).toMatch(/no upstream/);
  });
});

describe('qbaf-conflicts is retired (t/2535, PI D-206 a)', () => {
  it('the summarize command passes -SkipConflictDetection, with and without -ImportedToday', () => {
    expect(buildPsCommand('summarize', {})).toMatch(/Invoke-BatchSummary -SkipConflictDetection -Verbose$/);
    expect(buildPsCommand('summarize', { importedToday: true })).toMatch(/Invoke-BatchSummary -SkipConflictDetection -Verbose -ImportedToday$/);
  });
  it('there is no Detect Conflicts step, and no step writes or runs the qbaf analysis', () => {
    const steps = getPipelineSteps(BUILTIN_AI_CONTEXT);
    expect(steps.map(s => s.id)).not.toContain('conflicts');
    expect(steps.flatMap(s => s.writes)).not.toContain('qbaf-conflicts');
    expect(() => buildPsCommand('conflicts', {})).toThrow();
  });
});
