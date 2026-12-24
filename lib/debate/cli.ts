#!/usr/bin/env npx tsx
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * CLI entry point for the headless debate runner.
 * Reads config from --config <path>, runs a full debate, writes output files.
 * Prints result JSON to stdout for PowerShell cmdlet consumption.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createCLIAdapter } from './aiAdapter.js';
import { resolveRepoRoot, resolveDataRoot, loadTaxonomy, loadSourceContent, fetchUrlContent, loadConflicts, loadVocabulary } from './taxonomyLoader.js';
import { DebateEngine } from './debateEngine.js';
import type { DebateConfig } from './debateEngine.js';
import { runHeadlessDebate } from './headlessRunner.js';
import type { DebateSourceType, SpeakerId, DebateAudience, DebateSession } from './types.js';
import { POVER_INFO, DEBATE_AUDIENCES, POV_KEYS } from './types.js';
import { formatSituationDebateContext } from './prompts.js';
import { FlightRecorder, getGlobalRecorder, setGlobalRecorder, RECORDER_CAPACITY_DEFAULT } from '../flight-recorder/index.js';
import { generateSlug, formatDebateMarkdown, buildDiagnosticsOutput, buildHarvestOutput } from './formatters.js';
import { ActionableError } from './errors.js';
import { runExploreFirstPipeline } from './explorationPreset.js';
import { resolvePoverInfo } from './soulDocLoader.js';
import { validateSeatTagsConfig, loadSoulOverrides, buildSoulOverrideResolver, validateNoSeatConflict, type CLISeatTags, type CLISoulOverrides } from './cli.helpers.js';
import { safeSerialize, atomicWriteSync, sweepOrphanedTempFiles } from './persistence.js';
import { recordLockHolder } from './lockHolder.js';
import { tryWarmup as onnxTryWarmup } from '../embeddings/onnxEmbedding.js';
import { preflightProvider } from './goldenPreflight.js';
import { computeQualityScore } from './qualityScore.js';

// ── CLI Config schema ────────────────────────────────────

interface CLIConfig {
  topic?: string;
  name?: string;
  docPath?: string;
  url?: string;
  situationId?: string;
  activePovers?: string[];
  model?: string;
  evaluatorModel?: string;
  rounds?: number;
  responseLength?: string;
  protocolId?: string;
  enableClarification?: boolean;
  enableProbing?: boolean;
  probingInterval?: number;
  outputDir?: string;
  outputFormat?: string;
  slug?: string;
  apiKey?: string;
  temperature?: number;
  audience?: string;
  moderatorMode?: 'standard' | 'talmudic' | 'socratic';
  talmudicReferences?: {
    enabled: boolean;
    corpusPath: string;
    maxCandidates?: number;
    maxReferencesPerRound?: number;
    minScore?: number;
  };
  useAdaptiveStaging?: boolean;
  pacing?: 'tight' | 'moderate' | 'thorough';
  maxTotalRounds?: number;
  allowEarlyTermination?: boolean;
  phaseBoundsOverride?: { maxConfrontationRounds?: number; maxArgumentationRounds?: number; maxConcludingRounds?: number };
  throttleMs?: number;
  perturbation?: {
    inject_at_turn: number;
    prompt: string;
    measure_recovery_window?: number;
  };
  salienceBeacon?: boolean;
  stageModels?: { brief?: string; plan?: string; draft?: string; cite?: string; evaluator?: string; scope?: string; summary?: string; moderator?: string; crux?: string };
  /** @deprecated Use stageModels instead. */
  utilityModels?: { summary?: string; scope?: string; moderator?: string; crux?: string };
  exploreFirst?: boolean;
  exploreModel?: string;
  excludeGreatestHits?: boolean;
  breadthAwareSituationSelection?: boolean;
  /** Moderator voices each camp's story before the openings (h3 experiment). */
  narrativeVoicing?: boolean;
  /**
   * Per-seat POV-tag assignment for the tag pilot (t/3963).
   * Keys are speaker ids (accelerationist / safetyist / skeptic).
   * Each entry is validated against the POV-tag registry at load time.
   * Wired to engineConfig.seat_tags.
   */
  seatTags?: CLISeatTags;
  /**
   * Per-seat soul document overrides (t/4305).
   * Values are file paths (repo-relative or absolute) to JSON soul files.
   * Each file is read, validated against SoulDocumentSchema, and loaded at startup.
   * When present, the CLI wraps the default soulResolver so overridden seats return the
   * pre-loaded soul; non-overridden seats call through to resolvePoverInfo.
   */
  soulOverrides?: CLISoulOverrides;
}

interface GoldenFixtureConfig extends CLIConfig {
  quality_floor: number;
}

// ── Main ─────────────────────────────────────────────────

function log(msg: string): void {
  process.stderr.write(`[debate-cli] ${msg}\n`);
}

interface ParsedArgs {
  configPath: string;
  disableTurnValidation: boolean;
  maxTurnRetries?: 0 | 1 | 2;
  perturbationPrompt?: string;
  perturbationTurn?: number;
  exploreFirst: boolean;
  exploreModel?: string;
  resumePath?: string;
}

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : undefined;
}

function resolveConfigPath(args: string[]): string {
  const configPath = argValue(args, '--config') ?? (args.includes('--stdin') ? '-' : undefined);
  if (configPath) return configPath;
  console.error('Usage: npx tsx lib/debate/cli.ts --config <path.json> [--no-turn-validation] [--max-turn-retries 0|1|2] [--perturbation <prompt> --perturbation-turn <N>] [--explore-first [--explore-model <model>]] [--resume <partial-path>]');
  process.exit(1);
}

function parseMaxTurnRetries(args: string[]): 0 | 1 | 2 | undefined {
  const raw = argValue(args, '--max-turn-retries');
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (value === 0 || value === 1 || value === 2) return value;
  console.error(`--max-turn-retries must be 0, 1, or 2 (got '${raw}').`);
  process.exit(1);
}

function parseArgs(): ParsedArgs {
  const args = process.argv.slice(2);
  const turnValue = argValue(args, '--perturbation-turn');
  return {
    configPath: resolveConfigPath(args),
    disableTurnValidation: args.includes('--no-turn-validation'),
    maxTurnRetries: parseMaxTurnRetries(args),
    perturbationPrompt: argValue(args, '--perturbation'),
    perturbationTurn: turnValue !== undefined ? parseInt(turnValue, 10) : undefined,
    exploreFirst: args.includes('--explore-first'),
    exploreModel: argValue(args, '--explore-model'),
    resumePath: argValue(args, '--resume'),
  };
}

function resolvePerturbationConfig(
  config: CLIConfig,
  cliPrompt?: string,
  cliTurn?: number,
): import('./types.js').PerturbationConfig | undefined {
  // CLI flags override config file
  if (cliPrompt) {
    return {
      inject_at_turn: cliTurn ?? 2,
      prompt: cliPrompt,
      measure_recovery_window: 3,
    };
  }
  return config.perturbation
    ? {
      inject_at_turn: config.perturbation.inject_at_turn,
      prompt: config.perturbation.prompt,
      measure_recovery_window: config.perturbation.measure_recovery_window ?? 3,
    }
    : undefined;
}

// Extracted from `main` to keep `main` within the complexity baseline (t/4305).
function resolveSessionSouls(config: CLIConfig, repoRoot: string) {
  const resolvedSeatTags = config.seatTags
    ? validateSeatTagsConfig(config.seatTags)
    : undefined;

  if (config.seatTags && config.soulOverrides) {
    validateNoSeatConflict(config.seatTags, config.soulOverrides);
  }

  const soulOverrideMap = config.soulOverrides
    ? loadSoulOverrides(config.soulOverrides, repoRoot)
    : undefined;
  const effectiveSoulResolver = soulOverrideMap && Object.keys(soulOverrideMap).length > 0
    ? buildSoulOverrideResolver(soulOverrideMap, resolvePoverInfo)
    : resolvePoverInfo;

  if (soulOverrideMap) {
    log(`Soul overrides loaded for seats: ${Object.keys(soulOverrideMap).join(', ')}`);
  }

  return { resolvedSeatTags, effectiveSoulResolver };
}

async function readConfigText(configPath: string): Promise<string> {
  if (configPath === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString('utf-8');
  }
  const resolvedConfig = path.resolve(configPath);
  if (!fs.existsSync(resolvedConfig)) {
    throw new ActionableError({
      goal: 'Load debate configuration',
      problem: `Config file not found: ${resolvedConfig}`,
      location: 'cli.main',
      nextSteps: ['Provide a valid JSON config file path via --config <path>', `Verify the file exists at: ${resolvedConfig}`, 'Check for typos in the file path'],
    });
  }
  try {
    return fs.readFileSync(resolvedConfig, 'utf-8');
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: `Failed to read config file ${resolvedConfig}`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new ActionableError({
      goal: 'Load debate configuration',
      problem: `Failed to read config file ${resolvedConfig}: ${errMsg}`,
      location: 'cli.main',
      nextSteps: ['Check that you have read permissions on the file', 'Verify the file is not locked by another process'],
      innerError: err,
    });
  }
}

function parseCLIConfig(configText: string): CLIConfig {
  try {
    return JSON.parse(configText) as CLIConfig;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: 'Config file contains invalid JSON', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new ActionableError({
      goal: 'Parse debate configuration',
      problem: `Config file contains invalid JSON: ${errMsg}`,
      location: 'cli.main',
      nextSteps: [
        'Validate the config file with a JSON linter (e.g. jsonlint or VS Code)',
        `Check the first 200 chars for syntax errors: ${configText.slice(0, 200)}`,
        'Ensure no trailing commas, unquoted keys, or missing brackets',
      ],
      innerError: err,
    });
  }
}

async function loadCLIConfig(configPath: string): Promise<CLIConfig> {
  const config = parseCLIConfig(await readConfigText(configPath));
  if (config.pacing != null && !config.useAdaptiveStaging) {
    throw new ActionableError({
      goal: 'Run headless debate',
      problem: `'pacing' is set to '${config.pacing}' but 'useAdaptiveStaging' is not enabled — pacing has no effect in fixed-round mode`,
      location: 'cli.main',
      nextSteps: [
        "Set 'useAdaptiveStaging: true' to enable adaptive staging with the specified pacing.",
        "Or remove 'pacing' from the config to run fixed rounds (use 'rounds' to control the count).",
      ],
    });
  }
  return config;
}

type CLITaxonomy = ReturnType<typeof loadTaxonomy>;
type SituationNode = CLITaxonomy['situations']['nodes'][number];

function buildSituationSourceContent(sitNode: SituationNode, taxonomy: CLITaxonomy, repoRoot: string): string {
  const conflicts = loadConflicts(repoRoot);
  const conflictSummaries = conflicts
    .filter(conflict => conflict.linked_taxonomy_nodes?.includes(sitNode.id))
    .map(conflict => `${conflict.claim_label}: ${conflict.description}`)
    .slice(0, 5);
  const linkedNodeDescriptions: string[] = [];
  for (const linkedId of (sitNode.linked_nodes ?? []).slice(0, 10)) {
    for (const pov of POV_KEYS) {
      const node = taxonomy[pov].nodes.find(candidate => candidate.id === linkedId);
      if (node) linkedNodeDescriptions.push(`[${node.id}] ${node.label}: ${node.description.slice(0, 150)}`);
    }
  }
  return formatSituationDebateContext({
    id: sitNode.id,
    label: sitNode.label,
    description: sitNode.description,
    interpretations: sitNode.interpretations,
    assumes: sitNode.graph_attributes?.assumes,
    steelmanVulnerability: typeof sitNode.graph_attributes?.steelman_vulnerability === 'string'
      ? sitNode.graph_attributes.steelman_vulnerability : undefined,
    linkedNodeDescriptions,
    conflictSummaries,
  });
}

function findSituationNode(taxonomy: CLITaxonomy, situationId: string): SituationNode {
  const sitNode = taxonomy.situations.nodes.find(node => node.id === situationId);
  if (sitNode) return sitNode;
  throw new ActionableError({
    goal: 'Load situation node for debate',
    problem: `Situation node not found: ${situationId}`,
    location: 'cli.main',
    nextSteps: [
      `Verify the situationId '${situationId}' exists in the taxonomy situations data`,
      'List available situation IDs with: jq ".[].id" <data-root>/taxonomy/situations.json',
      'Check for typos in the situationId field of your config',
    ],
  });
}

async function resolveTopicSource(config: CLIConfig, taxonomy: CLITaxonomy, repoRoot: string) {
  let topic = config.topic ?? '';
  let sourceType: DebateSourceType = 'topic';
  let sourceRef = '';
  let sourceContent = '';
  if (config.docPath) {
    sourceType = 'document';
    sourceRef = config.docPath;
    sourceContent = await loadSourceContent(config.docPath);
    if (!topic) topic = `Debate grounded in: ${path.basename(config.docPath)}`;
    log(`Loaded document: ${config.docPath} (${sourceContent.length} chars)`);
  } else if (config.url) {
    sourceType = 'url';
    sourceRef = config.url;
    sourceContent = await fetchUrlContent(config.url);
    if (!topic) topic = `Debate grounded in: ${config.url}`;
    log(`Fetched URL: ${config.url} (${sourceContent.length} chars)`);
  } else if (config.situationId) {
    sourceType = 'situations';
    sourceRef = config.situationId;
    const sitNode = findSituationNode(taxonomy, config.situationId);
    sourceContent = buildSituationSourceContent(sitNode, taxonomy, repoRoot);
    if (!topic) topic = `Situation: ${sitNode.label}`;
    log(`Loaded situation node: ${sitNode.id} — ${sitNode.label}`);
  }
  if (!topic) {
    throw new ActionableError({
      goal: 'Determine debate topic',
      problem: 'No topic specified',
      location: 'cli.main',
      nextSteps: [
        'Add a "topic" field to your config JSON with the debate question or thesis',
        'Alternatively, provide "docPath", "url", or "situationId" to derive the topic from a source',
      ],
    });
  }
  return { topic, sourceType, sourceRef, sourceContent };
}

function validateActivePovers(config: CLIConfig): Exclude<SpeakerId, 'user'>[] {
  const activePovers = (config.activePovers ?? ['accelerationist', 'safetyist', 'skeptic']) as Exclude<SpeakerId, 'user'>[];
  if (activePovers.length < 1) {
    throw new ActionableError({
      goal: 'Validate debate configuration', problem: 'At least 1 debater required, but none specified', location: 'cli.main',
      nextSteps: ['Add at least 1 entry to the "activePovers" array in your config', 'Valid debaters: accelerationist, safetyist, skeptic'],
    });
  }
  for (const pover of activePovers) {
    if (!POVER_INFO[pover]) {
      throw new ActionableError({
        goal: 'Validate debate configuration', problem: `Unknown debater: ${pover}`, location: 'cli.main',
        nextSteps: [`Replace '${pover}' with one of: accelerationist, safetyist, skeptic`, 'Check the "activePovers" array in your config for typos'],
      });
    }
  }
  return activePovers;
}

function initializeFlightRecorder(): FlightRecorder {
  if (!getGlobalRecorder()) {
    const recorder = new FlightRecorder({ capacity: RECORDER_CAPACITY_DEFAULT, dumpOnError: true });
    recorder.intern('component', 'cli');
    recorder.intern('component', 'ai-adapter');
    recorder.intern('component', 'debate-engine');
    setGlobalRecorder(recorder);
  }
  const recorder = getGlobalRecorder()!;
  recorder.startPipeListener(process.pid);
  process.on('SIGINT', () => { recorder.stopPipeListener(); process.exit(130); });
  recorder.record({ type: 'state.init', component: 'cli', level: 'info', message: `CLI debate starting: PID ${process.pid}` });
  return recorder;
}

function resolveAudience(config: CLIConfig): DebateAudience | undefined {
  if (!config.audience) return undefined;
  const validAudienceIds = DEBATE_AUDIENCES.map(audience => audience.id);
  if (validAudienceIds.includes(config.audience as DebateAudience)) return config.audience as DebateAudience;
  throw new ActionableError({
    goal: 'Validate debate configuration', problem: `Unknown audience: ${config.audience}`, location: 'cli.main',
    nextSteps: [`Replace '${config.audience}' with one of: ${validAudienceIds.join(', ')}`, 'Check the "audience" field in your config for typos'],
  });
}

function validateModeratorMode(config: CLIConfig) {
  const moderatorMode = config.moderatorMode ?? 'standard';
  if (moderatorMode === 'standard' || moderatorMode === 'talmudic' || moderatorMode === 'socratic') return moderatorMode;
  throw new ActionableError({
    goal: 'Validate debate configuration', problem: `Unknown moderator mode: ${moderatorMode}`, location: 'cli.main',
    nextSteps: ['Set "moderatorMode" to "standard", "talmudic", or "socratic"', 'Remove the field to use standard moderation'],
  });
}

function resolveModeration(config: CLIConfig, repoRoot: string) {
  const moderatorMode = validateModeratorMode(config);
  const talmudicReferences = config.talmudicReferences
    ? { ...config.talmudicReferences, corpusPath: path.resolve(repoRoot, config.talmudicReferences.corpusPath) }
    : undefined;
  if (talmudicReferences?.enabled && moderatorMode !== 'talmudic') {
    throw new ActionableError({
      goal: 'Validate source-grounded moderation configuration',
      problem: 'talmudicReferences.enabled requires moderatorMode to be "talmudic"', location: 'cli.main',
      nextSteps: ['Set "moderatorMode": "talmudic"', 'Or set "talmudicReferences.enabled": false'],
    });
  }
  if (talmudicReferences?.enabled) log(`Talmudic references: source-grounded (${talmudicReferences.corpusPath})`);
  else if (moderatorMode === 'talmudic') log('Talmudic references: method-only');
  return { moderatorMode, talmudicReferences };
}

interface EngineConfigInput {
  config: CLIConfig;
  args: ParsedArgs;
  source: Awaited<ReturnType<typeof resolveTopicSource>>;
  activePovers: Exclude<SpeakerId, 'user'>[];
  souls: ReturnType<typeof resolveSessionSouls>;
  audience?: DebateAudience;
  repoRoot: string;
  __dirname: string;
}

function buildCoreEngineConfig(input: EngineConfigInput, model: string): DebateConfig {
  const { config, args, source, activePovers, souls, audience, __dirname } = input;
  const { moderatorMode, talmudicReferences } = resolveModeration(config, input.repoRoot);
  return {
    soulResolver: souls.effectiveSoulResolver,
    topic: source.topic,
    name: config.name,
    sourceType: source.sourceType,
    sourceRef: source.sourceRef,
    sourceContent: source.sourceContent,
    activePovers,
    protocolId: config.protocolId ?? 'structured',
    model,
    evaluatorModel: config.evaluatorModel,
    rounds: config.rounds ?? 3,
    responseLength: (config.responseLength ?? 'medium') as 'brief' | 'medium' | 'detailed',
    enableClarification: config.enableClarification,
    enableProbing: config.enableProbing,
    probingInterval: config.probingInterval ?? 2,
    temperature: config.temperature,
    turnValidation: {
      enabled: !args.disableTurnValidation,
      ...(args.maxTurnRetries !== undefined ? { maxRetries: args.maxTurnRetries } : {}),
    },
    // eslint-disable-next-line local/require-warn-on-degraded-catch-return -- best-effort version read; undefined appVersion is observable in config output
    appVersion: (() => { try { return JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../taxonomy-editor/package.json'), 'utf-8')).version; } catch { return undefined; } })(),
    audience,
    moderatorMode,
    talmudicReferences,
  };
}

function applyEngineConfigOptions(engineConfig: DebateConfig, input: EngineConfigInput, vocab: ReturnType<typeof loadVocabulary>): void {
  const { config, args } = input;
  engineConfig.vocabulary = vocab.standardized.length > 0
    ? { standardizedTerms: vocab.standardized as import('../dictionary/types.js').StandardizedTerm[], colloquialTerms: vocab.colloquial as import('../dictionary/types.js').ColloquialTerm[] }
    : undefined;
  Object.assign(engineConfig, {
    useAdaptiveStaging: config.useAdaptiveStaging,
    pacing: config.pacing,
    maxTotalRounds: config.maxTotalRounds,
    allowEarlyTermination: config.allowEarlyTermination,
    phaseBoundsOverride: config.phaseBoundsOverride,
    throttleMs: config.throttleMs,
    perturbation: resolvePerturbationConfig(config, args.perturbationPrompt, args.perturbationTurn),
    salienceBeacon: config.salienceBeacon,
    stageModels: config.stageModels,
    utilityModels: config.utilityModels,
    excludeGreatestHits: config.excludeGreatestHits,
    breadthAwareSituationSelection: config.breadthAwareSituationSelection,
    narrativeVoicing: config.narrativeVoicing,
    seat_tags: input.souls.resolvedSeatTags,
  });
}

function buildEngineConfig(input: EngineConfigInput, vocab: ReturnType<typeof loadVocabulary>): { engineConfig: DebateConfig; model: string } {
  const model = input.config.model ?? process.env.AI_MODEL ?? 'gemini-3.5-flash-lite';
  const engineConfig = buildCoreEngineConfig(input, model);
  applyEngineConfigOptions(engineConfig, input, vocab);
  return { engineConfig, model };
}

function prepareOutput(config: CLIConfig, topic: string, repoRoot: string, engineConfig: DebateConfig) {
  const slug = config.slug ?? generateSlug(config.name ?? topic);
  const dataRoot = resolveDataRoot(repoRoot);
  const outputDir = path.resolve(config.outputDir ?? path.join(dataRoot, 'debates'));
  try {
    fs.mkdirSync(outputDir, { recursive: true });
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: `Failed to create output directory '${outputDir}'`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new ActionableError({
      goal: 'Create debate output directory',
      problem: `Failed to create output directory '${outputDir}': ${errMsg}`,
      location: 'cli.main',
      nextSteps: [`Check that the parent directory of '${outputDir}' exists`, 'Verify you have write permissions to the target location', 'Try specifying a different "outputDir" in your config'],
      innerError: err,
    });
  }
  sweepOrphanedTempFiles(outputDir);
  engineConfig.calibrationDataRoot = config.outputDir != null ? outputDir : dataRoot;
  const partialPath = path.join(outputDir, `${slug}-partial.json`);
  engineConfig.onSnapshot = (session, trigger) => {
    fs.writeFileSync(partialPath, JSON.stringify(session, null, 2), 'utf-8');
    log(`[snapshot] Wrote ${trigger} recovery file: ${partialPath}`);
  };
  return { slug, outputDir, partialPath };
}

type CLIAdapter = ReturnType<typeof createCLIAdapter>;

async function resumeCLIDebate(
  resumePath: string,
  engineConfig: DebateConfig,
  adapter: CLIAdapter,
  taxonomy: CLITaxonomy,
): Promise<DebateSession> {
  const resolvedResume = path.resolve(resumePath);
  if (!fs.existsSync(resolvedResume)) {
    throw new ActionableError({
      goal: 'Resume debate from checkpoint', problem: `Checkpoint file not found: ${resolvedResume}`, location: 'cli.main',
      nextSteps: [`Verify the partial file exists at: ${resolvedResume}`, 'Look for *-partial.json files in your output directory'],
    });
  }
  log(`Resuming debate from checkpoint: ${resolvedResume}`);
  const checkpoint = JSON.parse(fs.readFileSync(resolvedResume, 'utf-8')) as DebateSession;
  const session = await DebateEngine.resume(checkpoint, engineConfig, adapter, taxonomy, progress => {
    log(`[resume:${progress.phase}] ${progress.speaker ? `${progress.speaker}: ` : ''}${progress.message}`);
  });
  log(`Resume complete: ${session.transcript.length} transcript entries`);
  return session;
}

async function executeCLIDebate(
  config: CLIConfig,
  args: ParsedArgs,
  engineConfig: DebateConfig,
  adapter: CLIAdapter,
  taxonomy: CLITaxonomy,
): Promise<{ session: DebateSession; explorationSession: DebateSession | null }> {
  const useExploreFirst = args.exploreFirst || config.exploreFirst;
  if (args.resumePath) {
    return { session: await resumeCLIDebate(args.resumePath, engineConfig, adapter, taxonomy), explorationSession: null };
  }
  if (useExploreFirst) {
    const exploreModel = args.exploreModel ?? config.exploreModel ?? 'groq-openai-gpt-oss-120b';
    log(`Explore-first pipeline: "${engineConfig.topic.slice(0, 80)}..." with ${engineConfig.activePovers.join(', ')}`);
    const result = await runExploreFirstPipeline(
      engineConfig, adapter, taxonomy, exploreModel, log,
      progress => { log(`[${progress.phase}] ${progress.speaker ? `${progress.speaker}: ` : ''}${progress.message}`); },
    );
    return { session: result.production, explorationSession: result.exploration };
  }
  log(`Starting debate: "${engineConfig.topic.slice(0, 80)}..." with ${engineConfig.activePovers.join(', ')}, ${engineConfig.useAdaptiveStaging ? `adaptive (${config.pacing ?? 'moderate'})` : `${engineConfig.rounds} rounds`}`);
  const { session } = await runHeadlessDebate(engineConfig, adapter, taxonomy, progress => {
    log(`[${progress.phase}] ${progress.speaker ? `${progress.speaker}: ` : ''}${progress.message}`);
  });
  return { session, explorationSession: null };
}

function buildOriginCommand(args: ParsedArgs, useExploreFirst?: boolean): string {
  return `npx tsx lib/debate/cli.ts --config ${args.configPath}${args.disableTurnValidation ? ' --no-turn-validation' : ''}${args.maxTurnRetries !== undefined ? ` --max-turn-retries ${args.maxTurnRetries}` : ''}${useExploreFirst ? ' --explore-first' : ''}${args.exploreModel ? ` --explore-model ${args.exploreModel}` : ''}`;
}

function buildOriginRunSummary(config: CLIConfig) {
  return {
    ...(config.temperature != null ? { temperature: config.temperature } : {}),
    ...(config.useAdaptiveStaging ? { adaptiveStaging: true, pacing: config.pacing ?? 'moderate' } : { adaptiveStaging: false, rounds: config.rounds ?? 3 }),
  };
}

function buildOriginConfigSummary(config: CLIConfig, model: string) {
  return {
    ...(config.topic ? { topic: config.topic } : {}),
    ...(config.docPath ? { docPath: config.docPath } : {}),
    ...(config.url ? { url: config.url } : {}),
    ...(config.name ? { name: config.name } : {}),
    model: config.model ?? model,
    protocol: config.protocolId ?? 'structured',
    audience: config.audience,
    activePovers: config.activePovers,
    responseLength: config.responseLength ?? 'medium',
    ...buildOriginRunSummary(config),
  };
}

function stampSessionOrigin(session: DebateSession, config: CLIConfig, args: ParsedArgs, model: string, useExploreFirst?: boolean): void {
  session.origin = {
    mode: 'cli',
    command: buildOriginCommand(args, useExploreFirst),
    config_summary: buildOriginConfigSummary(config, model),
  };
}

function createOutputWriter(outputDir: string, session: DebateSession) {
  return (filePath: string, content: string, description: string): void => {
    try {
      fs.writeFileSync(filePath, content, 'utf-8');
      log(`Wrote ${description}: ${filePath}`);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: `Failed to write ${description} to '${filePath}'`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      const errMsg = err instanceof Error ? err.message : String(err);
      throw new ActionableError({
        goal: 'Write debate output file',
        problem: `Failed to write ${description} to '${filePath}': ${errMsg}`,
        location: 'cli.writeOutput',
        nextSteps: ['Check available disk space', `Verify write permissions on '${outputDir}'`, `The debate completed successfully (ID: ${session.id}, ${session.transcript.length} entries) — re-run to regenerate output`],
        innerError: err,
      });
    }
  };
}

function writeSessionJSON(outputDir: string, slug: string, session: DebateSession): string {
  const { json, hadError, errorMessage } = safeSerialize(session);
  if (hadError) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'cli', level: 'error', message: `Session serialization required fallback: ${errorMessage}` });
    log(`[WARNING] Session serialization used fallback replacer: ${errorMessage}`);
  }
  const jsonPath = path.join(outputDir, `${slug}-debate.json`);
  try {
    atomicWriteSync(jsonPath, json, recordLockHolder);
    log(`Wrote debate JSON (atomic): ${jsonPath}`);
    return jsonPath;
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: `Failed to write debate JSON to '${jsonPath}'`, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new ActionableError({
      goal: 'Write debate output file',
      problem: `Failed to write debate JSON to '${jsonPath}': ${errMsg}`,
      location: 'cli.writeOutput',
      nextSteps: ['Check available disk space', `Verify write permissions on '${outputDir}'`, `The debate completed successfully (ID: ${session.id}, ${session.transcript.length} entries) — re-run to regenerate output`],
      innerError: err,
    });
  }
}

function taxonomyLabels(taxonomy: CLITaxonomy) {
  const allNodeIds = new Set<string>();
  const nodeLabels = new Map<string, string>();
  for (const pov of POV_KEYS) {
    for (const node of taxonomy[pov].nodes) {
      allNodeIds.add(node.id);
      nodeLabels.set(node.id, node.label);
    }
  }
  for (const node of taxonomy.situations.nodes) {
    allNodeIds.add(node.id);
    nodeLabels.set(node.id, node.label);
  }
  return { allNodeIds, getNodeLabel: (id: string) => nodeLabels.get(id) ?? null };
}

function writeExplorationArtifacts(outputDir: string, slug: string, exploration: DebateSession | null, writeOutput: ReturnType<typeof createOutputWriter>): void {
  if (!exploration) return;
  writeOutput(path.join(outputDir, `${slug}-exploration.json`), JSON.stringify(exploration, null, 2), 'exploration debate JSON');
  writeOutput(path.join(outputDir, `${slug}-exploration-diagnostics.json`), JSON.stringify(buildDiagnosticsOutput(exploration), null, 2), 'exploration diagnostics');
}

function writeDebateArtifacts(
  outputDir: string,
  slug: string,
  partialPath: string,
  session: DebateSession,
  explorationSession: DebateSession | null,
  taxonomy: CLITaxonomy,
) {
  const jsonPath = writeSessionJSON(outputDir, slug, session);
  try { if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath); } catch { /* best-effort cleanup */ }
  const writeOutput = createOutputWriter(outputDir, session);
  const markdownPath = path.join(outputDir, `${slug}-debate.md`);
  writeOutput(markdownPath, formatDebateMarkdown(session), 'debate markdown');
  const diagPath = path.join(outputDir, `${slug}-diagnostics.json`);
  writeOutput(diagPath, JSON.stringify(buildDiagnosticsOutput(session), null, 2), 'diagnostics');
  const { allNodeIds, getNodeLabel } = taxonomyLabels(taxonomy);
  const harvestPath = path.join(outputDir, `${slug}-harvest.json`);
  writeOutput(harvestPath, JSON.stringify(buildHarvestOutput(session, getNodeLabel, allNodeIds), null, 2), 'harvest');
  writeExplorationArtifacts(outputDir, slug, explorationSession, writeOutput);
  return { jsonPath, markdownPath, diagPath, harvestPath };
}

function buildCLIResult(session: DebateSession, engineConfig: DebateConfig, slug: string, elapsed: number, files: ReturnType<typeof writeDebateArtifacts>) {
  return {
    success: true,
    debateId: session.id,
    name: session.title,
    slug,
    topic: session.topic.final,
    files: {
      debate: files.jsonPath,
      transcript: files.jsonPath,
      diagnostics: files.diagPath,
      harvest: files.harvestPath,
      markdown: files.markdownPath,
    },
    stats: {
      rounds: engineConfig.rounds,
      entries: session.transcript.length,
      apiCalls: session.diagnostics?.overview.total_ai_calls ?? 0,
      totalTimeMs: elapsed,
      claimsAccepted: session.diagnostics?.overview.claims_accepted ?? 0,
      claimsRejected: session.diagnostics?.overview.claims_rejected ?? 0,
    },
    ...(session.perturbation_result ? { perturbation: session.perturbation_result } : {}),
  };
}

async function main(): Promise<void> {
  const args = parseArgs();
  const { configPath, exploreFirst: cliExploreFirst } = args;
  const config = await loadCLIConfig(configPath);
  const startTime = Date.now();

  // Resolve repo root
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolveRepoRoot(__dirname);
  log(`Repo root: ${repoRoot}`);

  // Load taxonomy
  log('Loading taxonomy...');
  const taxonomy = loadTaxonomy(repoRoot);
  log(`Loaded: ${taxonomy.accelerationist.nodes.length} acc, ${taxonomy.safetyist.nodes.length} saf, ${taxonomy.skeptic.nodes.length} skp, ${taxonomy.situations.nodes.length} sit nodes`);

  // Load vocabulary for standardized term enforcement
  const vocab = loadVocabulary(repoRoot);
  log(`Vocabulary: ${vocab.standardized.length} standardized, ${vocab.colloquial.length} colloquial terms`);

  const source = await resolveTopicSource(config, taxonomy, repoRoot);
  const { topic } = source;
  const activePovers = validateActivePovers(config);

  const recorder = initializeFlightRecorder();

  const audience = resolveAudience(config);
  const adapter = createCLIAdapter(repoRoot, config.apiKey);
  const souls = resolveSessionSouls(config, repoRoot);
  const { engineConfig, model } = buildEngineConfig({
    config, args, source, activePovers, souls, audience, repoRoot, __dirname,
  }, vocab);
  log(`Model: ${model}`);

  const { slug, outputDir, partialPath } = prepareOutput(config, topic, repoRoot, engineConfig);

  const useExploreFirst = cliExploreFirst || config.exploreFirst;
  let activeDebateId: string | undefined;
  recorder.setContextProvider(() => ({ active_debate_id: activeDebateId }));
  const { session, explorationSession } = await executeCLIDebate(config, args, engineConfig, adapter, taxonomy);
  activeDebateId = session.id;

  stampSessionOrigin(session, config, args, model, useExploreFirst);

  const files = writeDebateArtifacts(outputDir, slug, partialPath, session, explorationSession, taxonomy);

  // Dump flight recorder to output directory
  const recorderDump = recorder.dumpToFile(path.join(outputDir, `${slug}-flight-recorder.jsonl`));
  log(`Flight recorder: ${recorderDump.event_count} events → ${recorderDump.path}`);

  const elapsed = Date.now() - startTime;

  const result = buildCLIResult(session, engineConfig, slug, elapsed, files);

  console.log(JSON.stringify(result, null, 2));
}

interface GoldenResult {
  fixture: string;
  debateId: string;
  score: number;
  tier: string;
  quality_floor: number;
  passed: boolean;
  error?: string;
}

function buildGoldenEngineConfig(config: GoldenFixtureConfig, repoRoot: string, vocab: ReturnType<typeof loadVocabulary>): DebateConfig {
  return {
    soulResolver: resolvePoverInfo,
    topic: config.topic ?? '',
    sourceType: 'topic',
    sourceRef: '',
    sourceContent: '',
    activePovers: (config.activePovers ?? ['accelerationist', 'safetyist', 'skeptic']) as Exclude<SpeakerId, 'user'>[],
    protocolId: config.protocolId ?? 'structured',
    model: config.model ?? 'gemini-3.5-flash-lite',
    rounds: config.rounds ?? 1,
    responseLength: (config.responseLength ?? 'brief') as 'brief' | 'medium' | 'detailed',
    turnValidation: { enabled: true },
    moderatorMode: config.moderatorMode,
    talmudicReferences: config.talmudicReferences ? {
      ...config.talmudicReferences,
      corpusPath: path.resolve(repoRoot, config.talmudicReferences.corpusPath),
    } : undefined,
    vocabulary: vocab.standardized.length > 0
      ? { standardizedTerms: vocab.standardized as import('../dictionary/types.js').StandardizedTerm[], colloquialTerms: vocab.colloquial as import('../dictionary/types.js').ColloquialTerm[] }
      : undefined,
  };
}

async function runGoldenFixture(
  file: string,
  goldenDir: string,
  repoRoot: string,
  taxonomy: CLITaxonomy,
  vocab: ReturnType<typeof loadVocabulary>,
  extractCalibrationData: typeof import('./calibrationLogger.js').extractCalibrationData,
): Promise<GoldenResult> {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(goldenDir, file), 'utf-8')) as GoldenFixtureConfig;
    const adapter = createCLIAdapter(repoRoot, config.apiKey);
    const qualityFloor = config.quality_floor ?? 30;
    const { session } = await runHeadlessDebate(buildGoldenEngineConfig(config, repoRoot, vocab), adapter, taxonomy, progress => {
      log(`  [${progress.phase}] ${progress.speaker ? `${progress.speaker}: ` : ''}${progress.message}`);
    });
    const scoreResult = computeQualityScore(extractCalibrationData(session, 'ci-golden'));
    const passed = scoreResult.score >= qualityFloor;
    log(`  Score: ${scoreResult.score} (${scoreResult.tier}), floor: ${qualityFloor} → ${passed ? 'PASS' : 'FAIL'}`);
    return { fixture: file, debateId: session.id, score: scoreResult.score, tier: scoreResult.tier, quality_floor: qualityFloor, passed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    getGlobalRecorder()?.record({ type: 'state.error', component: 'cli', level: 'error', message: `Golden fixture ${file} failed`, error: { name: (err as Error).name ?? 'Error', message: msg, stack: (err as Error).stack } });
    log(`  ERROR: ${msg}`);
    return { fixture: file, debateId: '', score: 0, tier: 'Error', quality_floor: 30, passed: false, error: msg };
  }
}

async function preflightGolden(files: string[], goldenDir: string, repoRoot: string): Promise<void> {
  if (!(await onnxTryWarmup())) log('WARN: ONNX embedding unavailable; golden embeddings use the fallback path');
  const first = files.map(file => {
    try { return JSON.parse(fs.readFileSync(path.join(goldenDir, file), 'utf-8')) as GoldenFixtureConfig; }
    catch { return undefined; }
  }).find(Boolean);
  const probe = createCLIAdapter(repoRoot, first?.apiKey);
  const pre = await preflightProvider(() => probe.generateText('Reply with the single word: ok', first?.model ?? 'gemini-3.5-flash-lite', { temperature: 0, maxTokens: 8 }), 25_000);
  if (pre.kind === 'ok') return;
  const outcome = pre.kind === 'quota_429' ? 'quota (429)' : pre.kind === 'no_answer' ? 'provider unavailable' : 'preflight error';
  const msg = `golden evals not run, outcome: ${outcome}: ${pre.detail}`;
  log(`FATAL: ${msg}`);
  console.log(JSON.stringify({ results: [], overall: false, outcome, error: msg }, null, 2));
  process.exit(3);
}

async function runCiGolden(): Promise<void> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = resolveRepoRoot(__dirname);
  const goldenDir = path.join(repoRoot, 'evals', 'golden');

  if (!fs.existsSync(goldenDir)) {
    console.error(`Golden fixtures directory not found: ${goldenDir}`);
    process.exit(1);
  }

  const files = fs.readdirSync(goldenDir)
    .filter(f => f.endsWith('.json'))
    .sort();

  if (files.length === 0) {
    console.error('No golden fixture files found in evals/golden/');
    process.exit(1);
  }

  log(`CI Golden: ${files.length} fixtures in ${goldenDir}`);
  await preflightGolden(files, goldenDir, repoRoot);

  log('Loading taxonomy...');
  const taxonomy = loadTaxonomy(repoRoot);
  const vocab = loadVocabulary(repoRoot);

  if (!getGlobalRecorder()) {
    const recorder = new FlightRecorder({ capacity: 2000, dumpOnError: false });
    setGlobalRecorder(recorder);
  }

  const { extractCalibrationData } = await import('./calibrationLogger.js');

  const results: GoldenResult[] = [];
  for (const file of files) {
    log(`Running fixture: ${file}`);
    results.push(await runGoldenFixture(file, goldenDir, repoRoot, taxonomy, vocab, extractCalibrationData));
  }

  const overall = results.every(r => r.passed);
  console.log(JSON.stringify({ results, overall }, null, 2));
  process.exit(overall ? 0 : 1);
}

if (process.argv.includes('--ci-golden')) {
  runCiGolden().catch(err => {
    const msg = err instanceof Error ? err.message : String(err);
    log(`FATAL: ${msg}`);
    getGlobalRecorder()?.record({ type: 'system.error', component: 'cli', level: 'error', message: 'Fatal CI golden error', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
    console.log(JSON.stringify({ results: [], overall: false, error: msg }, null, 2));
    process.exit(1);
  });
} else {
  main()
    .then(() => {
      // t/1824: main() finishes with every artifact written, but the flight-recorder named-pipe
      // listener started in main() (recorder.startPipeListener) is a live net.Server handle that
      // keeps Node's event loop alive. cli.ts previously released it ONLY on SIGINT, so a clean
      // batch run — stdout piped/redirected, no signal — hung until an external watchdog killed the
      // process and never produced exit code 0 (batch harnesses keying on returncode read success
      // as failure). Release it here so the loop drains and the process exits 0 on the clean path.
      // (The error path below force-exits, so the handle dies with the process there.)
      getGlobalRecorder()?.stopPipeListener();
    })
    .catch(err => {
      const msg = err instanceof Error ? err.message : String(err);
      log(`FATAL: ${msg}`);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'cli', level: 'error', message: 'Fatal unhandled error', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      console.log(JSON.stringify({ success: false, error: msg }));
      process.exit(1);
    });
}
