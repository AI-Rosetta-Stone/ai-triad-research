// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// A throwaway data root with the four registries, for the link-target tests (t/1620).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LinkPaths } from '../addEntry.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ORG_TEMPLATE = {
  id: 'org-001', name: 'Anthropic', short_name: 'Anthropic', type: 'corporate', description: 'An AI safety company.', url: 'https://example.com',
  headquarters: 'San Francisco', founded: 2021, status: 'active', pov_alignment: { skeptic: { tier: 'leans' } }, topic_engagement: {},
  policy_engagement: {}, key_figures: [], external_links: [], source_refs: [], tags: [], created_at: '2026-01-01T00:00:00.000Z',
  last_modified: '2026-01-01T00:00:00.000Z', pov_alignment_derived: {},
};

const NIST = { ...ORG_TEMPLATE, id: 'org-014', name: 'National Institute of Standards and Technology', short_name: 'NIST', type: 'standards_body', description: 'US standards body.' };

const entity = (id: string, name: string, status: string, aliases: string[] = []) => ({
  id, name, aliases, entity_type: 'artifact', dolce_category: 'non-agentive-functional-artifact', description: `${name} description.`,
  external_refs: [], source_refs: [], status, created_at: '2026-01-01T00:00:00.000Z', last_modified: '2026-01-01T00:00:00.000Z',
});

const crlf = (text: string): string => text.replace(/\n/g, '\r\n');
const json = (v: unknown, eol: '\n' | '\r\n' = '\n'): string => (eol === '\n' ? JSON.stringify(v, null, 2) + '\n' : crlf(JSON.stringify(v, null, 2) + '\n'));

export const COINAGE_LOG = [
  '# Coinage Log', '', 'Append-only record of every vocabulary coining decision.', '', '---', '',
  '## 2026-04-28 New provisional terms (t/1422, coined_by someone)', '',
  '- log-entry-069: **old_term** (old term) — provisional, coined_by someone, camp=skeptic. Old. Colloquial: none.', '',
].join('\n');

export interface TestRoot {
  root: string;
  paths: LinkPaths;
  dictionaryDir: string;
  taxonomyDir: string;
  read(file: string): string;
  cleanup(): void;
}

export function makeDataRoot(): TestRoot {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'link-targets-'));
  const taxonomyDir = path.join(root, 'taxonomy', 'Origin');
  const dictionaryDir = path.join(root, 'dictionary');
  for (const d of [taxonomyDir, path.join(dictionaryDir, 'standardized'), path.join(dictionaryDir, 'colloquial'), path.join(dictionaryDir, 'schema')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(taxonomyDir, 'entities.json'), json({
    _schema_version: '1', entity_count: 3, last_modified: '2026-01-01T00:00:00.000Z',
    entities: [entity('ent-001', 'Apollo Project', 'approved', ['Apollo Program']), entity('ent-002', 'Pending Thing', 'proposed'), { ...entity('ent-003', 'Old Name', 'deprecated'), merged_into: 'ent-001' }],
  }));
  fs.writeFileSync(path.join(taxonomyDir, 'organizations.json'), json({ _schema_version: '1', org_count: 2, last_modified: '2026-01-01T00:00:00.000Z', organizations: [ORG_TEMPLATE, NIST] }, '\r\n'));
  fs.writeFileSync(path.join(taxonomyDir, 'lineage_categories.json'), json({ description: 'x', categories: [{ id: 'a', label: 'AI & Machine Learning' }, { id: 'c', label: 'Systems Theory' }], level2_categories: [{ id: 'b', label: 'AI Safety & Alignment', l1_parent: 'a', member_count: 1 }], mapping: { 'AI Alignment research': { l1: 'a', l2: 'b' }, 'Cybernetics': { l1: 'c', l2: 'd' } } }));
  fs.writeFileSync(path.join(dictionaryDir, 'schema', 'version.json'), json({ schema_version: '1.0.0', created_at: '2026-04-27', updated_at: '2026-04-27' }));
  fs.copyFileSync(path.join(here, 'standardized_term.schema.json'), path.join(dictionaryDir, 'schema', 'standardized_term.schema.json'));
  fs.writeFileSync(path.join(dictionaryDir, 'standardized', 'old_term.json'), json({
    $schema_version: '1.0.0', canonical_form: 'old_term', display_form: 'old term', definition: 'An old term.', coined_for_taxonomy: true,
    primary_camp_origin: 'skeptic', rationale_for_coinage: 'r', characteristic_phrases: [], used_by_nodes: [], translates_from_colloquial: [],
    coinage_status: 'provisional', coined_at: '2026-04-28', coined_by: 'someone', coinage_log_ref: 'log-entry-069',
  }));
  fs.writeFileSync(path.join(dictionaryDir, 'colloquial', 'resilience.json'), json({
    $schema_version: '1.0.0', colloquial_term: 'resilience', status: 'do_not_use_bare', translation_required: true, resolves_to: [],
  }));
  fs.writeFileSync(path.join(dictionaryDir, 'coinage_log.md'), COINAGE_LOG);
  const paths: LinkPaths = {
    entitiesFile: path.join(taxonomyDir, 'entities.json'), organizationsFile: path.join(taxonomyDir, 'organizations.json'),
    lineageFile: path.join(taxonomyDir, 'lineage_categories.json'), dictionaryStandardizedDir: path.join(dictionaryDir, 'standardized'),
    coinageLogFile: path.join(dictionaryDir, 'coinage_log.md'), lockFile: path.join(root, '.link-registry.lock'),
  };
  return { root, paths, dictionaryDir, taxonomyDir, read: (f) => fs.readFileSync(f, 'utf-8'), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
