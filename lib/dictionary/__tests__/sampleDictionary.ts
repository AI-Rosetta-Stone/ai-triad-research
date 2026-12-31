// A small dictionary written to a temporary folder, for the tests of the dictionary and translation code (t/3844): they need terms to work on, not the AI data's terms.

import fs from 'fs';
import os from 'os';
import path from 'path';

const SENSES: Record<string, Array<[canonical: string, display: string, phrase: string]>> = {
  alignment: [['safety_alignment', 'alignment (safety)', 'inner alignment'], ['commercial_alignment', 'alignment (commercial)', 'product alignment'], ['alignment_compliance', 'alignment (compliance)', 'policy alignment']],
  risk: [['risk_existential', 'risk (existential)', 'existential risk'], ['risk_operational', 'risk (operational)', 'deployment risk']],
  governance: [['governance_state', 'governance (state)', 'public regulation'], ['governance_corporate', 'governance (corporate)', 'board oversight']],
  safety: [['safety_technical', 'safety (technical)', 'safety research']],
};

/** Writes the sample and returns its folder. The caller removes the parent folder when done. */
export function writeSampleDictionary(): string {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sample-dictionary-')), 'dictionary');
  const write = (file: string, body: unknown) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), JSON.stringify(body));
  };
  write('schema/version.json', { schema_version: '1.0.0', created_at: '2026-01-01', updated_at: '2026-01-01' });
  const embeddings: Record<string, { hash: string; embedding: number[] }> = {};
  for (const [colloquial, senses] of Object.entries(SENSES)) {
    write(`colloquial/${colloquial}.json`, {
      $schema_version: '1.0.0', colloquial_term: colloquial, status: 'do_not_use_bare', translation_required: true,
      resolves_to: senses.map(([standardized_term]) => ({ standardized_term, when: `${standardized_term} is meant` })),
    });
    for (const [canonical, display, phrase] of senses) {
      write(`standardized/${canonical}.json`, {
        $schema_version: '1.0.0', canonical_form: canonical, display_form: display, definition: `The sense ${display}.`, characteristic_phrases: [phrase],
        used_by_nodes: [], translates_from_colloquial: [colloquial], primary_camp_origin: 'safetyist', coinage_status: 'accepted', coinage_log_ref: 'log-entry-1',
      });
      embeddings[canonical] = { hash: canonical, embedding: [1, 0, 0] };
    }
  }
  write('sense_embeddings.json', { $schema_version: '1.0.0', model: 'sample', dimensions: 3, entries: embeddings });
  return dir;
}
