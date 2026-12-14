// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The camp-dependent checks of the three taxonomy JSON schemas, done against a topic's manifest instead of an enum in the schema
 * (t/1968, phase 2 schema slice; HLD-platform-topic-separation "Schemas").
 *
 * `taxonomy/schemas/*.schema.json` used to hard-code the three AI camps in four places: the `pov` enum of a POV taxonomy file, the
 * node id pattern, the `interpretations` keys of a situation, and the `source_pov` enum of a conflict's QBAF graph. A schema file
 * cannot read a manifest, so those places become plain patterns and these functions check the same facts against the context.
 * For the AI pack each check rejects everything the old schema rejected (documentCheck.test.ts pins that against the old schema).
 *
 * PURE and browser-safe: no I/O, no module state, and no import beyond a type. Each function returns a list of problems, empty when
 * the document is fine; a malformed document gets a problem instead of a throw, and a document of the wrong overall shape is left to
 * the schema (these checks only look at the camp-dependent places they know).
 */

/** The part of a TopicContext these checks read: declared camp keys and the node id pattern. */
// A local structural type, not an import of TopicContext: this file is protected (a gate reads it), so it loads nothing else (t/543, t/2132#13).
export interface CampSource {
  readonly campKeys: readonly string[];
  readonly nodeIdPattern: RegExp;
}

export interface TopicDocProblem {
  /** A JSON pointer into the document, as ajv writes `instancePath` ('/nodes/3/id'). */
  path: string;
  message: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A POV taxonomy file: `pov` names one of the topic's camps, and every node id is a camp node id of the topic. */
export function checkPovTaxonomyDocument(topic: CampSource, doc: unknown): TopicDocProblem[] {
  if (!isRecord(doc)) return [];
  const problems: TopicDocProblem[] = [];
  if (typeof doc.pov === 'string' && !topic.campKeys.includes(doc.pov)) {
    problems.push({ path: '/pov', message: `"${doc.pov}" is not a camp of this topic (${topic.campKeys.join('|')})` });
  }
  asArray(doc.nodes).forEach((node, i) => {
    const id = isRecord(node) ? node.id : undefined;
    if (typeof id === 'string' && !topic.nodeIdPattern.test(id)) {
      problems.push({ path: `/nodes/${i}/id`, message: `"${id}" is not a node id of this topic (${topic.nodeIdPattern.source})` });
    }
  });
  return problems;
}

/** A situations file: each situation interprets the topic once per camp, no camp missing and none extra. */
export function checkSituationsDocument(topic: CampSource, doc: unknown): TopicDocProblem[] {
  if (!isRecord(doc)) return [];
  const problems: TopicDocProblem[] = [];
  asArray(doc.nodes).forEach((node, i) => {
    const interpretations = isRecord(node) ? node.interpretations : undefined;
    if (!isRecord(interpretations)) return;
    const base = `/nodes/${i}/interpretations`;
    for (const key of topic.campKeys) {
      if (!(key in interpretations)) problems.push({ path: base, message: `has no interpretation for camp "${key}"` });
    }
    for (const key of Object.keys(interpretations)) {
      if (!topic.campKeys.includes(key)) problems.push({ path: `${base}/${key}`, message: `"${key}" is not a camp of this topic (${topic.campKeys.join('|')})` });
    }
  });
  return problems;
}

/** A conflict file: every QBAF graph node's `source_pov` is a camp of the topic or 'situations'. */
export function checkConflictDocument(topic: CampSource, doc: unknown): TopicDocProblem[] {
  if (!isRecord(doc) || !isRecord(doc.qbaf) || !isRecord(doc.qbaf.graph)) return [];
  const allowed = [...topic.campKeys, 'situations'];
  const problems: TopicDocProblem[] = [];
  asArray(doc.qbaf.graph.nodes).forEach((node, i) => {
    const pov = isRecord(node) ? node.source_pov : undefined;
    if (typeof pov === 'string' && !allowed.includes(pov)) {
      problems.push({ path: `/qbaf/graph/nodes/${i}/source_pov`, message: `"${pov}" is not a camp of this topic or 'situations' (${allowed.join('|')})` });
    }
  });
  return problems;
}
