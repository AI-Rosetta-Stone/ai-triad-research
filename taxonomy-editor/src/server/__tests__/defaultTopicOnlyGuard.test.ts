// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2899 (design t/2889#2; Security's conditions t/2889#3): the static guard on default-topic-only readers. A handler module that serves a route classed `topic`
 * (routeTopicClasses.ts) must not import a process-wide reader that resolves through the legacy data config (storage/defaultTopicOnlyReaders.ts) unless it is on the allowlist below.
 *
 * WHAT THIS IS: a BACKSTOP, not proof. It reads source text. It sees (1) a named import from `fileIO.js`, (2) a namespace import (`import * as fileIO`) with its `fileIO.<name>` uses, in the
 * handler module and, ONE level deep, in every relative module the handler imports (a helper). It finds handler modules by the EXACT rows of `routeTopicClasses.ts` that are classed `topic`:
 * a prefix rule can only give `default-only` today (a test below pins that), so a `topic` class given by a prefix would need this scan extended. It does NOT see: a helper two or more imports away, a re-export of a listed name under
 * another name, a destructuring of the namespace (`const { x } = fileIO`), a dynamic `import()`, or a reader reached through an object passed in at run time. The differential contract
 * test (t/2898) is what checks behaviour; this test only catches the cheap, common mistake.
 *
 * THE ALLOWLIST IS SECURITY-SENSITIVE. Every entry has a REASON and a TICKET; adding or widening an entry is a gate-class change that goes to Security (like `anonGetAllowlist`), with the
 * Tech Lead's gate-change review. A stale entry (a name the module no longer uses) fails too, so the list only shrinks as modules are converted.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TOPIC_ONLY_READERS } from '../storage/defaultTopicOnlyReaders.js';
import { EXACT_ROUTE_ROWS, ROUTE_CLASS_PREFIXES, classifyRoute } from '../routeTopicClasses.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.join(here, '..');

const NAMES: ReadonlySet<string> = new Set(DEFAULT_TOPIC_ONLY_READERS);

const FILEIO_NAMED = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'[^']*\/fileIO\.js'/g;
const FILEIO_NAMESPACE = /import\s*\*\s*as\s+([A-Za-z0-9_$]+)\s+from\s*'[^']*\/fileIO\.js'/g;
const RELATIVE_IMPORT = /(?:import|export)\s[^;]*?from\s*'(\.{1,2}\/[^']+)'/g;

/** The default-topic-only names a source text imports from fileIO, by named import or by namespace use. */
export function defaultOnlyNamesUsed(src: string, names: ReadonlySet<string> = NAMES): string[] {
  const used = new Set<string>();
  for (const m of src.matchAll(FILEIO_NAMED)) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]?.trim() ?? '';
      if (name !== '' && names.has(name)) used.add(name);
    }
  }
  for (const m of src.matchAll(FILEIO_NAMESPACE)) {
    const ns = (m[1] ?? '').replace(/[$]/g, '[$]');
    for (const u of src.matchAll(new RegExp('(?<![A-Za-z0-9_$.])' + ns + '[.]([A-Za-z0-9_]+)', 'g'))) {
      if (names.has(u[1] ?? '')) used.add(u[1] as string);
    }
  }
  return [...used].sort();
}

/** The relative modules a source imports, resolved to files under src/server (the `.js` of an import is the `.ts` on disk). fileIO itself is never a helper. */
export function helperFiles(file: string, src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(RELATIVE_IMPORT)) {
    const rel = (m[1] ?? '').replace(/[.]js$/, '.ts');
    const abs = path.resolve(path.dirname(file), rel);
    if (abs.endsWith(`${path.sep}fileIO.ts`) || !abs.endsWith('.ts') || !fs.existsSync(abs)) continue;
    out.add(abs);
  }
  return [...out];
}

interface Finding { handler: string; via: string; name: string }

function findingsOf(handlerFile: string): Finding[] {
  const rel = (f: string): string => path.relative(serverDir, f).split(path.sep).join('/');
  const src = fs.readFileSync(handlerFile, 'utf8');
  const out: Finding[] = [];
  for (const name of defaultOnlyNamesUsed(src)) out.push({ handler: rel(handlerFile), via: rel(handlerFile), name });
  for (const helper of helperFiles(handlerFile, src)) {
    for (const name of defaultOnlyNamesUsed(fs.readFileSync(helper, 'utf8'))) out.push({ handler: rel(handlerFile), via: rel(helper), name });
  }
  return out;
}

/** The handler modules: every file of routes/ that registers a path of a route classed `topic`. */
function topicHandlerModules(): string[] {
  const paths = Object.entries(EXACT_ROUTE_ROWS).filter(([, row]) => row.class === 'topic').map(([key]) => key.slice(key.indexOf(' ') + 1));
  const routesDir = path.join(serverDir, 'routes');
  return fs.readdirSync(routesDir).filter((f) => f.endsWith('.ts')).map((f) => path.join(routesDir, f))
    .filter((f) => { const src = fs.readFileSync(f, 'utf8'); return paths.some((p) => src.includes(`'${p}'`)); });
}

interface AllowEntry { handler: string; via: string; names: readonly string[]; reason: string; ticket: string }
const BRANCH = (what: string): string => `${what}: the default-topic branch (\`isDefault(topic)\`) and the default-only routes of the same module; a non-default topic reads through the topic-aware readers`;

/** One row per (handler, via). Names listed are the ones allowed; a name that is no longer used, or a new one, fails the test. */
const ALLOWLIST: readonly AllowEntry[] = [
  { handler: 'routes/aligned.ts', via: 'routes/aligned.ts', names: ['readEdgesFileWithVersion', 'readTaxonomyFile'], reason: BRANCH('GET /api/nodes/:id/aligned reads its edges and camp files'), ticket: 't/2569' },
  { handler: 'routes/conflicts.ts', via: 'routes/conflicts.ts', names: ['readAggregatedCruxes', 'readAggregatedCruxesWithVersion', 'readConflictClustersWithVersion', 'readPolicyRegistry', 'writeAggregatedCruxes'], reason: BRANCH('the conflicts, aggregated cruxes and policy registry routes (the cruxes writer is a default-only route)'), ticket: 't/2170' },
  { handler: 'routes/edges.ts', via: 'routes/edges.ts', names: ['buildPolicySourceIndex', 'isDataAvailable', 'readEdgesFileWithVersion', 'readEdgesForSaveBaseline', 'readLineageCategories', 'readLineageEnrichments', 'writeEdgesFile'], reason: BRANCH('the edges routes (the edge save, status and swap writers and the save baseline are default-only routes)'), ticket: 't/2170' },
  { handler: 'routes/entity.ts', via: 'routes/entity.ts', names: ['getEntityRegistryStatus', 'readEntityRegistry'], reason: BRANCH('GET /api/entity/:ref reads the entity registry'), ticket: 't/2170' },
  { handler: 'routes/entity.ts', via: 'routes/entityReaders.ts', names: ['loadDictionary', 'readEntityRegistry', 'readPolicyRegistry', 'readTaxonomyFile'], reason: 'the default-topic adapter of the entity readers: entityReaders.ts picks the default or the topic-aware reader per request topic', ticket: 't/2170' },
  { handler: 'routes/organizations.ts', via: 'organizations.ts', names: ['getOrganizationsReadStatus', 'readOrganizationEdges', 'readOrganizations'], reason: 'the helper behind the default-topic branch of the organizations routes; a non-default topic reads through readOrganizationsFor', ticket: 't/2170' },
  { handler: 'routes/taxonomy.ts', via: 'routes/corpusAssemblyCache.ts', names: ['loadSyntheticEmbeddings', 'readTaxonomyFile'], reason: 'the corpus assembly cache of the default topic, keyed per topic by its caller (t/2170 B2); another topic uses the topic-aware corpus readers', ticket: 't/2170' },
  { handler: 'routes/mentions.ts', via: 'routes/mentions.ts', names: ['readContainerMentions'], reason: BRANCH('GET /api/container-mentions/:containerId'), ticket: 't/2170' },
  { handler: 'routes/organizations.ts', via: 'routes/organizations.ts', names: ['getOrganizationsReadStatus'], reason: BRANCH('the organizations routes read-status check'), ticket: 't/2170' },
  { handler: 'routes/sources.ts', via: 'routes/sources.ts', names: ['discoverSources', 'getSourcesDir', 'getTaxonomyDir', 'loadDictionary', 'loadSnapshot', 'loadSourceCard', 'loadSummary', 'readSourceDocumentPdf', 'resolveSourceDocument'], reason: BRANCH('the sources routes (summaries, snapshots, source card, source documents and their file, the dictionary; source discovery is a default-only route)'), ticket: 't/2170' },
  { handler: 'routes/taxonomy.ts', via: 'routes/taxonomy.ts', names: ['loadSyntheticCorpus', 'loadSyntheticEmbeddings', 'readTaxonomyFile', 'readTaxonomyFileRawWithVersion', 'readTaxonomyFileWithVersion', 'writeTaxonomyFile'], reason: BRANCH('the taxonomy routes (camp files, synthetic corpus and embeddings; the camp save is a default-only route)'), ticket: 't/2170' },
];

const allowed = (f: Finding): boolean => ALLOWLIST.some((e) => e.handler === f.handler && e.via === f.via && e.names.includes(f.name));

describe('the default-topic-only reader guard (t/2899)', () => {
  it('every allowlist entry carries a reason and a ticket', () => {
    for (const e of ALLOWLIST) {
      expect(e.reason.length, `${e.handler}: reason`).toBeGreaterThan(20);
      expect(e.ticket, `${e.handler}: ticket`).toMatch(/^t\/\d+$/);
      expect(e.names.length).toBeGreaterThan(0);
    }
  });

  it('no handler module that serves a `topic` route imports a default-topic-only reader that is not on the allowlist, directly or one helper deep', () => {
    const modules = topicHandlerModules();
    expect(modules.length, 'the topic handler modules were found').toBeGreaterThan(5);
    const bad = modules.flatMap(findingsOf).filter((f) => !allowed(f));
    expect(bad, 'a topic route handler imports a process-wide reader (storage/defaultTopicOnlyReaders.ts): read the request topic through the topic-aware reader, or add an allowlist row (Security reviews it)').toEqual([]);
  });

  it('a prefix rule never gives the `topic` class, so scanning the exact rows finds every handler module (Security t/2899)', () => {
    for (const prefix of ROUTE_CLASS_PREFIXES) {
      expect(classifyRoute('NO-SUCH-METHOD', prefix), prefix).toBe('default-only');
      expect(classifyRoute('NO-SUCH-METHOD', `${prefix}/x`), prefix).toBe('default-only');
    }
  });

  it('no allowlist entry is stale: each listed name is still used by its module', () => {
    const all = topicHandlerModules().flatMap(findingsOf);
    const stale = ALLOWLIST.flatMap((e) => e.names.filter((n) => !all.some((f) => f.handler === e.handler && f.via === e.via && f.name === n)).map((n) => `${e.handler} via ${e.via}: ${n}`));
    expect(stale, 'remove the name from the allowlist (a module was converted)').toEqual([]);
  });

  it('every listed name is a real export of fileIO (the list cannot drift from the code)', async () => {
    const fileIO = await import('../storage/fileIO.js') as Record<string, unknown>;
    expect(DEFAULT_TOPIC_ONLY_READERS.filter((n) => !(n in fileIO))).toEqual([]);
    expect(new Set(DEFAULT_TOPIC_ONLY_READERS).size).toBe(DEFAULT_TOPIC_ONLY_READERS.length);
  });

  describe('the scanner', () => {
    it('finds a named import, an aliased one, a type-prefixed one and a namespace use; ignores names that are not on the list', () => {
      expect(defaultOnlyNamesUsed(`import { readTaxonomyFile, getBackend } from '../storage/fileIO.js';`)).toEqual(['readTaxonomyFile']);
      expect(defaultOnlyNamesUsed(`import { loadSummary as ls, type resolveSourceDocument } from '../storage/fileIO.js';`)).toEqual(['loadSummary', 'resolveSourceDocument']);
      expect(defaultOnlyNamesUsed(`import * as io from '../storage/fileIO.js';\nconst a = await io.getTaxonomyDir(); const b = io.getBackend(); notio.readTaxonomyFile();`)).toEqual(['getTaxonomyDir']);
      expect(defaultOnlyNamesUsed(`import { readTaxonomyFile } from '../storage/topicPackReaders.js';`)).toEqual([]);
    });

    it('says what it does not see: a destructured namespace and a dynamic import are not found (documented in the header)', () => {
      expect(defaultOnlyNamesUsed(`import * as io from '../storage/fileIO.js';\nconst { getTaxonomyDir } = io;`)).toEqual([]);
      expect(defaultOnlyNamesUsed(`const m = await import('../storage/fileIO.js'); m.getTaxonomyDir();`)).toEqual([]);
    });

    it('follows a handler\'s relative imports one level and never counts fileIO itself as a helper', () => {
      const handler = path.join(serverDir, 'routes', 'sources.ts');
      const helpers = helperFiles(handler, fs.readFileSync(handler, 'utf8'));
      expect(helpers.length).toBeGreaterThan(0);
      expect(helpers.some((h) => h.endsWith(`${path.sep}fileIO.ts`))).toBe(false);
    });
  });
});
