// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3106: the code's copy of the AI wording that is not in the PowerShell fallback, in the wording file's shapes. Most of it is in constants that
// are not exported, so it is read from the source text: the named declaration's initializer is transpiled and evaluated. Test support only; it goes
// with the code's copy (t/2767, slice B3).

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ActionableError } from '../debate/errors.js';
import { BUILTIN_AI_MANIFEST } from '../topic/builtinAi.js';

const unreadable = (problem: string): ActionableError => new ActionableError({
  goal: 'Read the code\'s copy of the AI wording',
  problem,
  location: 'lib/test-support/codeSlots.ts',
  nextSteps: ['The code\'s copy moved or changed shape; update this reader.'],
});

/** The value of the first `const <name> =` in the file, evaluated with `scope` in reach. */
function constantOf(file: string, name: string, scope: Record<string, unknown> = {}): unknown {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), ts.ScriptTarget.Latest, true);
  let initializer: string | undefined;
  const visit = (node: ts.Node): void => {
    if (initializer !== undefined) return;
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && node.initializer) initializer = node.initializer.getText(source);
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (initializer === undefined) throw unreadable(`no const ${name} in ${file}`);
  const js = ts.transpileModule(`const value = (${initializer});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(scope), `${js}\nreturn value;`)(...Object.values(scope));
}

/** `- "term" — definition (not "avoid")`, one term a line; the `not` part is optional. */
function vocabularyTerms(block: string): unknown[] {
  return block.split('\n').filter((line) => line.startsWith('- ')).map((line) => {
    const parts = /^- "(.*?(?:" \/ ".*?)?)" — (.*?)(?: \(not "(.*)"\))?$/.exec(line);
    if (!parts) throw unreadable(`unreadable vocabulary line: ${line.slice(0, 80)}`);
    return { term: parts[1], definition: parts[2], ...(parts[3] !== undefined && { avoid: parts[3] }) };
  });
}

/** `Topic: "…"` and then its analysis, a blank line between examples. */
function cruxTopics(block: string): unknown[] {
  return block.split(/\n\n(?=Topic: ")/).map((example) => {
    const parts = /^Topic: "(.*)"\n([\s\S]*)$/.exec(example);
    if (!parts) throw unreadable(`unreadable crux example: ${example.slice(0, 80)}`);
    return { topic: parts[1], analysis: parts[2] };
  });
}

export function builtinAiCodeSlots(repo: string): Record<string, unknown> {
  const at = (...parts: string[]): string => path.join(repo, 'lib', ...parts);
  const extraction = at('debate', 'argumentNetwork', 'prompts.ts');
  const crux = at('debate', 'prompts', 'topic-crux.ts');
  const vocabulary = constantOf(extraction, 'DOMAIN_VOCABULARY') as string;
  const wording = constantOf(extraction, 'AI_EXTRACTION_WORDING', { DOMAIN_VOCABULARY: vocabulary }) as Record<string, string>;
  const camps = BUILTIN_AI_MANIFEST.camps.map((c) => c.key);
  const profiles = JSON.parse(fs.readFileSync(at('electron-shared', 'perspectiveProfiles', 'profiles.json'), 'utf8')) as { profiles: unknown };
  return {
    domainVocabulary: vocabularyTerms(vocabulary),
    claimAttributionExamples: (['beliefs', 'desires', 'intentions'] as const).map((bdiCategory, i) => ({
      campKey: camps[i], bdiCategory, text: wording[bdiCategory.slice(0, -1)],
    })),
    reframingMetaphors: constantOf(at('debate', 'prompts', 'turn.ts'), 'REFRAMING_METAPHORS'),
    cruxExamples: cruxTopics(constantOf(crux, 'AI_SCOPE_EXAMPLES') as string),
    topicStructureExamples: constantOf(crux, 'AI_STRUCTURE_EXAMPLES'),
    audienceDeltas: constantOf(at('debate', 'prompts', 'moderator.ts'), 'NEWS_REPORT_AUDIENCE_DELTAS'),
    reflectionDescriptionExample: constantOf(at('debate', 'prompts', 'reflection.ts'), 'codeText', { campKey: (_: unknown, i: number) => camps[i], camps: undefined }),
    steelmanVocabulary: constantOf(at('debate', 'harvestUtils.ts'), 'AI_STEELMAN_VOCABULARY'),
    perspectiveProfiles: profiles.profiles,
  };
}
