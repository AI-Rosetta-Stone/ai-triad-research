// Two-topic render-smoke server launcher (t/2177 S3-4, Platform Architect p/494#43 ruling 5). Same shape as serve.mjs (the server runs IN this process so
// Playwright's teardown kills it), but the site hosts TWO topics: the built-in AI topic (the default, served at `/`) and a fixture topic `fixture-b`
// (served at `/t/fixture-b/`). SITE_TOPICS is the one setting the server reads its topic list from (topicRegistry.ts); it is set BEFORE server.js is imported.
//
// The fixture topic has no data of its own (an empty data root, `embeddings: 'optional'`), so it only proves ROUTING and ADDRESSING: until F3 a second
// topic's address serves the default topic's data, and this smoke asserts nothing about data differing.
import { existsSync, lstatSync, rmSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, cpSync } from 'node:fs';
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

// The default topic keeps today's data root (the same one a single-topic start reads); each topic's state root is its own empty directory.
const aitriad = JSON.parse(readFileSync(resolve(APP, '..', '.aitriad.json'), 'utf8'));
const defaultData = process.env.AI_TRIAD_DATA_ROOT ?? resolve(APP, '..', aitriad.data_root);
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
process.env.SITE_TOPICS = JSON.stringify({
  default: 'ai-policy',
  topics: [
    { id: 'ai-policy', dataRoot: process.env.SMOKE_DEFAULT_DATA_ROOT ?? defaultData, stateRoot: base.stateRoot },
    { id: 'fixture-b', ...fixture, derived: 'optional' },
    { id: 'orchard-trade', ...orchard, derived: 'optional', anonymousReading: true, tools: ['taxonomy'] },
  ],
});
console.log(`[serve-topics] SITE_TOPICS set: ai-policy (default, data ${process.env.SMOKE_DEFAULT_DATA_ROOT ?? defaultData}), fixture-b (empty, embeddings optional), orchard-trade (the two-pack pack-b fixture, open to anonymous readers)`);

await import(`file://${serverJs.replace(/\\/g, '/')}`);
