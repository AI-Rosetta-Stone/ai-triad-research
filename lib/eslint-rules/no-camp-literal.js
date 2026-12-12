// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// local/no-camp-literal (t/1955, platform separation t/1931, phase 0): COUNTS the places where platform TypeScript names an AI
// camp. The platform separation ends with no camp name in platform code (docs/design/HLD-platform-topic-separation.md); this
// rule measures the distance, and a later gate change (T1, TL gate review, t/1940#3) can turn it into a ratchet.
//
// COUNTING MODE ONLY. The rule reports every site and ships NOWHERE in an ESLint config: no config enables it, so it cannot
// fail a build or add warnings to a lint run. The counts come from generate-camp-literal-baseline.mjs, which uses
// campLiteralKind() below, so the baseline and the rule cannot disagree.
//
// A SITE is one AST node, so a long prompt string that names three camps is one site, not three. Sites are of three kinds:
//   name    a string, template text, regex, JSX text or property key naming a camp: accelerationist, safetyist, skeptic
//           (and their plurals; 'skeptical' is an ordinary word and is not a site), in any case.
//   file    the same names as a per-camp taxonomy file name ('skeptic.json').
//   prefix  an id prefix used as a camp identifier: the string 'acc' / 'saf' / 'skp' (with an optional '-'), a node-id pattern
//           such as 'saf-beliefs' or '(acc|saf|skp)', or a property key or member name acc / saf / skp.
// AST based, so comments are not counted, and a variable called `acc` (a reducer accumulator) is not a camp prefix: only
// property KEYS and MEMBER names are. Import and export source strings are skipped.
//
// Not covered: JSON, Markdown and PowerShell files (this rule reads TypeScript), and a camp named through a variable.

const NAME_RE = /(?<![A-Za-z])(accelerationist|safetyist|skeptic)s?(?![A-Za-z])/i;
const FILE_RE = /(?<![A-Za-z])(accelerationist|safetyist|skeptic)[.]json/i;
const PREFIX_EXACT_RE = /^(acc|saf|skp)-?$/;
const PREFIX_IN_TEXT_RE = /(^|[^A-Za-z0-9])(acc|saf|skp)(-(desires|beliefs|intentions)|[|)])/;
const KEY_NAME_RE = /^(accelerationist|safetyist|skeptic)s?$/i;
const KEY_PREFIX_RE = /^(acc|saf|skp)$/;

/**
 * The kind of camp literal a piece of text is, or null.
 * @param {string} text
 * @returns {'name' | 'file' | 'prefix' | null}
 */
export function classifyText(text) {
  if (FILE_RE.test(text)) return 'file';
  if (NAME_RE.test(text)) return 'name';
  if (PREFIX_EXACT_RE.test(text) || PREFIX_IN_TEXT_RE.test(text)) return 'prefix';
  return null;
}

const KEY_PARENTS = new Set(['Property', 'PropertyDefinition', 'TSPropertySignature', 'MethodDefinition', 'TSMethodSignature', 'TSEnumMember', 'TSAbstractPropertyDefinition']);
const SOURCE_PARENTS = new Set(['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'TSExternalModuleReference', 'TSImportType']);

/** The name an Identifier takes as a property key or a member name, or null when it is anything else (a variable, a parameter, a type name). */
function identifierKeyName(node, parent) {
  if (!parent) return null;
  if (KEY_PARENTS.has(parent.type) && parent.key === node && !parent.computed && !parent.shorthand) return node.name;
  if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return node.name;
  return null;
}

/**
 * The kind of camp literal an AST node is, or null. `parent` is the node's parent (ESLint sets node.parent; the baseline
 * generator walks with its own parent).
 * @param {any} node
 * @param {any} parent
 * @returns {'name' | 'file' | 'prefix' | null}
 */
export function campLiteralKind(node, parent) {
  switch (node.type) {
    case 'Literal': {
      if (parent && SOURCE_PARENTS.has(parent.type)) return null;
      if (typeof node.value === 'string') return classifyText(node.value);
      if (node.regex) return classifyText(node.regex.pattern);
      return null;
    }
    case 'TemplateElement': return classifyText(node.value.cooked ?? node.value.raw);
    case 'JSXText': return classifyText(node.value);
    case 'Identifier': {
      const name = identifierKeyName(node, parent);
      if (name === null) return null;
      if (KEY_NAME_RE.test(name)) return 'name';
      if (KEY_PREFIX_RE.test(name)) return 'prefix';
      return null;
    }
    default: return null;
  }
}

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'Counts AI camp names, camp file names and camp id prefixes in platform code (counting mode only; not enabled in any config)' },
    messages: {
      camp: 'AI camp {{kind}} literal in platform code (platform separation, t/1931). Read it from the topic context once phase 2 lands.',
    },
    schema: [],
  },
  create(context) {
    const check = (/** @type {any} */ node) => {
      const kind = campLiteralKind(node, node.parent);
      if (kind) context.report({ node, messageId: 'camp', data: { kind } });
    };
    return { Literal: check, TemplateElement: check, JSXText: check, Identifier: check };
  },
};
