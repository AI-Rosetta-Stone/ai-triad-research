// Two-topic render-smoke server launcher (t/2177 S3-4, Platform Architect p/494#43 ruling 5). Same shape as serve.mjs (the server runs IN this process so
// Playwright's teardown kills it), but the site hosts TWO topics: the built-in AI topic (the default, served at `/`) and a fixture topic `fixture-b`
// (served at `/t/fixture-b/`). SITE_TOPICS is the one setting the server reads its topic list from (topicRegistry.ts); it is set BEFORE server.js is imported.
//
// The fixture topic has no data of its own (an empty data root, `embeddings: 'optional'`), so it only proves ROUTING and ADDRESSING: until F3 a second
// topic's address serves the default topic's data, and this smoke asserts nothing about data differing.
import { existsSync, lstatSync, rmSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.FEATURE_FLAG_ENV ??= 'electron';

const DIR = dirname(fileURLToPath(import.meta.url));
const APP = resolve(DIR, '..');
const target = join(APP, 'dist', 'renderer');
const link = join(APP, 'dist', 'server', 'taxonomy-editor', 'src', 'renderer');
const serverJs = join(APP, 'dist', 'server', 'taxonomy-editor', 'src', 'server', 'server.js');

if (!existsSync(target)) {
  console.error(`[serve-topics] dist/renderer missing: run \`npm run build:container\` first (${target})`);
  process.exit(1);
}
if (lstatSync(link, { throwIfNoEntry: false })) rmSync(link, { recursive: true, force: true });
mkdirSync(dirname(link), { recursive: true });
symlinkSync(target, link, 'junction');

// Each topic's state root is its own empty directory.
const scratch = mkdtempSync(join(tmpdir(), 'site-topics-smoke-'));
// t/2731: the server's file reads are confined to the data, sources and STATE roots (storage/filesystemBackend.ts), so a second topic's data root must sit under one of them: the
// process-wide state root is this scratch directory, which also keeps every state write out of the data repo.
process.env.AI_TRIAD_STATE_ROOT = scratch;
const roots = (name) => { const d = join(scratch, name, 'data'); const s = join(scratch, name, 'state'); mkdirSync(d, { recursive: true }); mkdirSync(s, { recursive: true }); return { dataRoot: d, stateRoot: s }; };
const fixture = roots('fixture-b');
// t/2731: a SECOND topic with data of its own and camps that are not the AI ones: the orchard-trade pack (camps grower/grw, broker/brk, critic/crt), copied so the server never writes into the repo.
const orchard = roots('orchard-trade');
cpSync(resolve(APP, '..', 'lib', 'topic', '__fixtures__', 'two-pack', 'pack-b'), orchard.dataRoot, { recursive: true });
const base = roots('ai-policy');
// t/3841: the default topic runs on sample data (CI does not fetch the AI data): the AI topic's own manifest, so the camps the checks name are there,
// with pack-a's made-up nodes under the AI camps' file names and id prefixes. SMOKE_DEFAULT_DATA_ROOT overrides.
function sampleDefault() {
  const fixtures = resolve(APP, '..', 'lib', 'topic', '__fixtures__');
  const manifest = JSON.parse(readFileSync(join(fixtures, 'ai-pack-topic-current.json'), 'utf-8'));
  writeFileSync(join(base.dataRoot, 'topic.json'), JSON.stringify(manifest, null, 2));
  const from = join(fixtures, 'two-pack', 'pack-a', 'taxonomy', 'data');
  const to = join(base.dataRoot, manifest.topic.taxonomyDir);
  mkdirSync(to, { recursive: true });
  const sampleCamp = ['builder', 'steward-camp', 'witness'];
  const samplePrefix = ['bld', 'stw', 'wit'];
  manifest.camps.forEach((camp, i) => {
    const nodes = readFileSync(join(from, `${sampleCamp[i]}.json`), 'utf-8').replaceAll(`${samplePrefix[i]}-`, `${camp.prefix}-`);
    writeFileSync(join(to, camp.taxonomyFile), JSON.stringify({ ...JSON.parse(nodes), pov: camp.key }, null, 2));
  });
  cpSync(join(from, 'situations.json'), join(to, 'situations.json'));
  return base.dataRoot;
}
const defaultData = process.env.SMOKE_DEFAULT_DATA_ROOT ?? sampleDefault();
process.env.AI_TRIAD_DATA_ROOT = defaultData; // the server's data-root singleton must read the same root
process.env.SITE_TOPICS = JSON.stringify({
  default: 'ai-policy',
  topics: [
    { id: 'ai-policy', dataRoot: defaultData, stateRoot: base.stateRoot },
    { id: 'fixture-b', ...fixture, derived: 'optional' },
    { id: 'orchard-trade', ...orchard, derived: 'optional', anonymousReading: true, tools: ['taxonomy'] },
  ],
});
console.log(`[serve-topics] SITE_TOPICS set: ai-policy (default, data ${defaultData}), fixture-b (empty, embeddings optional), orchard-trade (the two-pack pack-b fixture, open to anonymous readers)`);

await import(`file://${serverJs.replace(/\\/g, '/')}`);
