// t/2818 (decision t/2803#3): this file reads the real dictionary in the AI data repository, so it is a *.aipack.test.ts: the platform run excludes it, the compatibility run
// includes only it, and an absent data root is a skip, or a failure under AI_TRIAD_REQUIRE_DATA=1 (lib/test-support/aiPackData.ts).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { describeAiPack, findAiData } from '../../test-support/aiPackData';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { lintNodes, lintText } from '../lint';
import { CAMP_FILES, LINT_OPTS, loadDictionary, loadTaxonomyNodes, readBaseline, reportCampCount, reportDictionaryRules, reportUnknownNodeIds } from './vocabularyBaseline';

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

// These need no AI data: they write their own small files.
describe('vocabulary baseline: what warns and what fails', () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function tempDir(files: Record<string, unknown>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-'));
    made.push(dir);
    for (const [name, body] of Object.entries(files)) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
    }
    return dir;
  }

  const dictionary = {
    'dictionary/schema/version.json': { schema_version: '1.0.0' },
    'dictionary/standardized/a.json': { $schema_version: '1.0.0', canonical_form: 'safety_alignment', display_form: 'safety (alignment)' },
    'dictionary/colloquial/safety.json': { $schema_version: '1.0.0', colloquial_term: 'safety', status: 'do_not_use_bare', resolves_to: [] },
  };
  const camp = { 'accelerationist.json': { nodes: [{ id: 'acc-beliefs-001', description: 'Safety slows progress.' }] } };
  const dirsOf = (files: Record<string, unknown>): [string, string] => {
    const dir = tempDir(files);
    return [dir, path.join(dir, 'dictionary')];
  };

  it('warns, in the log and as a GitHub annotation, when a count differs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    for (const baseline of [0, 5]) {
      expect(reportCampCount(...dirsOf({ ...dictionary, ...camp }), 'accelerationist.json', baseline)).toBe(1);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain('1 bare-term violation(s) in accelerationist.json, baseline 0');
    expect(warn.mock.calls[0][0]).toContain('acc-beliefs-001');
    expect(log.mock.calls[0][0]).toMatch(/^::warning title=.*::1 bare-term.*%0A.*acc-beliefs-001[^\n]*$/);
  });

  it('does not warn when the count equals the baseline', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(reportCampCount(...dirsOf({ ...dictionary, ...camp }), 'accelerationist.json', 1)).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  const term = (canonical: string, extra: Record<string, unknown> = {}) =>
    ({ $schema_version: '1.0.0', canonical_form: canonical, display_form: canonical, used_by_nodes: [], coinage_status: 'proposed', ...extra });
  const allCamps = Object.fromEntries([...CAMP_FILES, 'situations.json'].map((file, i) => [file, { nodes: [{ id: `n-${i}` }] }]));

  it('still catches each kind of broken dictionary rule, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = {
      'dictionary/schema/version.json': { schema_version: '1.0.0' },
      'dictionary/standardized/a.json': term('a', { display_form: 'same' }),
      'dictionary/standardized/b.json': term('b', { display_form: 'same', coinage_status: 'accepted' }),
      'dictionary/colloquial/safety.json': { $schema_version: '1.0.0', colloquial_term: 'safety', status: 'do_not_use_bare', resolves_to: [{ standardized_term: 'absent' }] },
    };
    const found = reportDictionaryRules(path.join(tempDir(broken), 'dictionary'));
    expect([...new Set(found.map(v => v.constraint_id))].sort()).toEqual([1, 3, 7]);
    expect(warn.mock.calls[0][0]).toContain('3 dictionary rule violation(s)');
    // Rule 8, the schema version, is refused while the entry is read, so it fails like any other unreadable entry.
    const oldSchema = { ...dictionary, 'dictionary/standardized/a.json': term('a', { $schema_version: '0.9.0' }) };
    expect(() => reportDictionaryRules(path.join(tempDir(oldSchema), 'dictionary'))).toThrow();
  });

  it('still catches a used_by_nodes id that names no node, and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const files = { ...dictionary, ...allCamps, 'dictionary/standardized/a.json': term('a', { used_by_nodes: ['n-0', 'n-3', 'gone'] }) };
    expect(reportUnknownNodeIds(...dirsOf(files)).map(v => v.violation_text)).toEqual(['gone']);
    expect(warn.mock.calls[0][0]).toContain('gone');
    const { 'situations.json': _situations, ...noSituations } = files;
    expect(() => reportUnknownNodeIds(...dirsOf(noSituations))).toThrow();
  });

  it('fails when the data cannot be read', () => {
    for (const files of [{}, { 'accelerationist.json': '{' }, { 'accelerationist.json': { nodes: [] } }]) {
      expect(() => reportCampCount(...dirsOf({ ...dictionary, ...files }), 'accelerationist.json', 1)).toThrow();
    }
  });

  it('fails when the dictionary cannot be read', () => {
    const { 'dictionary/colloquial/safety.json': _colloquial, ...noColloquial } = dictionary;
    for (const files of [{}, noColloquial, { ...dictionary, 'dictionary/colloquial/safety.json': '{' }]) {
      const dir = path.join(tempDir(files), 'dictionary');
      expect(() => loadDictionary(dir)).toThrow();
    }
  });

  it('fails when the baseline cannot be read, or does not name exactly the three camp files', () => {
    const three = { 'accelerationist.json': 1, 'safetyist.json': 2, 'skeptic.json': 3 };
    const read = (body: unknown) => readBaseline(path.join(tempDir({ 'b.json': body }), 'b.json'));
    expect(read(three)).toEqual(three);
    for (const body of ['{', { 'accelerationist.json': 1 }, { ...three, 'situations.json': 4 }, { ...three, 'skeptic.json': '3' }]) {
      expect(() => read(body)).toThrow();
    }
    expect(() => readBaseline(path.join(tempDir({}), 'absent.json'))).toThrow();
  });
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
