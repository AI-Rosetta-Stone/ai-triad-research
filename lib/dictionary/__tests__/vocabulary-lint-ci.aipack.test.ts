// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1 (lib/test-support/aiPackData.ts).

import { it, expect } from 'vitest';
import { describeAiPack, findAiData } from '../../test-support/aiPackData';
import fs from 'fs';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { lintNodes, lintText } from '../lint';
import { CAMP_FILES, LINT_OPTS, loadTaxonomyNodes, readBaseline, reportCampCount, reportDictionaryRules, reportUnknownNodeIds } from './vocabularyBaseline';

const dataRoot = findAiData().root;
const dictionaryDir = path.join(dataRoot, 'dictionary');
const taxonomyDir = path.join(dataRoot, 'taxonomy', 'Origin');
const summariesDir = path.join(dataRoot, 'summaries');

// These two warn on a broken rule (t/3842#5); they fail only when the data cannot be read.
describeAiPack('vocabulary lint: dictionary consistency', () => {
  it('reports internal violations (constraints 1,3,7,8)', () => {
    expect(reportDictionaryRules(dictionaryDir)).toBeInstanceOf(Array);
  });

  it('reports used_by_nodes ids that name no taxonomy node', () => {
    expect(reportUnknownNodeIds(taxonomyDir, dictionaryDir)).toBeInstanceOf(Array);
  });
});

describeAiPack('vocabulary lint: camp bare-term counts against the baseline', () => {
  // A different count is a WARN, not a failure (t/3842#4). The numbers stay as Documentation measured them (t/2822#8, ai-triad-data 39ef2f28), so the drift stays visible.
  for (const file of CAMP_FILES) {
    it(`reports the bare-term count of ${file}`, () => {
      const baseline = readBaseline(path.join(__dirname, 'vocabulary-baseline.json'));
      expect(reportCampCount(taxonomyDir, dictionaryDir, file, baseline[file])).toBeGreaterThanOrEqual(0);
    });
  }
});

describeAiPack('vocabulary lint: taxonomy nodes (informational)', () => {
  it('situations.json bare-term count (not yet reprocessed)', () => {
    const filePath = path.join(taxonomyDir, 'situations.json');
    if (!fs.existsSync(filePath)) return;
    const loader = new DictionaryLoader(dictionaryDir);
    const nodes = loadTaxonomyNodes(filePath);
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
