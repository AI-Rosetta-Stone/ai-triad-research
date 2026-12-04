// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1133 (P0-4): builds the synthetic repo of the spec's Validation section: scripted history, answers known by construction.
// Five areas, each its own directory so the answers do not interact:
//   concat    two unrelated modules concatenated in one 880-line file          -> must be nominated as a split at the join
//   family    one cohesive module spread across 4 siblings that always change  -> must be flagged as a bad split
//   clusters  strong call clusters, but every ticket edits every function      -> must NOT be nominated (no history separation)
//   history   tickets edit disjoint halves, but the calls form one dense ring  -> must NOT be nominated (no structural seam)
//   cohesive  one dense file edited as a whole                                 -> no_action
//   klass     ONE class (one top-level declaration), two disjoint method clusters -> must be nominated as a split (Class.method symbols)
// plus src/broken/bad.ts, which does not parse (the collect stage must WARN and go on).
// Commit dates are fixed, so the same script yields the same shas on every run. Day 0 is START; the newest commit is day 180 (= `until`),
// so days 1..119 are the 120-day fit side and days 121..180 the held-out side.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const START = Date.UTC(2026, 5, 4, 12);
const at = (day, hour) => new Date(START + day * 86400000 + hour * 3600000).toISOString();
const filler = (n) => Array.from({ length: n }, (_, i) => `  const v${i} = ${i};`).join('\n');

/** A file model: header + functions. render() is pure; edits change a marker line inside a function (a one-line hunk in that function). */
function fileModel(header, fns) { return { header, fns, markers: new Map(fns.map((f) => [f.name, 0])) }; }
function render(m) {
  if (m.cls) return renderClass(m);
  const body = m.fns.map((f) => `export function ${f.name}(input: number): number {\n  const marker = ${m.markers.get(f.name)};\n${filler(f.fill)}\n  return input + marker${f.calls.map((c) => ` + ${c}(input)`).join('')};\n}\n`);
  return `${m.header}${body.join('\n')}`;
}
// One class, two disjoint method clusters (t/1133 review B3): the file has ONE top-level declaration, so only Class.method symbols can split it.
const classModel = (names) => {
  const [a1, a2, a3, a4, b1, b2, b3, b4] = names;
  const m = fileModel('', [
    { name: a1, calls: [a2, a3], fill: 105 }, { name: a2, calls: [a3, a4], fill: 105 }, { name: a3, calls: [a4], fill: 105 }, { name: a4, calls: [], fill: 105 },
    { name: b1, calls: [b2, b3], fill: 105 }, { name: b2, calls: [b3, b4], fill: 105 }, { name: b3, calls: [b4], fill: 105 }, { name: b4, calls: [], fill: 105 },
  ]);
  m.cls = 'Service';
  return m;
};
function renderClass(m) {
  const body = m.fns.map((f) => `  ${f.name}(input: number): number {\n    const marker = ${m.markers.get(f.name)};\n${filler(f.fill)}\n    return input + marker${f.calls.map((c) => ` + this.${c}(input)`).join('')};\n  }`);
  return `export class ${m.cls} {\n  readonly label = 'service';\n\n${body.join('\n\n')}\n}\n`;
}
const two = (_prefix, names) => {
  const [a1, a2, a3, a4, b1, b2, b3, b4] = names;
  return fileModel('', [
    { name: a1, calls: [a2, a3], fill: 105 }, { name: a2, calls: [a3, a4], fill: 105 }, { name: a3, calls: [a4], fill: 105 }, { name: a4, calls: [], fill: 105 },
    { name: b1, calls: [b2, b3], fill: 105 }, { name: b2, calls: [b3, b4], fill: 105 }, { name: b3, calls: [b4], fill: 105 }, { name: b4, calls: [], fill: 105 },
  ].map((f) => f));
};
const ring = (names) => fileModel('', names.map((name, i) => ({ name, calls: [1, 2, 3].map((k) => names[(i + k) % names.length]), fill: 105 })));

export const NAMES = {
  concat: ['alphaOne', 'alphaTwo', 'alphaThree', 'alphaFour', 'betaOne', 'betaTwo', 'betaThree', 'betaFour'],
  clusters: ['gammaOne', 'gammaTwo', 'gammaThree', 'gammaFour', 'deltaOne', 'deltaTwo', 'deltaThree', 'deltaFour'],
  history: ['hOne', 'hTwo', 'hThree', 'hFour', 'hFive', 'hSix', 'hSeven', 'hEight'],
  klass: ['kAlphaOne', 'kAlphaTwo', 'kAlphaThree', 'kAlphaFour', 'kBetaOne', 'kBetaTwo', 'kBetaThree', 'kBetaFour'],
  cohesive: ['cOne', 'cTwo', 'cThree', 'cFour', 'cFive', 'cSix', 'cSeven', 'cEight'],
};

function git(dir, args, env = {}) {
  return execFileSync('git', ['-c', 'user.name=Fixture Dev', '-c', 'user.email=dev@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Builds the repo in `dir` (must exist and be empty). Returns { files (path -> model), paths }. */
export function buildSyntheticRepo(dir) {
  const files = new Map();
  files.set('src/concat/module.ts', two('concat', NAMES.concat));
  files.set('src/clusters/module.ts', two('clusters', NAMES.clusters));
  files.set('src/history/module.ts', ring(NAMES.history));
  files.set('src/klass/service.ts', classModel(NAMES.klass));
  files.set('src/cohesive/module.ts', ring(NAMES.cohesive));
  const fam = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a']];
  for (const [f, next] of fam) {
    files.set(`src/family/${f}.ts`, fileModel(`import { ${next}One } from './index';\n\n`, [
      { name: `${f}One`, calls: [`${next}One`], fill: 12 }, { name: `${f}Two`, calls: [], fill: 12 },
    ]));
  }
  const rawFiles = new Map([
    ['src/family/index.ts', "export * from './a';\nexport * from './b';\nexport * from './c';\nexport * from './d';\n"],
    ['src/concat/module.test.ts', `import { alphaOne, betaOne } from './module';\n\n${filler(30)}\nexport const used = [alphaOne, betaOne];\n`],
    ['src/broken/bad.ts', 'export function broken( {\n  return ;;; )\n'],
    ['docs/readme.md', '# fixture\n'],
  ]);
  const content = (p) => (rawFiles.has(p) ? rawFiles.get(p) : render(files.get(p)));
  const allPaths = () => [...files.keys(), ...rawFiles.keys()].sort();
  const write = (p) => { const abs = path.join(dir, p); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content(p)); };

  let counter = 0;
  const edit = (p, names) => { for (const n of names) files.get(p).markers.set(n, ++counter); return [p]; };
  const events = [];
  const spread = (caseIdx, firstTicket, count, dayFrom, dayTo, fn) => {
    for (let k = 0; k < count; k++) events.push({ day: dayFrom + Math.floor((k * (dayTo - dayFrom)) / count), hour: 8 + caseIdx, ticket: firstTicket + k, run: () => fn(k) });
  };
  const all = (c) => NAMES[c];
  // concat: alpha tickets, then beta tickets (disjoint), then a held-out mix
  spread(0, 100, 12, 3, 58, () => edit('src/concat/module.ts', NAMES.concat.slice(0, 4)));
  spread(0, 112, 12, 60, 117, () => edit('src/concat/module.ts', NAMES.concat.slice(4)));
  spread(0, 124, 8, 125, 170, (k) => edit('src/concat/module.ts', k % 2 ? NAMES.concat.slice(4) : NAMES.concat.slice(0, 4)));
  // family: 24 train tickets each touching 2 to 4 siblings
  const subsets = ['ab', 'bc', 'cd', 'da', 'abc', 'bcd', 'cda', 'dab', 'abcd'];
  const famEdit = (k) => { const s = subsets[k % subsets.length]; return s.split('').flatMap((f) => edit(`src/family/${f}.ts`, [`${f}One`])); };
  spread(1, 200, 24, 3, 117, famEdit);
  spread(1, 224, 8, 125, 175, famEdit);
  // clusters and cohesive: every ticket edits every function
  spread(2, 300, 12, 3, 117, () => edit('src/clusters/module.ts', all('clusters')));
  spread(2, 312, 8, 125, 175, () => edit('src/clusters/module.ts', all('clusters')));
  spread(4, 500, 12, 3, 117, () => edit('src/cohesive/module.ts', all('cohesive')));
  spread(4, 512, 8, 125, 179, () => edit('src/cohesive/module.ts', all('cohesive')));
  // history: disjoint halves
  spread(3, 400, 12, 3, 58, () => edit('src/history/module.ts', NAMES.history.slice(0, 4)));
  spread(3, 412, 12, 60, 117, () => edit('src/history/module.ts', NAMES.history.slice(4)));
  spread(3, 424, 8, 125, 170, (k) => edit('src/history/module.ts', k % 2 ? NAMES.history.slice(4) : NAMES.history.slice(0, 4)));
  // klass: alpha methods, then beta methods (disjoint), then a held-out mix
  spread(5, 600, 12, 3, 58, () => edit('src/klass/service.ts', NAMES.klass.slice(0, 4)));
  spread(5, 612, 12, 60, 117, () => edit('src/klass/service.ts', NAMES.klass.slice(4)));
  spread(5, 624, 8, 125, 170, (k) => edit('src/klass/service.ts', k % 2 ? NAMES.klass.slice(4) : NAMES.klass.slice(0, 4)));
  // the newest commit, day 180: it fixes `until`
  events.push({ day: 180, hour: 20, ticket: 599, run: () => edit('src/cohesive/module.ts', all('cohesive')) });
  events.sort((a, b) => a.day - b.day || a.hour - b.hour || a.ticket - b.ticket);

  git(dir, ['init', '-q', '-b', 'main']);
  for (const p of allPaths()) write(p);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'initial import'], { GIT_AUTHOR_DATE: at(-20, 9), GIT_COMMITTER_DATE: at(-20, 9) });
  for (const e of events) {
    const touched = e.run();
    for (const p of touched) write(p);
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', `t/${e.ticket}: change ${touched.join(', ')}`], { GIT_AUTHOR_DATE: at(e.day, e.hour), GIT_COMMITTER_DATE: at(e.day, e.hour) });
  }
  return { files, paths: allPaths() };
}
