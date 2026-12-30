// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { DebateConfig, DebateProgress } from './debateEngine.js';
import { runHeadlessDebate } from './headlessRunner.js';
import { createCLIAdapter } from './aiAdapter.js';
import { resolveRepoRoot, resolveDataRoot, type TopicTaxonomy } from './taxonomyLoader.js';
import { resolveRunDataRoot, assertSeatedCampsHaveNodes } from './runDataRoot.js';
import os from 'node:os';
import { selectTopic, resolveSeats, loadSelectedTaxonomy, type SelectedTopic } from './topicSelect.js';
import { resolvePoverInfo } from './soulDocLoader.js';
import type { DebateSession } from './types.js';
import { DebateSessionSchema } from './schemas.js';
import { listDebateSessionsIndexed, updateDebateIndexEntry, debateFilePath } from './debateIndex.js';
import { cliDebatePath } from './cliResult.js';
import { stripRestorePoint } from './restorePoint.js';
import { withoutAuthorWords } from './draftTest/authorWords.js';
import { getGlobalRecorder } from '../flight-recorder/index.js';
import { assertSafeId, assertContainedIn } from '../electron-shared/safeId.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = resolveRepoRoot(__dirname);
const dataRoot = resolveDataRoot(repoRoot);
const debatesDir = path.join(dataRoot, 'debates');

/** Where run_debate writes its temporary config. A pack run leaves nothing in the AI data folder (t/3136): it gets a private temporary folder. */
function tmpConfigPath(packRun: boolean): { file: string; remove: () => void } {
  const dir = packRun ? fs.mkdtempSync(path.join(os.tmpdir(), 'aitriad-mcp-')) : dataRoot;
  const file = path.join(dir, `tmp-mcp-config-${randomUUID().slice(0, 8)}.json`);
  const remove = (): void => {
    try { fs.unlinkSync(file); } catch { /* cleanup */ }
    if (packRun) { try { fs.rmdirSync(dir); } catch { /* cleanup */ } }
  };
  return { file, remove };
}

// ── Lazy taxonomy loading ───────────────────────────────

// One taxonomy per selected topic, keyed by its pack root (never one process-wide slot shared across topics, t/2813).
const _taxonomies = new Map<string, TopicTaxonomy>();

function getTaxonomy(topic: SelectedTopic): TopicTaxonomy {
  const key = topic.ctx.packRoot;
  let t = _taxonomies.get(key);
  if (!t) {
    t = loadSelectedTaxonomy(topic, repoRoot);
    // An empty one is not kept: the next start reads the folder again once it is fixed (t/3165).
    if (Object.values(t.camps).every(c => c.nodes.length > 0)) _taxonomies.set(key, t);
  }
  return t;
}

const TOPIC_PACK_DESCRIPTION = 'Directory of a topic pack (holds topic.json). Omit for the built-in AI topic; a missing or invalid pack is refused, never swapped for it.';

// ── Active debate state (native mode) ───────────────────

interface ActiveDebate {
  controller: AbortController;
  progress: DebateProgress;
  result?: DebateSession;
  error?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
}

const activeDebates = new Map<string, ActiveDebate>();

// ── Debate file helpers ─────────────────────────────────

/** The debates folder to read: a pack run is saved in its own pack (t/3138). */
async function debatesDirFor(topicPack: string | undefined): Promise<string> {
  return (await debatesFor(topicPack)).dir;
}

/** The debates folder and, for a named pack, its topic: the list names camps by that topic (t/3265). */
async function debatesFor(topicPack: string | undefined): Promise<{ dir: string; topic?: SelectedTopic['ctx'] }> {
  if (!topicPack) return { dir: debatesDir };
  const { ctx } = await selectTopic(topicPack, process.cwd());
  return { dir: path.join(resolveRunDataRoot(ctx, () => repoRoot)!, 'debates'), topic: ctx };
}

const topicPackArg = z.string().optional().describe('Topic pack directory whose debates to read; omit for the built-in AI topic');

function loadDebateSession(id: string, dir: string = debatesDir): DebateSession {
  // H2 fix (t/2528): validate id before using it in a filesystem path.
  assertSafeId(id, 'debate id');
  const filePath = debateFilePath(dir, id);
  assertContainedIn(path.resolve(filePath), path.resolve(dir));
  if (!fs.existsSync(filePath)) {
    throw new Error(`Debate session not found: ${id}`);
  }
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  return parseDebateSession(raw, filePath);
}

/** Apply DebateSessionSchema to a raw parsed object. Preserves unknown fields (.passthrough()),
 *  validates soul_provenance on read. WARNs and returns raw on schema failure (t/4014). */
function parseDebateSession(raw: unknown, source: string): DebateSession {
  const result = DebateSessionSchema.safeParse(raw);
  if (!result.success) {
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'mcp-server',
      level: 'warn',
      message: `DebateSessionSchema validation failed for ${source}: ${result.error.format()._errors.join('; ')} — returning raw session`,
    });
    return raw as DebateSession;
  }
  return result.data as unknown as DebateSession;
}

// ── MCP Server ──────────────────────────────────────────

const server = new McpServer(
  { name: 'debate', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

// ── list_debates ────────────────────────────────────────

server.tool(
  'list_debates',
  'List all debate sessions from the data directory',
  { topicPack: topicPackArg },
  async ({ topicPack }) => {
    const { dir, topic } = await debatesFor(topicPack);
    return { content: [{ type: 'text', text: JSON.stringify({ debates: listDebateSessionsIndexed(dir, topic) }, null, 2) }] };
  },
);

// ── load_debate ─────────────────────────────────────────

server.tool(
  'load_debate',
  'Load a specific debate session by ID',
  { id: z.string().describe('Debate session ID'), topicPack: topicPackArg },
  async ({ id, topicPack }) => {
    try {
      // The reader is an AI: no deleted text and none of the author's private answers (t/2471, t/3770#2).
      const session = withoutAuthorWords(stripRestorePoint(loadDebateSession(id, await debatesDirFor(topicPack))));
      return { content: [{ type: 'text', text: JSON.stringify(session, null, 2) }] };
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'mcp-server', level: 'error', message: 'Failed to load debate session', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      return { content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  },
);

// ── run_debate (CLI subprocess mode) ────────────────────

server.tool(
  'run_debate',
  'Run a debate via CLI subprocess (blocking). Returns the completed session JSON.',
  {
    topic: z.string().describe('Debate topic or question'),
    model: z.string().optional().describe('AI model to use (default: gemini-3.5-flash-lite)'),
    rounds: z.number().optional().describe('Number of rounds (default: 3)'),
    activePovers: z.array(z.string()).optional().describe('Active perspectives (default: every camp of the topic, in declared order)'),
    audience: z.string().optional().describe('Target audience'),
    moderatorMode: z.enum(['standard', 'talmudic', 'socratic']).optional().describe('Moderator strategy (default: standard; talmudic enables source-card dialectics; socratic enables elenchus inquiry)'),
    responseLength: z.enum(['brief', 'medium', 'detailed']).optional().describe('Response length preset'),
    pacing: z.string().optional().describe('Pacing preset'),
    topicPack: z.string().optional().describe(TOPIC_PACK_DESCRIPTION),
  },
  async (params) => {
    const configObj: Record<string, unknown> = {
      topic: params.topic,
      model: params.model ?? 'gemini-3.5-flash-lite',
      rounds: params.rounds ?? 3,
      responseLength: params.responseLength ?? 'medium',
    };
    if (params.activePovers) configObj.activePovers = params.activePovers;
    if (params.topicPack) configObj.topicPack = path.resolve(params.topicPack);
    if (params.audience) configObj.audience = params.audience;
    if (params.moderatorMode) configObj.moderatorMode = params.moderatorMode;
    if (params.pacing) configObj.pacing = params.pacing;

    const { file: tmpConfig, remove: removeTmpConfig } = tmpConfigPath(Boolean(params.topicPack));
    fs.writeFileSync(tmpConfig, JSON.stringify(configObj, null, 2), 'utf-8');

    try {
      const result = await new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
        // L9 fix (t/2528): shell:false + process.execPath eliminates shell-injection surface.
        const child = spawn(process.execPath, ['--import', 'tsx', path.join(repoRoot, 'lib/debate/cli.ts'), '--config', tmpConfig], {
          cwd: repoRoot,
          shell: false,
          timeout: 600_000,
          env: { ...process.env },
          windowsHide: true,
        });

        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
        child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
        child.on('close', (code) => resolve({ stdout, stderr, code: code ?? 1 }));
        child.on('error', (err) => resolve({ stdout, stderr: stderr + err.message, code: 1 }));
      });

      if (result.code !== 0) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ error: 'CLI process failed', exit_code: result.code, stderr: result.stderr.slice(-2000) }) }],
          isError: true,
        };
      }

      // t/3019: the file this run wrote, as the CLI reports it. Never "the newest debate", which may be another one.
      const sessionPath = cliDebatePath(result.stdout);
      if (sessionPath && fs.existsSync(sessionPath)) {
        const session = parseDebateSession(JSON.parse(fs.readFileSync(sessionPath, 'utf-8')), sessionPath);
        return { content: [{ type: 'text', text: JSON.stringify({ session, output_path: sessionPath }, null, 2) }] };
      }

      return { content: [{ type: 'text', text: JSON.stringify({ output: result.stdout.slice(-5000), stderr: result.stderr.slice(-2000) }) }] };
    } finally {
      removeTmpConfig();
    }
  },
);

// ── start_debate (native async mode) ────────────────────

server.tool(
  'start_debate',
  'Start a debate using the native engine (async). Returns immediately with a debate_id for polling.',
  {
    topic: z.string().describe('Debate topic or question'),
    model: z.string().optional().describe('AI model to use (default: gemini-3.5-flash-lite)'),
    rounds: z.number().optional().describe('Number of rounds (default: 3)'),
    activePovers: z.array(z.string()).optional().describe('Active perspectives (default: every camp of the topic, in declared order)'),
    audience: z.string().optional().describe('Target audience'),
    responseLength: z.enum(['brief', 'medium', 'detailed']).optional().describe('Response length preset'),
    enableClarification: z.boolean().optional().describe('Enable clarification phase'),
    useAdaptiveStaging: z.boolean().optional().describe('Enable adaptive phase transitions'),
    maxTotalRounds: z.number().optional().describe('Override max total rounds'),
    pacing: z.string().optional().describe('Pacing preset'),
    topicPack: z.string().optional().describe(TOPIC_PACK_DESCRIPTION),
  },
  async (params) => {
    let topicSel: SelectedTopic;
    let seats: string[];
    try {
      topicSel = await selectTopic(params.topicPack, process.cwd(), (level, message) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'mcp-server', level, message });   // the server's own logger, not console
      });
      seats = resolveSeats(params.activePovers, topicSel);
      assertSeatedCampsHaveNodes(getTaxonomy(topicSel), seats, topicSel.ctx, () => repoRoot);   // t/3165: before any AI call
    } catch (err) {
      return { content: [{ type: 'text' as const, text: `Debate not started: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
    const debateId = randomUUID().slice(0, 8);
    const controller = new AbortController();

    const state: ActiveDebate = {
      controller,
      progress: { phase: 'setup', message: 'Initializing debate engine...' },
      status: 'running',
    };
    activeDebates.set(debateId, state);

    const config: DebateConfig = {
      topic: params.topic,
      sourceType: 'topic',
      activePovers: seats as DebateConfig['activePovers'],
      ...(topicSel.domainPhrase !== undefined ? { domainPhrase: topicSel.domainPhrase } : {}),
      ...(topicSel.personas ? { personas: topicSel.personas } : {}),   // t/2880
      model: params.model ?? 'gemini-3.5-flash-lite',
      rounds: params.rounds ?? 3,
      responseLength: params.responseLength ?? 'medium',
      enableClarification: params.enableClarification,
      useAdaptiveStaging: params.useAdaptiveStaging,
      maxTotalRounds: params.maxTotalRounds,
      pacing: params.pacing as DebateConfig['pacing'],
      signal: controller.signal,
      audience: params.audience as DebateConfig['audience'],
      soulResolver: resolvePoverInfo,
    };

    const adapter = createCLIAdapter(repoRoot);
    const taxonomy = getTaxonomy(topicSel);

    runHeadlessDebate(config, adapter, taxonomy, topicSel.ctx, (p: DebateProgress) => {
      state.progress = p;
    }).then(({ session }) => {
      state.result = session;
      state.status = controller.signal.aborted ? 'cancelled' : 'completed';

      // Persist to disk
      // t/3136: another topic's debate is saved in its own pack.
      const runDebatesDir = path.join(resolveRunDataRoot(topicSel.ctx, () => repoRoot)!, 'debates');
      if (!fs.existsSync(runDebatesDir)) fs.mkdirSync(runDebatesDir, { recursive: true });
      const outPath = path.join(runDebatesDir, `debate-${session.id}.json`);
      fs.writeFileSync(outPath, JSON.stringify(session, null, 2) + '\n', 'utf-8');
      updateDebateIndexEntry(runDebatesDir, session as unknown as Record<string, unknown>, topicSel.ctx);
    }).catch((err) => {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'mcp-server', level: 'error', message: 'Debate engine promise rejected', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      state.error = err instanceof Error ? err.message : String(err);
      state.status = controller.signal.aborted ? 'cancelled' : 'failed';
    });

    return {
      content: [{ type: 'text', text: JSON.stringify({ debate_id: debateId, status: 'running' }) }],
    };
  },
);

// ── get_debate_progress ─────────────────────────────────

server.tool(
  'get_debate_progress',
  'Poll the progress of a running native-mode debate',
  { debate_id: z.string().describe('Debate ID returned by start_debate') },
  async ({ debate_id }) => {
    const state = activeDebates.get(debate_id);
    if (!state) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: `Unknown debate_id: ${debate_id}` }) }], isError: true };
    }

    const response: Record<string, unknown> = {
      status: state.status,
      phase: state.progress.phase,
      speaker: state.progress.speaker,
      round: state.progress.round,
      total_rounds: state.progress.totalRounds,
      message: state.progress.message,
    };

    if (state.status === 'completed' && state.result) {
      response.session = state.result;
      activeDebates.delete(debate_id);
    } else if (state.status === 'failed') {
      response.error = state.error;
      activeDebates.delete(debate_id);
    } else if (state.status === 'cancelled') {
      if (state.result) response.session = state.result;
      activeDebates.delete(debate_id);
    }

    return { content: [{ type: 'text', text: JSON.stringify(response, null, 2) }] };
  },
);

// ── cancel_debate ───────────────────────────────────────

server.tool(
  'cancel_debate',
  'Cancel a running native-mode debate',
  { debate_id: z.string().describe('Debate ID to cancel') },
  async ({ debate_id }) => {
    const state = activeDebates.get(debate_id);
    if (!state) {
      return { content: [{ type: 'text', text: JSON.stringify({ cancelled: false, error: `Unknown debate_id: ${debate_id}` }) }], isError: true };
    }

    if (state.status !== 'running') {
      return { content: [{ type: 'text', text: JSON.stringify({ cancelled: false, reason: `Debate already ${state.status}` }) }] };
    }

    state.controller.abort();
    return { content: [{ type: 'text', text: JSON.stringify({ cancelled: true }) }] };
  },
);

// ── Start server ────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[debate-mcp] Server started\n');
}

main().catch((err) => {
  getGlobalRecorder()?.record({ type: 'system.error', component: 'mcp-server', level: 'error', message: 'Fatal MCP server crash', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
  process.stderr.write(`[debate-mcp] Fatal: ${err}\n`);
  process.exit(1);
});
