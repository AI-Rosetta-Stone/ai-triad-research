// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1733 (Security, t/1732#2): the Security-tab report steps in container.yml and base-image.yml now
// run with ignore-unfixed, so an unfixed CVE no longer opens an alert. To keep nothing invisible
// (t/2006), each workflow also writes the FULL Trivy report (unfixed included) as an artifact and prints
// this summary: how many findings the image has, how many have a fix, how many do not.
//
//   node trivy-report-summary.mjs <trivy-json> <image-label>   -> Markdown on stdout
//
// Exit 1 (with a ::warning::WARN:) when the report can't be read: the caller marks the step
// continue-on-error, so a reporting fault is visible without blocking a build.
//
// "Unfixed" = a finding with no FixedVersion, the same test `--ignore-unfixed` applies.
// Pure core: summarizeTrivyReport, summaryMarkdown. Impure shim: the CLI below.

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

/** PURE. Counts over a Trivy JSON report. Throws on a report it can't read. */
export function summarizeTrivyReport(report) {
  if (!report || typeof report !== 'object' || !('SchemaVersion' in report)) throw new Error('not a Trivy JSON report (no SchemaVersion)');
  const results = report.Results ?? [];
  if (!Array.isArray(results)) throw new Error('Results is not an array');
  const all = results.flatMap((r) => r.Vulnerabilities ?? []);
  const isFixed = (v) => typeof v.FixedVersion === 'string' && v.FixedVersion.trim() !== '';
  const ids = (list) => new Set(list.map((v) => v.VulnerabilityID)).size;
  const fixed = all.filter(isFixed);
  const unfixed = all.filter((v) => !isFixed(v));
  const unfixedBySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const v of unfixed) {
    const s = SEVERITIES.includes(v.Severity) ? v.Severity : 'UNKNOWN';
    unfixedBySeverity[s] += 1;
  }
  return {
    findings: all.length,
    fixable: fixed.length,
    unfixed: unfixed.length,
    distinctCves: { all: ids(all), fixable: ids(fixed), unfixed: ids(unfixed) },
    unfixedBySeverity,
  };
}

/** PURE. The job-summary Markdown for one image. */
export function summaryMarkdown({ label, summary }) {
  const s = summary;
  const sev = SEVERITIES.filter((k) => s.unfixedBySeverity[k] > 0).map((k) => `${k} ${s.unfixedBySeverity[k]}`).join(', ') || 'none';
  return [
    `### Trivy full report: ${label}`,
    '',
    '| | findings | distinct CVEs |',
    '|---|---:|---:|',
    `| all | ${s.findings} | ${s.distinctCves.all} |`,
    `| with a fix (shown on the Security tab, gated at HIGH/CRITICAL) | ${s.fixable} | ${s.distinctCves.fixable} |`,
    `| **unfixed** (not on the Security tab) | ${s.unfixed} | ${s.distinctCves.unfixed} |`,
    '',
    `Unfixed by severity: ${sev}.`,
    'The full report, unfixed included and `.trivyignore` not applied, is the `trivy-full-report-*` artifact on this run (kept 30 days).',
    '',
  ].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [file, label] = process.argv.slice(2);
  if (!file || !label) {
    console.error('usage: trivy-report-summary.mjs <trivy-json> <image-label>');
    process.exit(2);
  }
  try {
    const summary = summarizeTrivyReport(JSON.parse(fs.readFileSync(file, 'utf8')));
    process.stdout.write(summaryMarkdown({ label, summary }));
  } catch (err) {
    console.log(`::warning::WARN: trivy-report-summary: no unfixed count for ${label}: ${err.message}`);
    process.exit(1);
  }
}
