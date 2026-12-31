// What the vocabulary lint says about the real data is a WARN, not a failure (t/3842, TL rulings t/3842#4 and #5, which replace the ratchet of t/2822#3): the job reads the
// data repo's latest commit, a code change cannot fix the data, and the app still works. That covers the camp files' bare-term counts against vocabulary-baseline.json and the
// dictionary's own rules. What cannot be read still fails: the data, the dictionary, or a baseline that does not name exactly the three camp files.

import fs from 'fs';
import path from 'path';
import { DictionaryLoader } from '../loader';
import { lintDictionary, lintNodes } from '../lint';
import type { LintViolation } from '../types';

export const CAMP_FILES = ['accelerationist.json', 'safetyist.json', 'skeptic.json'];

// Labels are short titles where bare terms are intentional — only lint prose fields.
export const LINT_OPTS = { constraints: [4] as number[], skipFields: ['label'] };

export type TaxonomyNode = Parameters<typeof lintNodes>[0][number];

export function readBaseline(file: string): Record<string, number> {
  const baseline = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, number>;
  const names = Object.keys(baseline).sort();
  if (names.join() !== [...CAMP_FILES].sort().join() || !Object.values(baseline).every(Number.isInteger)) {
    throw new Error(`${file} must give one whole number for each of ${CAMP_FILES.join(', ')} and nothing else; it names: ${names.join(', ')}`);
  }
  return baseline;
}

export function loadTaxonomyNodes(file: string): TaxonomyNode[] {
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as { nodes?: TaxonomyNode[] };
  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) throw new Error(`${file} holds no nodes`);
  return raw.nodes;
}

/** A missing term folder reads as empty, which would count no bare terms at all, so an empty dictionary is an error. */
export function loadDictionary(dir: string): DictionaryLoader {
  const loader = new DictionaryLoader(dir);
  if (loader.listStandardized().length === 0 || loader.listColloquial().length === 0) {
    throw new Error(`The dictionary at ${dir} has no standardized terms or no colloquial terms`);
  }
  return loader;
}

// GitHub reads a workflow command from one line, with these three characters escaped.
const annotationText = (text: string): string => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

/** A WARN with up to five examples, in the log and, in CI, as a GitHub warning annotation. */
function warnViolations(title: string, summary: string, violations: LintViolation[]): void {
  const sample = violations.slice(0, 5).map(v => `  ${v.file}: ${v.message}`).join('\n');
  console.warn(`WARN: ${summary}\n${sample}`);
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${title}::${annotationText(`${summary}\n${sample}`)}`);
}

/** Counts one camp file's bare terms and reports them. Returns the count; it never fails on the count itself. */
export function reportCampCount(taxonomyDir: string, dictionaryDir: string, file: string, baseline: number): number {
  const violations = lintNodes(loadTaxonomyNodes(path.join(taxonomyDir, file)), loadDictionary(dictionaryDir), LINT_OPTS);
  const count = violations.length;
  const summary = `${count} bare-term violation(s) in ${file}, baseline ${baseline}`;
  if (count === baseline) console.log(`  ${summary}`);
  else warnViolations('Bare-term count differs from the baseline', `${summary} (${count > baseline ? 'more' : 'fewer'} than the baseline)`, violations);
  return count;
}

/** The dictionary's own rules: unique forms, resolves_to targets and coinage references. */
export function reportDictionaryRules(dictionaryDir: string): LintViolation[] {
  const violations = lintDictionary(loadDictionary(dictionaryDir), undefined, { constraints: [1, 3, 7, 8] });
  if (violations.length > 0) warnViolations('Dictionary rules broken', `${violations.length} dictionary rule violation(s)`, violations);
  return violations;
}

/** Every used_by_nodes id names a node in one of the four taxonomy files, each of which must be readable. */
export function reportUnknownNodeIds(taxonomyDir: string, dictionaryDir: string): LintViolation[] {
  const ids = new Set([...CAMP_FILES, 'situations.json'].flatMap(file => loadTaxonomyNodes(path.join(taxonomyDir, file)).map(node => node.id)));
  const violations = lintDictionary(loadDictionary(dictionaryDir), ids, { constraints: [2] });
  if (violations.length > 0) warnViolations('Dictionary names unknown nodes', `${violations.length} used_by_nodes id(s) that name no taxonomy node`, violations);
  return violations;
}
