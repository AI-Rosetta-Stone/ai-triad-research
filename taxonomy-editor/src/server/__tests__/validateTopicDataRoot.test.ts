// @vitest-environment node
/** t/2300: validateTopicDataRoot checks ONE topic's own root and fails closed. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { validateTopicDataRoot } from '../storage/dataRootValidator.js';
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
