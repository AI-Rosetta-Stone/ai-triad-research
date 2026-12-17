// @vitest-environment node
/** t/2300: validateTopicDataRoot checks ONE topic's own root and fails closed. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { validateTopicDataRoot, type TopicReadinessContext } from '../storage/dataRootValidator.js';
import { loadDataConfig } from '../config.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';

let tmp: string;
const topic = (id: string, dataRoot: string, over: Partial<SiteTopic> = {}): SiteTopic =>
  ({ id, dataRoot, stateRoot: path.join(tmp, 'state-' + id), anonymousReading: false, embeddings: 'required', ...over }) as SiteTopic;

function populate(root: string, files = ['entities.json', 'organizations.json', 'organization_edges.json']) {
  const tax = path.join(root, loadDataConfig().taxonomy_dir);
  fs.mkdirSync(tax, { recursive: true });
  fs.mkdirSync(path.join(root, 'dictionary'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dictionary', 'a.json'), '{}');
  for (const f of files) fs.writeFileSync(path.join(tax, f), '{"x":1}');
}

describe('validateTopicDataRoot (t/2300)', () => {
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2300-'));
    process.env.DATA_ROOT_MOUNT_WAIT_MS = '50';
    process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = '10';
  });
  afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    delete process.env.DATA_ROOT_MOUNT_WAIT_MS; delete process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS;
  });

  it('resolves for a populated root', async () => {
    const root = path.join(tmp, 'energy'); populate(root);
    await expect(validateTopicDataRoot(topic('energy', root))).resolves.toBeUndefined();
  });

  it('throws an ActionableError naming the topic and the missing file; another topic is unaffected', async () => {
    const bad = path.join(tmp, 'bad'); populate(bad, ['entities.json', 'organizations.json']);
    const good = path.join(tmp, 'good'); populate(good);
    await expect(validateTopicDataRoot(topic('bad-topic', bad))).rejects.toMatchObject({
      name: 'ActionableError', message: expect.stringContaining('bad-topic'),
    });
    await expect(validateTopicDataRoot(topic('bad-topic', bad))).rejects.toThrow(/organization_edges\.json/);
    await expect(validateTopicDataRoot(topic('good-topic', good))).resolves.toBeUndefined();
  });

  it('a blank curated file counts as not ready', async () => {
    const root = path.join(tmp, 'blank'); populate(root);
    fs.writeFileSync(path.join(root, loadDataConfig().taxonomy_dir, 'entities.json'), '  ');
    await expect(validateTopicDataRoot(topic('blank', root))).rejects.toThrow(/entities\.json/);
  });

  it('a missing root and an empty sentinel dir fail', async () => {
    await expect(validateTopicDataRoot(topic('gone', path.join(tmp, 'nope')))).rejects.toThrow(/gone/);
    const root = path.join(tmp, 'emptydict'); populate(root);
    fs.rmSync(path.join(root, 'dictionary', 'a.json'));
    await expect(validateTopicDataRoot(topic('emptydict', root))).rejects.toThrow(/dictionary\//);
  });

  it('a github-api topic (repo set) is refused, fail closed', async () => {
    const root = path.join(tmp, 'gh'); populate(root);
    await expect(validateTopicDataRoot(topic('gh-topic', root, { repo: 'o/r' }))).rejects.toThrow(/only filesystem topics/);
  });
});

/** t/2300 slice 1b: a manifest-driven context (taxonomyDir, requiredFiles, derived), Platform Architect t/2300#7-#8, TL t/2418#5. */
describe('validateTopicDataRoot with a readiness context (t/2300 slice 1b)', () => {
  const ctxOf = (over: Partial<TopicReadinessContext> = {}): TopicReadinessContext => ({ taxonomyDir: 'taxonomy/data', requiredFiles: ['topic.json', 'taxonomy/data/accelerationist.json', 'taxonomy/data/situations.json'], derived: 'optional', ...over });
  /** A new pack: a manifest and its named files, NO dictionary, NO entities/organisations. */
  function newPack(root: string, skip: string[] = []) {
    for (const f of ['topic.json', 'taxonomy/data/accelerationist.json', 'taxonomy/data/situations.json']) {
      if (skip.includes(f)) continue;
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), '{"x":1}');
    }
  }
  beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2300b-')); process.env.DATA_ROOT_MOUNT_WAIT_MS = '50'; process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS = '10'; });
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); delete process.env.DATA_ROOT_MOUNT_WAIT_MS; delete process.env.DATA_ROOT_MOUNT_RETRY_DELAY_MS; });

  it('a new pack (manifest files only, derived optional) is ready without dictionary/, entities, organisations or the process-wide taxonomy dir', async () => {
    const root = path.join(tmp, 'newpack'); newPack(root);
    await expect(validateTopicDataRoot(topic('newpack', root), ctxOf())).resolves.toBeUndefined();
  });

  it('the same pack with derived REQUIRED is not ready: the derived sentinels come back', async () => {
    const root = path.join(tmp, 'newpack-req'); newPack(root);
    await expect(validateTopicDataRoot(topic('newpack-req', root), ctxOf({ derived: 'required' }))).rejects.toThrow(/taxonomy\/|dictionary\/|entities\.json/);
  });

  it('a file the manifest names is always required, even when derived is optional: missing, blank, and each by name', async () => {
    for (const f of ['topic.json', 'taxonomy/data/accelerationist.json', 'taxonomy/data/situations.json']) {
      const missing = path.join(tmp, 'm-' + f.replace(/\W/g, '')); newPack(missing, [f]);
      await expect(validateTopicDataRoot(topic('m-topic', missing), ctxOf()), f).rejects.toThrow(f.replace(/[.]/g, '\.'));
      const blank = path.join(tmp, 'b-' + f.replace(/\W/g, '')); newPack(blank); fs.writeFileSync(path.join(blank, f), '   ');
      await expect(validateTopicDataRoot(topic('b-topic', blank), ctxOf()), f).rejects.toThrow(f.replace(/[.]/g, '\.'));
    }
  });

  it('with derived required the check is the manifest files PLUS the current derived sentinels (a superset); the taxonomy dir comes from the context, not the process config', async () => {
    const root = path.join(tmp, 'full'); newPack(root);
    fs.mkdirSync(path.join(root, 'dictionary'), { recursive: true }); fs.writeFileSync(path.join(root, 'dictionary', 'a.json'), '{}');
    for (const f of ['entities.json', 'organizations.json', 'organization_edges.json']) fs.writeFileSync(path.join(root, 'taxonomy/data', f), '{"x":1}');
    await expect(validateTopicDataRoot(topic('full', root), ctxOf({ derived: 'required' }))).resolves.toBeUndefined();
    fs.rmSync(path.join(root, 'taxonomy/data', 'organizations.json')); // the derived file is read under the CONTEXT's dir
    await expect(validateTopicDataRoot(topic('full', root), ctxOf({ derived: 'required' }))).rejects.toThrow(/organizations\.json/);
  });

  it('a context path that is absolute, has .., a backslash or is empty is refused before any read, naming the field', async () => {
    const root = path.join(tmp, 'plain'); newPack(root);
    for (const bad of ['../x.json', '/etc/passwd', 'a\\b.json', '', 'a//b.json', './x.json', 'a:b']) {
      await expect(validateTopicDataRoot(topic('plain', root), ctxOf({ requiredFiles: [bad] })), bad).rejects.toThrow(/plain relative path/);
      await expect(validateTopicDataRoot(topic('plain', root), ctxOf({ taxonomyDir: bad })), bad).rejects.toThrow(/plain relative path/);
    }
    await expect(validateTopicDataRoot(topic('plain', root), ctxOf({ derived: 'maybe' as never }))).rejects.toThrow(/plain relative path/);
  });

  it('no context is the AI pack check, unchanged: it needs the process-wide taxonomy dir and the derived sentinels, and a manifest-only pack does NOT pass it', async () => {
    const root = path.join(tmp, 'noctx'); newPack(root);
    await expect(validateTopicDataRoot(topic('noctx', root))).rejects.toThrow(/dictionary\/|taxonomy\//);
    const ai = path.join(tmp, 'ai'); populate(ai);
    await expect(validateTopicDataRoot(topic('aitopic', ai))).resolves.toBeUndefined();
  });
});
