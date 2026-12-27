// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3564: the past-edit review's writes (design: engineering/tech-lead/design/t3556-past-edit-review.md, "Accepting safely").
 * Accept changes one idea in one camp file, read fresh from disk, and nothing else in it. Every write is preceded by an intent in
 * the decisions file, so a stop partway is settled the next time the run is read.
 *
 * Everything from the disk check to the last write is synchronous, so no other save in this process can come between.
 * Electron-free: the files are reached through `ReflectionReviewDeps`.
 */

import {
  REFLECTION_REVIEW_FORMAT_VERSION, decisionsFileName, reviewFileName, reviewTextHash,
  type ReviewDecision, type ReviewDecisionsFile, type ReviewPlain, type ReviewRunFile, type ReviewText, type ReviewedItem,
} from '../../../lib/debate/reflectionReview/types.js';
import type { AcceptRequest, ReviewRead, ReviewRecovery, ReviewRunSummary, ReviewWriteResult } from './reflectionReviewTypes.js';
import { refreshTestingFigures } from '../../../lib/debate/testingFigures.js';
import type { PovNode } from '../../../lib/debate/taxonomyTypes.js';
import { ActionableError, errorMessage } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';

export interface ReflectionReviewDeps {
  /** File names in the review folder; empty when the folder is not there. */
  list(): string[];
  /** A file in the review folder, parsed; null when it is not there; throws when it cannot be read. */
  readReviewFile(name: string): unknown | null;
  writeReviewFile(name: string, data: unknown): void;
  readCamp(pov: string): unknown;
  writeCamp(pov: string, data: unknown): void;
  readEdges(): unknown | null;
  writeEdges(data: unknown): void;
  /** The authorship stamps a normal save puts on changed and new nodes. */
  stamp(oldNodes: ReviewNode[], newNodes: ReviewNode[]): ReviewNode[];
  /** Whether a new idea's id is valid for its category in the open topic. */
  idProblem(id: string, category: string): string | null;
  now(): Date;
}

export interface ReviewNode {
  id: string;
  label: string;
  description: string;
  superseded_by?: string;
  plain_description?: string | null;
  [key: string]: unknown;
}

interface CampFile { nodes: ReviewNode[]; [key: string]: unknown }
interface EdgeFile { edges: Array<{ source: string; target: string; type: string; [key: string]: unknown }>; [key: string]: unknown }

const SOURCE = 'reflection_review';
/** Whether a change of description dropped an "Encompasses" entry (t/3553); undefined = not compared, which also restarts the count. */
export type ScopeLost = (previous: string, value: string) => boolean | undefined;
const notCompared: ScopeLost = () => undefined;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const refused = (reason: string): ReviewWriteResult => ({ status: 'refused', reason });
const sameText = (a: ReviewText, b: ReviewText): boolean => a.label === b.label && a.description === b.description;
const textOf = (n: ReviewNode): ReviewText => ({ label: n.label, description: n.description });

const PLAIN_FIELDS = ['plain_description', 'plain_description_version', 'plain_description_provenance'] as const;
/** The plain description an idea has now; a field it does not have stays out. */
const plainOf = (node: ReviewNode): ReviewPlain => Object.fromEntries(PLAIN_FIELDS.filter((f) => node[f] !== undefined).map((f) => [f, node[f]]));
/** The old description is back, so its plain version is right again, with no AI call. */
function withPlain(node: ReviewNode, plain: ReviewPlain): ReviewNode {
  const next: ReviewNode = { ...node };
  for (const field of PLAIN_FIELDS) delete next[field];
  return { ...next, ...plain };
}

export function createReflectionReviewStore(deps: ReflectionReviewDeps) {
  const reviewError = (goal: string, problem: string, nextSteps: string[]): ActionableError =>
    new ActionableError({ goal, problem, location: 'main/reflectionReviewStore.ts', nextSteps });

  function readRun(runId: string): ReviewRunFile {
    if (!RUN_ID.test(runId) || runId.endsWith('.decisions')) throw reviewError('Open a past-edit review', `Invalid run id: ${runId}`, ['Pick a run from the list']);
    const run = deps.readReviewFile(reviewFileName(runId)) as ReviewRunFile | null;
    if (!run || !Array.isArray(run.items) || run.format_version !== REFLECTION_REVIEW_FORMAT_VERSION) {
      throw reviewError('Open a past-edit review', run ? `The review file of run ${runId} is not in a format this app reads` : `There is no review file for run ${runId}`,
        ['Check the file under taxonomy/proposals/reflection-review', 'Run the review command again, or update the app']);
    }
    return run;
  }

  /** No file = no decisions. A file that can't be read is an error: treating it as empty would lose decisions on the next write. */
  function readDecisions(runId: string): ReviewDecisionsFile {
    const file = deps.readReviewFile(decisionsFileName(runId)) as ReviewDecisionsFile | null;
    if (file === null) return { format_version: REFLECTION_REVIEW_FORMAT_VERSION, run_id: runId, decisions: {} };
    if (file.format_version !== REFLECTION_REVIEW_FORMAT_VERSION || !file.decisions || typeof file.decisions !== 'object') {
      throw reviewError('Read the review decisions', `The decisions file of run ${runId} is not in a format this app reads`, ['Check the file under taxonomy/proposals/reflection-review']);
    }
    return file;
  }

  function setDecision(file: ReviewDecisionsFile, nodeId: string, decision: ReviewDecision | null): void {
    if (decision) file.decisions[nodeId] = decision;
    else delete file.decisions[nodeId];
    deps.writeReviewFile(decisionsFileName(file.run_id), file);
  }

  const readCamp = (pov: string): CampFile => {
    const camp = deps.readCamp(pov) as CampFile | null;
    if (!camp || !Array.isArray(camp.nodes)) throw reviewError('Read a camp file', `The ${pov} file has no list of ideas`, ['Restore the file from git, then try again']);
    return camp;
  };
  const stampNow = (): string => deps.now().toISOString();

  /** The camp file with `changed` in place of the idea of the same id, and `added` at the end; everything else as read. */
  function writeIdeas(pov: string, camp: CampFile, changed: ReviewNode | null, added: ReviewNode[]): void {
    const nodes = camp.nodes.map((n) => (changed && n.id === changed.id ? changed : n)).concat(added);
    const stamped = new Map(deps.stamp(camp.nodes, nodes).map((n) => [n.id, n]));
    const touched = new Set([...(changed ? [changed.id] : []), ...added.map((n) => n.id)]);
    deps.writeCamp(pov, { ...camp, last_modified: stampNow().slice(0, 10), nodes: nodes.map((n) => (touched.has(n.id) ? stamped.get(n.id)! : n)) });
  }

  /** What `updatePovNode` does to an edited idea, for a write that bypasses the page's store (t/3573). */
  function withText(node: ReviewNode, text: ReviewText, history: Record<string, unknown>, scopeLost: ScopeLost): ReviewNode {
    const next: ReviewNode = { ...node, ...text };
    const add = (field: 'label_history' | 'description_history', previous: string, value: string, extra: Record<string, unknown> = {}): void => {
      next[field] = [...((node[field] as unknown[] | undefined) ?? []), { ...history, previous, value, ...extra }];
    };
    if (node.label !== text.label) add('label_history', node.label, text.label);
    if (node.description !== text.description) {
      const lost = scopeLost(node.description, text.description);
      add('description_history', node.description, text.description, lost === undefined ? {} : { scope_lost: lost });
      next.plain_description = null; // t/1898: it described the old wording
      next.plain_description_provenance = null;
      if (node.category) {
        next.graph_attributes = { ...(node.graph_attributes as object | undefined) };
        refreshTestingFigures(next as unknown as PovNode, deps.now());
      }
    }
    return next;
  }

  function addLinks(run: ReviewRunFile, nodeId: string, newIds: string[]): void {
    if (newIds.length === 0) return;
    const file = (deps.readEdges() as EdgeFile | null) ?? { edges: [] };
    if (!Array.isArray(file.edges)) throw reviewError('Link a new idea', 'edges.json has no list of links', ['Restore edges.json from git, then open the review again']);
    const missing = newIds.filter((id) => !file.edges.some((e) => e.source === id && e.target === nodeId && e.type === 'ASSUMES'));
    if (missing.length === 0) return;
    const links = missing.map((id) => ({ source: id, target: nodeId, type: 'ASSUMES', bidirectional: false, confidence: 1, status: 'approved', discovered_at: stampNow().slice(0, 10), model: run.model }));
    deps.writeEdges({ ...file, edges: [...file.edges, ...links] });
  }

  const carriesRun = (node: ReviewNode, runId: string): boolean =>
    ((node.description_history as Array<{ run_id?: string }> | undefined) ?? []).some((h) => h.run_id === runId);

  /** Settles an `accepting` or `undoing` left by a stop, comparing with the disk (design: new ideas, then text, then nothing). */
  function recover(run: ReviewRunFile, file: ReviewDecisionsFile, nodeId: string, decision: ReviewDecision, nodes: ReviewNode[]): ReviewRecovery {
    const node = nodes.find((n) => n.id === nodeId);
    const { final, previous } = decision;
    if (!final || !previous) return 'matches_neither';
    if (decision.state === 'undoing') {
      if (node && sameText(textOf(node), previous)) { setDecision(file, nodeId, { ...decision, state: 'undone' }); return 'finished'; }
      if (node && sameText(textOf(node), final)) { setDecision(file, nodeId, { ...decision, state: 'accepted' }); return 'nothing_saved'; }
      return 'matches_neither';
    }
    const onDisk = (decision.new_ideas ?? []).filter((idea) => nodes.some((n) => n.id === idea.id && carriesRun(n, run.run_id)));
    const proof = onDisk.some((idea) => decision.adding?.includes(idea.id)); // ideas kept from an earlier Accept prove nothing
    const textSaved = !!node && !sameText(final, previous) && sameText(textOf(node), final);
    if (proof || textSaved) {
      addLinks(run, nodeId, onDisk.map((idea) => idea.id));
      setDecision(file, nodeId, { ...decision, state: 'accepted' });
      return 'finished';
    }
    // The intent stays on disk: it holds the reviewer's text. The screen shows the idea as undecided.
    return node && sameText(textOf(node), previous) ? 'nothing_saved' : 'matches_neither';
  }

  /** An Undo restores the recorded plain description; one decided without it leaves the idea missing it. */
  function missingPlainOf(nodeId: string, decision: ReviewDecision | undefined, nodes: ReviewNode[]): string[] {
    const undoneUnrecorded = decision?.state === 'undone' && !decision.previous_plain;
    if (decision?.state !== 'accepted' && !undoneUnrecorded) return [];
    const ids = [nodeId, ...(undoneUnrecorded ? [] : (decision.new_ideas ?? []).map((i) => i.id))];
    return ids.filter((id) => nodes.some((n) => n.id === id && !n.plain_description));
  }

  function read(runId: string): ReviewRead {
    const review = readRun(runId);
    const decisions = readDecisions(runId);
    const camps = new Map<string, ReviewNode[]>();
    const nodesOf = (pov: string): ReviewNode[] => {
      if (!camps.has(pov)) camps.set(pov, readCamp(pov).nodes);
      return camps.get(pov)!;
    };
    const recovery: ReviewRead['recovery'] = {};
    const current: ReviewRead['current'] = {};
    const missing: string[] = [];
    for (const item of review.items) {
      const nodes = nodesOf(item.pov);
      const decision = decisions.decisions[item.node_id];
      if (decision && (decision.state === 'accepting' || decision.state === 'undoing')) {
        recovery[item.node_id] = recover(review, decisions, item.node_id, decision, nodes);
      }
      const node = nodes.find((n) => n.id === item.node_id);
      current[item.node_id] = node ? textOf(node) : null;
      missing.push(...missingPlainOf(item.node_id, decisions.decisions[item.node_id], nodes));
    }
    return { review, decisions, recovery, current, missingPlainDescription: missing };
  }

  function list(): ReviewRunSummary[] {
    return deps.list()
      .filter((name) => name.endsWith('.json') && !name.endsWith('.decisions.json'))
      .map((name) => {
        const runId = name.slice(0, -'.json'.length);
        try {
          const run = readRun(runId);
          const { decisions } = readDecisions(runId);
          const failed = run.items.filter((i) => i.status === 'failed').length;
          // A stopped Accept shows as undecided, and an undone idea can be accepted again.
          const open = (state: ReviewDecision['state'] | undefined): boolean => state === undefined || state === 'accepting' || state === 'undone';
          const undecided = run.items.filter((i) => i.status === 'done' && open(decisions[i.node_id]?.state)).length;
          return { runId, createdAt: run.created_at, updatedAt: run.updated_at, model: run.model, items: run.items.length, failed, undecided };
        } catch (err) {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'reflection-review', level: 'warn',
            message: `WARN: past-edit review run ${runId} could not be read; listed with the reason`,
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
          return { runId, createdAt: '', updatedAt: '', model: '', items: 0, failed: 0, undecided: 0, error: errorMessage(err) };
        }
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  function itemOf(run: ReviewRunFile, nodeId: string): ReviewRunFile['items'][number] {
    const item = run.items.find((i) => i.node_id === nodeId);
    if (!item) throw reviewError('Act on a reviewed idea', `${nodeId} is not in run ${run.run_id}`, ['Reload the review']);
    return item;
  }

  function decide(runId: string, nodeId: string, state: 'kept' | 'skipped'): ReviewWriteResult {
    const { review, decisions, recovery } = read(runId); // settles a stopped Accept or Undo first
    itemOf(review, nodeId);
    const before = decisions.decisions[nodeId];
    // A stopped Accept or Undo can be closed even when the file matches neither text: keeping changes nothing on the idea.
    // By state too: reading may just have settled a stopped Undo back to `accepted`, which is saved and must stay.
    const unfinished = before?.state === 'accepting' || before?.state === 'undoing';
    const stopped = unfinished && (recovery[nodeId] === 'nothing_saved' || recovery[nodeId] === 'matches_neither');
    const open = !before || before.state === 'kept' || before.state === 'skipped' || before.state === 'undone' || stopped;
    if (!open) return refused(`This idea is ${before.state}; keep and skip apply only before a change is saved.`);
    setDecision(decisions, nodeId, { ...(before ?? { edited_by_person: false }), state, at: stampNow() }); // keeps the text and the added ideas
    return { status: 'done', decisions };
  }

  /** Why this decision does not let an Accept start; null when it does. */
  function acceptBlocked(before: ReviewDecision | undefined, recovery: ReviewRecovery | undefined): string | null {
    if (before?.state === 'accepted') return 'This idea is already accepted.';
    const unsettled = before?.state === 'undoing' || (before?.state === 'accepting' && recovery !== 'nothing_saved');
    return unsettled ? 'An earlier save of this idea stopped partway and the file matches neither text. Check the idea, then try again.' : null;
  }

  const blank = (text: ReviewText): boolean => !text.label?.trim() || !text.description?.trim();

  /** What is wrong with what was asked for; null when it can be saved. */
  function requestProblem(item: ReviewedItem, node: ReviewNode, final: ReviewText, wanted: AcceptRequest['newIdeas']): string | null {
    if (blank(final)) return 'A label and a description are both needed.';
    if (wanted.some((i) => !item.new_ideas[i.index] || blank(i))) return 'Each ticked new idea needs a label and a description.';
    if (wanted.length > 0 && !node.category) return 'New ideas can be added only beside an idea that has a category.';
    if (sameText(final, textOf(node)) && wanted.length === 0) return 'Nothing to save: the text is the current text and no new idea is ticked.';
    return null;
  }

  /** The next free ids in the reviewed idea's own series (same camp and category). */
  function numbered(nodes: ReviewNode[], nodeId: string, wanted: AcceptRequest['newIdeas']): Array<{ id: string } & AcceptRequest['newIdeas'][number]> {
    const stem = nodeId.replace(/\d+$/, '');
    const last = Math.max(0, ...nodes.filter((n) => n.id.startsWith(stem)).map((n) => Number.parseInt(n.id.slice(stem.length), 10) || 0));
    return wanted.map((i, k) => ({ id: `${stem}${String(last + k + 1).padStart(3, '0')}`, index: i.index, label: i.label, description: i.description }));
  }

  function accept(runId: string, nodeId: string, request: AcceptRequest, scopeLost: ScopeLost = notCompared): ReviewWriteResult {
    const { review, decisions, recovery } = read(runId); // settles a stopped Accept or Undo first
    const item = itemOf(review, nodeId);
    if (item.status !== 'done') return refused('This idea has no proposal: the model’s reply could not be read.');
    const before = decisions.decisions[nodeId];
    const blocked = acceptBlocked(before, recovery[nodeId]);
    if (blocked) return refused(blocked);
    const camp = readCamp(item.pov);
    const node = camp.nodes.find((n) => n.id === nodeId);
    if (!node || reviewTextHash(node.label, node.description) !== item.current_hash) return { status: 'changed' };
    if (node.superseded_by) return refused(`This idea was replaced by ${node.superseded_by}.`);

    // After an Undo the ideas added before are still there: don't add them a second time.
    const kept = (before?.new_ideas ?? []).filter((i) => camp.nodes.some((n) => n.id === i.id && carriesRun(n, runId)));
    const wanted = request.newIdeas.filter((i) => !kept.some((k) => k.index === i.index));
    const final = { label: request.final.label, description: request.final.description };
    const wrong = requestProblem(item, node, final, wanted);
    if (wrong) return refused(wrong);
    const newIdeas = numbered(camp.nodes, nodeId, wanted);
    const badId = newIdeas.map((i) => deps.idProblem(i.id, String(node.category))).find(Boolean);
    if (badId) return refused(`A new idea can't be numbered: ${badId}`);

    const intent: ReviewDecision = {
      state: 'accepting', at: stampNow(), final, previous: textOf(node), new_ideas: [...kept, ...newIdeas], adding: newIdeas.map((i) => i.id), previous_plain: plainOf(node), edited_by_person: request.editedByPerson,
    };
    setDecision(decisions, nodeId, intent);

    const history = { date: stampNow(), source: SOURCE, model: review.model, run_id: runId, edited_by_person: request.editedByPerson };
    const added = newIdeas.map((idea): ReviewNode => ({
      id: idea.id, category: node.category, label: idea.label, description: idea.description,
      parent_id: null, children: [], situation_refs: [],
      description_history: [{ ...history, value: idea.description, from_node_id: nodeId }],
    }));
    writeIdeas(item.pov, camp, sameText(final, textOf(node)) ? null : withText(node, final, history, scopeLost), added);
    addLinks(review, nodeId, newIdeas.map((i) => i.id));
    setDecision(decisions, nodeId, { ...intent, state: 'accepted' });
    return { status: 'done', decisions };
  }

  function undo(runId: string, nodeId: string, scopeLost: ScopeLost = notCompared): ReviewWriteResult {
    const { review, decisions } = read(runId); // settles a stopped Accept or Undo first
    const item = itemOf(review, nodeId);
    const before = decisions.decisions[nodeId];
    if (before?.state !== 'accepted' || !before.final || !before.previous) return refused('Only an accepted idea can be undone.');
    const camp = readCamp(item.pov);
    const node = camp.nodes.find((n) => n.id === nodeId);
    if (!node || !sameText(textOf(node), before.final)) return { status: 'changed' };

    const intent: ReviewDecision = { ...before, state: 'undoing', at: stampNow() };
    setDecision(decisions, nodeId, intent);
    if (!sameText(before.final, before.previous)) {
      const history = { date: stampNow(), source: SOURCE, model: review.model, run_id: runId, edited_by_person: false };
      const restored = withText(node, before.previous, history, scopeLost);
      const plain = before.previous_plain;
      writeIdeas(item.pov, camp, plain && node.description !== before.previous.description ? withPlain(restored, plain) : restored, []);
    }
    setDecision(decisions, nodeId, { ...intent, state: 'undone' });
    return { status: 'done', decisions };
  }

  return { list, read, decide, accept, undo };
}
