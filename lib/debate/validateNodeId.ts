// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Node ID validation for taxonomy writes.
 *
 * POV node IDs must follow `{pov}-{category}-{NNN}` where:
 *   pov      = acc | saf | skp
 *   category = beliefs | desires | intentions
 *   NNN      = 3+ digit zero-padded number
 *
 * Other node types:
 *   sit-{NNN}  — Situation nodes
 *   cc-{NNN}   — Cross-cutting nodes (legacy)
 *   pol-{NNN}  — Policy action nodes
 */

import type { Category } from './taxonomyTypes.js';
import { BUILTIN_AI_CONTEXT, type TopicContext } from '../topic/browser.js';

// ── Constants ───────────────────────────────────────────

const VALID_CATEGORIES = new Set(['beliefs', 'desires', 'intentions']);

/** Category segment in node ID → canonical Category type. */
const CATEGORY_ID_TO_TYPE: Record<string, Category> = {
  beliefs: 'Beliefs',
  desires: 'Desires',
  intentions: 'Intentions',
};

/** Canonical Category type → expected ID segment. */
const CATEGORY_TYPE_TO_ID: Record<string, string> = {
  Beliefs: 'beliefs',
  Desires: 'desires',
  Intentions: 'intentions',
};

// ── Regex patterns ──────────────────────────────────────

/** A POV-shaped id of any camp: acc-beliefs-001, saf-desires-012, ... The prefix is checked against the topic's camps by the caller, so the pattern holds no camp name. */
const POV_SHAPE_RE = /^([a-z]+)-(beliefs|desires|intentions)-(\d{3,})$/;

/** The match of a POV node id for this topic, or null: the shape, and a prefix that is one of the topic's camps. */
function povMatch(ctx: TopicContext, id: string): RegExpExecArray | null {
  const m = POV_SHAPE_RE.exec(id);
  return m && ctx.campByPrefix(m[1]) ? m : null;
}

/** Situation node: sit-001, sit-142, etc. */
const SITUATION_NODE_RE = /^sit-(\d{3,})$/;

/** Cross-cutting node (legacy): cc-001, cc-121, etc. */
const CC_NODE_RE = /^cc-(\d{3,})$/;

/** Policy action node: pol-001, pol-093, etc. */
const POLICY_NODE_RE = /^pol-(\d{3,})$/;

// ── Validation result ───────────────────────────────────

export interface NodeIdValidation {
  valid: boolean;
  /** Present when invalid — human-readable explanation. */
  error?: string;
  /** Parsed POV prefix (acc/saf/skp) — only for POV nodes. */
  pov?: string;
  /** Parsed category from ID — only for POV nodes. */
  idCategory?: Category;
  /** Node type determined from ID format. */
  nodeType?: 'pov' | 'situation' | 'cross-cutting' | 'policy';
}

// ── Validators ──────────────────────────────────────────

/**
 * Validate a node ID format. Does NOT check category consistency —
 * use `validatePovNodeId` for POV nodes where the category must match.
 */
export function validateNodeIdIn(ctx: TopicContext, id: string): NodeIdValidation {
  if (!id || typeof id !== 'string') {
    return { valid: false, error: 'Node ID is empty or not a string' };
  }

  const pov = povMatch(ctx, id);
  if (pov) {
    return {
      valid: true,
      pov: pov[1],
      idCategory: CATEGORY_ID_TO_TYPE[pov[2]],
      nodeType: 'pov',
    };
  }

  if (SITUATION_NODE_RE.test(id)) {
    return { valid: true, nodeType: 'situation' };
  }

  if (CC_NODE_RE.test(id)) {
    return { valid: true, nodeType: 'cross-cutting' };
  }

  if (POLICY_NODE_RE.test(id)) {
    return { valid: true, nodeType: 'policy' };
  }

  return {
    valid: false,
    error: `Invalid node ID "${id}". Expected format: {${ctx.camps.map(c => c.prefix).join('|')}}-{beliefs|desires|intentions}-{NNN}, sit-{NNN}, cc-{NNN}, or pol-{NNN}`,
  };
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use validateNodeIdIn(ctx, id). */
export function validateNodeId(id: string): NodeIdValidation {
  return validateNodeIdIn(BUILTIN_AI_CONTEXT, id);
}

/**
 * Validate a POV node ID and ensure its category segment matches the node's actual category.
 * This is the primary guard for taxonomy writes — call it before creating or updating POV nodes.
 *
 * @param id - The node ID to validate
 * @param category - The node's BDI category (Beliefs, Desires, Intentions)
 * @returns Validation result with error message if invalid
 */
export function validatePovNodeIdIn(ctx: TopicContext, id: string, category: Category): NodeIdValidation {
  const result = validateNodeIdIn(ctx, id);
  if (!result.valid) return result;

  if (result.nodeType !== 'pov') {
    return {
      valid: false,
      error: `Node ID "${id}" is a ${result.nodeType} ID, not a POV node ID. POV nodes must use format: {${ctx.camps.map(c => c.prefix).join('|')}}-{beliefs|desires|intentions}-{NNN}`,
    };
  }

  if (result.idCategory !== category) {
    const expectedSegment = CATEGORY_TYPE_TO_ID[category];
    return {
      valid: false,
      error: `Category mismatch: node ID "${id}" has category "${result.idCategory}" but node.category is "${category}". Expected ID to contain "-${expectedSegment}-"`,
    };
  }

  return result;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use validatePovNodeIdIn(ctx, id, category). */
export function validatePovNodeId(id: string, category: Category): NodeIdValidation {
  return validatePovNodeIdIn(BUILTIN_AI_CONTEXT, id, category);
}

/**
 * Extract the POV prefix from a node ID. Returns undefined for non-POV nodes.
 */
export function extractPovFromIdIn(ctx: TopicContext, id: string): string | undefined {
  return povMatch(ctx, id)?.[1];
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use extractPovFromIdIn(ctx, id). */
export function extractPovFromId(id: string): string | undefined {
  return extractPovFromIdIn(BUILTIN_AI_CONTEXT, id);
}

/**
 * Extract the BDI category from a POV node ID. Returns undefined for non-POV nodes.
 */
export function extractCategoryFromIdIn(ctx: TopicContext, id: string): Category | undefined {
  const match = povMatch(ctx, id);
  return match ? CATEGORY_ID_TO_TYPE[match[2]] : undefined;
}

/** @deprecated [topic-wrapper] Reads the built-in AI context; use extractCategoryFromIdIn(ctx, id). */
export function extractCategoryFromId(id: string): Category | undefined {
  return extractCategoryFromIdIn(BUILTIN_AI_CONTEXT, id);
}
