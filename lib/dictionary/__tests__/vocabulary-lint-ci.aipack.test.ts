// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1 (lib/test-support/aiPackData.ts).

import { it, expect } from 'vitest';
import { describeAiPack, findAiData } from '../../test-support/aiPackData';
import fs from 'fs';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { lintDictionary, lintNodes, lintText } from '../lint';

const dataRoot = findAiData().root;
const dictionaryDir = path.join(dataRoot, 'dictionary');
const taxonomyDir = path.join(dataRoot, 'taxonomy', 'Origin');
const summariesDir = path.join(dataRoot, 'summaries');

function loadTaxonomyNodes(file: string): Array<{ id: string; label?: string; description?: string; graph_attributes?: { characteristic_language?: string[] } }> {
  const raw = JSON.parse(fs.readFileSync(path.join(taxonomyDir, file), 'utf-8'));
  return raw.nodes ?? [];
}

// Labels are short titles where bare terms are intentional — only lint prose fields.
const LINT_OPTS = { constraints: [4] as number[], skipFields: ['label'] };

describeAiPack('vocabulary lint: dictionary consistency', () => {
  it('dictionary has zero internal violations (constraints 1,3,7,8)', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const violations = lintDictionary(loader, undefined, { constraints: [1, 3, 7, 8] });
    expect(violations).toEqual([]);
  });

  it('all used_by_nodes reference valid taxonomy node IDs', () => {
    const loader = new DictionaryLoader(dictionaryDir);
    const allNodeIds = new Set<string>();
    for (const file of ['accelerationist.json', 'safetyist.json', 'skeptic.json', 'situations.json']) {
      const filePath = path.join(taxonomyDir, file);
      if (!fs.existsSync(filePath)) continue;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      for (const node of raw.nodes ?? []) {
        allNodeIds.add(node.id);
      }
    }
    const violations = lintDictionary(loader, allNodeIds, { constraints: [2] });
    expect(violations).toEqual([]);
  });
});

describeAiPack('vocabulary lint: taxonomy nodes (strict)', () => {
  const povFiles = ['accelerationist.json', 'safetyist.json', 'skeptic.json'];

  // A ratchet (TL ruling t/2822#3, c): each camp file's bare-term count is held to the committed baseline (vocabulary-baseline.json, from the real lint with this exact call,
  // Documentation t/2822#8: 226, 504, 428 against ai-triad-data 39ef2f28). It fails on any rise, and it fails on a fall too, so the baseline is lowered in the same commit
  // and the list only shrinks. Without the label skip the counts are 266, 627 and 517, so the call below is part of the contract.
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'vocabulary-baseline.json'), 'utf-8')) as Record<string, number>;
  it('the baseline names exactly the three camp files', () => {
    expect(Object.keys(baseline).sort()).toEqual([...povFiles].sort());
  });
  for (const file of povFiles) {
    it(`${file.replace('.json', '')} prose fields have no more bare-term violations than the baseline, and not fewer`, () => {
      const filePath = path.join(taxonomyDir, file);
      expect(fs.existsSync(filePath), `${filePath} must exist`).toBe(true);
      const loader = new DictionaryLoader(dictionaryDir);
      const violations = lintNodes(loadTaxonomyNodes(file), loader, LINT_OPTS);
      const sample = violations.slice(0, 5).map(v => `  ${v.file}: ${v.message}`).join('\n');
      if (violations.length > baseline[file]) expect.fail(`${violations.length} bare-term violation(s) in ${file}, baseline ${baseline[file]}: new bare terms were added.\n${sample}`);
      if (violations.length < baseline[file]) expect.fail(`${violations.length} bare-term violation(s) in ${file}, baseline ${baseline[file]}: lower the baseline to ${violations.length} in vocabulary-baseline.json (the list only shrinks).`);
    });
  }
});

describeAiPack('vocabulary lint: taxonomy nodes (informational)', () => {
  it('situations.json bare-term count (not yet reprocessed)', () => {
    const filePath = path.join(taxonomyDir, 'situations.json');
    if (!fs.existsSync(filePath)) return;
    const loader = new DictionaryLoader(dictionaryDir);
    const nodes = loadTaxonomyNodes('situations.json');
    const violations = lintNodes(nodes, loader, LINT_OPTS);
    console.log(`\n  Situations lint: ${nodes.length} nodes, ${violations.length} bare-term violations (informational)`);
    expect(nodes.length).toBeGreaterThan(0);
  });
});

describeAiPack('vocabulary lint: summaries (informational)', () => {
  it('reports bare-term count across summaries', () => {
    if (!fs.existsSync(summariesDir)) return;
    const loader = new DictionaryLoader(dictionaryDir);

    const summaryFiles = fs.readdirSync(summariesDir).filter(f => f.endsWith('.json'));

    let totalViolations = 0;
    let filesScanned = 0;
    let filesWithViolations = 0;

    for (const file of summaryFiles) {
      const filePath = path.join(summariesDir, file);

      try {
        const summary = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (!summary.pov_summaries) continue;
        filesScanned++;

        let fileViolations = 0;

        for (const camp of ['accelerationist', 'safetyist', 'skeptic']) {
          const campData = summary.pov_summaries?.[camp];
          if (!campData?.key_points) continue;
          for (const kp of campData.key_points) {
            if (kp.point) {
              const v = lintText(kp.point, loader, { file: `${file}/${camp}`, constraints: [4] });
              fileViolations += v.length;
            }
          }
        }

        if (fileViolations > 0) {
          filesWithViolations++;
          totalViolations += fileViolations;
        }
      } catch { /* skip malformed */ }
    }

    console.log(`\n  Summary lint: ${filesScanned} files scanned, ${filesWithViolations} with bare terms, ${totalViolations} total violations`);
    // Informational only — does not fail. Turn into strict check after reprocessing.
    expect(filesScanned).toBeGreaterThan(0);
  });
});
