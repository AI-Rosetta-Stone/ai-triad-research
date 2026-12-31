// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment node
// t/3106: from the t/2752 write until phase 3 B removes the code's copy (t/2767, slice B3), the AI topic's personas, intro and wording live twice: in this repository
// and in the AI pack. This REPORTS each difference as a WARN (file and field) and never fails on one: a change in two repositories lands in one of them first.
// It is deleted with the code's copy.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { builtinAiIntroFields } from '../electron-shared/introCopyFor.js';
import { describeAiPack } from '../test-support/aiPackData.js';
import { builtinAiCodeSlots } from '../test-support/codeSlots.js';
import { BUILTIN_AI_MANIFEST } from './builtinAi.js';
import { BUILTIN_AI_CAMP_WORLDVIEW, BUILTIN_AI_DOMAIN_SHORT_NAME } from './builtinAiWording.js';
import { checkWording } from './wording.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

type Json = Record<string, unknown>;

/** The code's copy of each pack file. `partial`: PowerShell could not be run, so only the slots this repository holds in TypeScript are compared. */
interface CodeCopy {
  personas: Record<string, Json>;
  wording: Json;
  intro: Json;
  partial: boolean;
}

const readJson = (file: string): Json => JSON.parse(fs.readFileSync(file, 'utf8')) as Json;

/** Every slot of the PowerShell AI fallback: some live only there (`campBlock`, and t/3142's). */
function powerShellFallback(): Json | undefined {
  const script = path.join(REPO, 'scripts', 'AITriad', 'Private', 'AIWordingFallback.ps1').replaceAll("'", "''");
  const command = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; . '${script}'; Get-AIWordingFallback -EndOfLine "\`n" | ConvertTo-Json -Compress -Depth 10`;
  try {
    return JSON.parse(execFileSync('pwsh', ['-NoProfile', '-Command', command], { encoding: 'utf8', windowsHide: true })) as Json;
  } catch (err) {
    console.warn(`WARN two copies: slots that only the PowerShell fallback holds are not compared; pwsh could not read AIWordingFallback.ps1 (${String(err).slice(0, 200)})`);
    return undefined;
  }
}

function codeCopy(): CodeCopy {
  const personas: Record<string, Json> = {};
  for (const camp of BUILTIN_AI_MANIFEST.camps) {
    for (const file of [camp.persona, ...camp.variants.map((v) => v.persona)]) {
      // `color` is not carried by a pack's persona (t/2752#12).
      const { color: _color, ...rest } = readJson(path.join(REPO, 'lib', 'debate', 'soul-docs', path.posix.basename(file)));
      personas[file] = rest;
    }
  }
  const fallback = powerShellFallback();
  // The chat page's ask line is a literal in its component.
  const chat = fs.readFileSync(path.join(REPO, 'taxonomy-editor', 'src', 'renderer', 'components', 'chat', 'ChatGettingStarted.tsx'), 'utf8');
  const askLine = /["'](Ask anything about AI[^"'\n]*)["']/.exec(chat)?.[1];
  return {
    personas,
    partial: fallback === undefined,
    wording: { wordingFormat: 1, slots: { ...fallback, campWorldview: BUILTIN_AI_CAMP_WORLDVIEW, domainShortName: BUILTIN_AI_DOMAIN_SHORT_NAME, ...builtinAiCodeSlots(REPO) } },
    intro: { introFormat: 1, ...builtinAiIntroFields(), ...(askLine === undefined ? {} : { askLine }) },
  };
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The fields that differ, as dotted paths; a field only one side has is named. */
function differingFields(code: unknown, pack: unknown, at = ''): string[] {
  if (isDeepStrictEqual(code, pack)) return [];
  const both = (isObject(code) && isObject(pack)) || (Array.isArray(code) && Array.isArray(pack));
  if (!both) return [at];
  const a = code as Json;
  const b = pack as Json;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => differingFields(a[k], b[k], at === '' ? k : `${at}.${k}`));
}

/** One line per pack file that differs or is not there. Empty: the two copies are equal. */
function compareCopies(root: string, code: CodeCopy): string[] {
  const manifestFile = path.join(root, 'topic.json');
  const topic = fs.existsSync(manifestFile) ? (readJson(manifestFile).topic as Json | undefined) : undefined;
  const wordingPath = (topic?.framing as Json | undefined)?.examples;
  const introPath = topic?.intro;
  // Without the PowerShell side, a pack slot with no TypeScript copy is not reported as extra: it could not be compared.
  const comparable = (pack: Json): Json => {
    if (!code.partial || !isObject(pack.slots)) return pack;
    const known = code.wording.slots as Json;
    return { ...pack, slots: Object.fromEntries(Object.entries(pack.slots).filter(([id]) => id in known)) };
  };
  const files: [string, string | undefined, Json, (pack: Json) => Json][] = [
    ...Object.entries(code.personas).map(([file, copy]): [string, string, Json, (p: Json) => Json] => [file, file, copy, (p) => p]),
    ['wording file', typeof wordingPath === 'string' ? wordingPath : undefined, code.wording, comparable],
    ['intro file', typeof introPath === 'string' ? introPath : undefined, code.intro, (p) => p],
  ];
  return files.flatMap(([name, file, copy, prepare]) => {
    if (file === undefined || !fs.existsSync(path.join(root, file))) return [`${file ?? name}: not written yet`];
    const fields = differingFields(copy, prepare(readJson(path.join(root, file))));
    return fields.length === 0 ? [] : [`${file}: differs in ${fields.join(', ')}`];
  });
}

const code = codeCopy();

describe('t/3106: the comparison, on a temporary copy of the code', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'two-copies-'));
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  };
  const persona = 'personas/safetyist.soul.json';

  it('reads the ask line from the chat page', () => {
    expect(code.intro.askLine).toBeDefined();
  });

  it('a pack without the files is "not written yet", not equal', () => {
    const report = compareCopies(root, code);
    expect(report).toContain(`${persona}: not written yet`);
    expect(report).toContain('wording file: not written yet');
    expect(report).toContain('intro file: not written yet');
  });

  it('equal files report nothing, and a changed field is named', () => {
    write('topic.json', { topic: { framing: { examples: 'wording/wording.json' }, intro: 'wording/intro.json' } });
    for (const [file, copy] of Object.entries(code.personas)) write(file, copy);
    write('wording/wording.json', code.wording);
    write('wording/intro.json', code.intro);
    expect(compareCopies(root, code)).toEqual([]);

    write(persona, { ...code.personas[persona], personality: 'changed' });
    expect(compareCopies(root, code)).toEqual([`${persona}: differs in personality`]);
  });
});

describe('t/3106: the code\'s copy of the slots PowerShell does not hold (t/3103)', () => {
  it('every slot is read from the code and passes the wording checks', () => {
    const slots = builtinAiCodeSlots(REPO);
    expect(Object.keys(slots)).toHaveLength(9);
    const facts = {
      campKeys: BUILTIN_AI_MANIFEST.camps.map((c) => c.key),
      prefixes: BUILTIN_AI_MANIFEST.camps.map((c) => c.prefix),
      variants: Object.fromEntries(BUILTIN_AI_MANIFEST.camps.map((c) => [c.key, c.variants.map((v) => v.id)])),
    };
    expect(checkWording({ wordingFormat: 1, slots }, facts)).toEqual([]);
  });
});

describeAiPack('t/3106: the AI pack and the code hold the same personas, intro and wording (report only)', (root) => {
  it('warns once per file that differs', () => {
    for (const line of compareCopies(root, code)) process.stderr.write(`WARN two copies: ${line}\n`); // console.warn is hidden without --reporter=verbose
  });
});
