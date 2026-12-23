import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_AI_CONTEXT } from '../topic/builtinContext.js';
import type { StandardizedTerm } from '../dictionary/types';
import type { OccurrenceLocation, LlmFallbackConfig, SenseSignal } from './types';

export interface LlmFallbackInput {
  occurrence: OccurrenceLocation;
  signals: Record<string, SenseSignal>;
  candidateSenses: StandardizedTerm[];
  config: LlmFallbackConfig;
  largerContext: string;
  /** The topic the prompt is for: names the taxonomy in the template's first line. No default. */
  topic: { id: string; domainPhrase: string };
}

export interface LlmFallbackResult {
  resolved_to: string | null;
  confidence: 'medium' | 'ambiguous';
  rationale: string;
  model: string;
}

export interface LlmAdapter {
  generateText(prompt: string, model: string, options?: { temperature?: number; maxTokens?: number; timeoutMs?: number }): Promise<string>;
}

/** The model-stage prompt template: ONE source file that PowerShell also reads (t/1453#8). Placeholders: {{term}}, {{context}}, {{senses}}, {{taxonomy_clause}}. */
export const FALLBACK_PROMPT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fallbackPrompt.md');

export function fallbackPromptTemplate(file: string = FALLBACK_PROMPT_PATH): string {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
}

/** The template with only the taxonomy clause filled in: the topic's own text before the term, context and senses are added. */
const templateForTopic = (taxonomyClause: string): string => fallbackPromptTemplate().replace(/\{\{taxonomy_clause\}\}/g, () => taxonomyClause);

/**
 * sha256 of the template as rendered for the topic (recorded as prompt_sha256 per call, B5): two topics that send different text
 * report different hashes, and the AI topic's hash is the hash of the file as it was before {{taxonomy_clause}} (t/2758#22, so no
 * recorded claim run changes its config hash).
 */
export const fallbackPromptSha256 = (topic: { id: string; domainPhrase: string }): string =>
  createHash('sha256').update(templateForTopic(fallbackTaxonomyClause(topic)), 'utf8').digest('hex');

/** The built-in AI topic's own words for the taxonomy clause, chosen by topic id (t/2758; converges in 3 B, t/2767). */
const BUILTIN_AI_TOPIC_ID = BUILTIN_AI_CONTEXT.id;
const BUILTIN_AI_TAXONOMY_CLAUSE = 'an AI policy research taxonomy';

/** The clause the template's first line names the taxonomy with: the AI topic's fixed words, else 'a research taxonomy on <domainPhrase>'. */
export function fallbackTaxonomyClause(topic: { id: string; domainPhrase: string }): string {
  return topic.id === BUILTIN_AI_TOPIC_ID ? BUILTIN_AI_TAXONOMY_CLAUSE : `a research taxonomy on ${topic.domainPhrase}`;
}

export function renderFallbackPrompt(v: { term: string; context: string; senses: string; taxonomyClause: string }): string {
  // one pass, so a value that contains "{{...}}" is never re-expanded
  const values: Record<string, string> = { term: v.term, context: v.context, senses: v.senses, taxonomy_clause: v.taxonomyClause };
  return fallbackPromptTemplate().replace(/\{\{(term|context|senses|taxonomy_clause)\}\}/g, (_m, k: string) => values[k]);
}

export function buildFallbackPrompt(input: LlmFallbackInput): string {
  const { occurrence, signals, candidateSenses, config } = input;

  const topSenses = Object.entries(signals)
    .sort((a, b) => b[1].combined_score - a[1].combined_score)
    .slice(0, config.max_candidate_senses);

  const senseDescriptions = topSenses.map(([canonical]) => {
    const sense = candidateSenses.find(s => s.canonical_form === canonical);
    if (!sense) return '';
    return [
      `### ${sense.canonical_form} (${sense.display_form})`,
      `Camp: ${sense.primary_camp_origin}`,
      `Definition: ${sense.definition}`,
      `Characteristic phrases: ${sense.characteristic_phrases.join(', ')}`,
      `Local score: ${signals[canonical].combined_score}`,
    ].join('\n');
  }).join('\n\n');

  return renderFallbackPrompt({ term: occurrence.colloquial_term, context: input.largerContext, senses: senseDescriptions, taxonomyClause: fallbackTaxonomyClause(input.topic) });
}

export async function resolveFallback(
  input: LlmFallbackInput,
  adapter: LlmAdapter,
): Promise<LlmFallbackResult> {
  const prompt = buildFallbackPrompt(input);
  const { config } = input;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= config.max_retries; attempt++) {
    try {
      const raw = await adapter.generateText(prompt, config.model, {
        temperature: 0.2,
        maxTokens: 500,
        timeoutMs: config.timeout_seconds * 1000,
      });

      const jsonMatch = raw.match(/```json\s*([\s\S]*?)```/) ?? raw.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error('LLM response did not contain valid JSON');
      }

      const jsonStr = jsonMatch[1] ?? jsonMatch[0];
      const parsed = JSON.parse(jsonStr) as {
        resolved_to: string | null;
        confidence: string;
        rationale: string;
      };

      const validSenses = new Set(input.candidateSenses.map(s => s.canonical_form));
      const resolvedTo = parsed.resolved_to && validSenses.has(parsed.resolved_to)
        ? parsed.resolved_to
        : null;

      return {
        resolved_to: resolvedTo,
        confidence: resolvedTo ? 'medium' : 'ambiguous',
        rationale: parsed.rationale ?? 'No rationale provided',
        model: config.model,
      };
    } catch (err) {
      lastError = err as Error;
    }
  }

  return {
    resolved_to: null,
    confidence: 'ambiguous',
    rationale: `LLM fallback failed after ${config.max_retries + 1} attempts: ${lastError?.message}`,
    model: config.model,
  };
}
