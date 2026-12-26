// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3195 (docs/ux/new-topic-flow.md 5, 8.4; mock 06, 07): where the topic stands, above today's Home. Desktop only. The next-step
// card for a topic in setup is the Continue card TopicSetupHome draws, so none is repeated here.

import { isBuiltinTopic } from '@lib/debate/seatInfo';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useTopic } from '../../topic/TopicProvider';
import { useSourceMarks } from '../sourceMark/useSourceMarks';
import { money, SETUP_STEPS } from '../topicSetup/setupSteps';
import { useStanding, type IndexCheck, type Named, type Standing } from './standingData';
import './TopicStanding.css';

type Measures = Standing['status']['measures'];

const counted = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const total = (m: Measures) => m.evidenced + m.citedNotEvidenced + m.noSource;

/** Only the AI topic's Home has no headline naming its topic; every other topic's does, so nothing is said twice. */
function Header({ status }: { status: Standing['status'] }) {
  if (!isBuiltinTopic(useTopic())) return null;
  return (
    <header className="standing-head">
      <h2>{status.name} <span className="standing-tag">Built in</span></h2>
      {status.issue && <p>{status.issue}</p>}
    </header>
  );
}

/** The one recommendation. Its button comes with the screen it opens. */
function NextStep({ status }: { status: Standing['status'] }) {
  const next = status.nextAction;
  if (!next) return null;
  const reason = nextReason(next.reason);
  return (
    <section className="standing-card standing-next" aria-labelledby="standing-next-title">
      <p className="standing-label">Next step</p>
      <h2 id="standing-next-title">{nextTitle(next)}</h2>
      {reason && <p>{reason}</p>}
    </section>
  );
}

/** The title follows the command, then the stage (Design on #8841). PowerShell answers the stage as a number. */
function nextTitle({ command, stage }: { command: string; stage: unknown }): string {
  if (command === 'Approve-TaxonomyProposal') return 'Review what is waiting';
  const step = SETUP_STEPS.find(s => s.stage === String(stage));
  if (step) return `Step ${step.stage}: ${step.name}`;
  const later: Record<string, string> = { 6: 'Add documents', 7: 'Review the perspectives', 8: 'Debate the topic', 9: 'Check the topic for sharing' };
  return later[String(stage)] ?? 'Keep the topic up to date';
}

/** The command's reason as written, except "not approved yet", which the title already half says. */
function nextReason(reason: string): string | null {
  const stage = /^Continue stage (\d+): it is not approved yet\.$/.exec(reason)?.[1];
  if (!stage) return reason;
  return SETUP_STEPS.some(s => s.stage === stage) ? `Step ${stage} is not approved yet.` : null;
}

function Measure({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="standing-card standing-measure">
      <p className="standing-label">{label}</p>
      <p className="standing-value">{value}</p>
      <p className="standing-muted">{note}</p>
    </div>
  );
}

function Measures({ status }: { status: Standing['status'] }) {
  const { measures: m, budgetUsd, spentUsd, flagged } = status;
  const nodes = total(m);
  return (
    <div className="standing-measures">
      <Measure label="Evidenced" value={nodes ? `${m.evidenced.toLocaleString('en-US')} of ${nodes.toLocaleString('en-US')}` : '0'} note={nodes ? `${(100 * m.evidenced / nodes).toFixed(1)}%` : 'Nothing to source yet'} />
      <Measure label="Documents" value={m.documents.toLocaleString('en-US')} note={m.documents ? 'summarised' : 'None yet'} />
      <Measure label="Waiting for review" value={(m.awaitingReview + flagged.length).toLocaleString('en-US')} note={flagged.length ? `${counted(flagged.length, 'item', 'items')} drafted from an earlier version` : 'for you to decide'} />
      <Measure label="Spend" value={money(spentUsd)} note={!budgetUsd ? 'No budget set' : `of ${money(budgetUsd)}`} />
    </div>
  );
}

function Evidence({ measures: m, index }: { measures: Measures; index: IndexCheck }) {
  const openList = useTaxonomyStore(s => s.setActiveTab);
  const unevidenced = m.citedNotEvidenced + m.noSource;
  const listed = useSourceMarks().kind === 'marks'; // with marks off the list page holds nothing, so no button leads there
  if (total(m) === 0) return null;
  return (
    <section className="standing-card" aria-label="Evidence">
      <p>{m.citedNotEvidenced} cited, not yet evidenced; {m.noSource} no source.</p>
      {m.nodesNotIndexed > 0 && <p className="standing-muted">{m.nodesNotIndexed === 1 ? '1 node is not in the source index yet, so it is not counted here.' : `${m.nodesNotIndexed} nodes are not in the source index yet, so they are not counted here.`}</p>}
      <div role="status">
        {index === 'stale' && <p className="standing-muted">Documents were summarised since the index was last rebuilt. Rebuild the index to bring these figures up to date.</p>}
        {index === 'failed' && <p className="standing-muted">Could not check whether the index is up to date.</p>}
      </div>
      {listed && unevidenced > 0 && <button type="button" className="btn" onClick={() => openList('without-evidence')}>See the {counted(unevidenced, 'node', 'nodes')}</button>}
    </section>
  );
}

/** Three steps of tint, each also said in the cell's name, so colour carries nothing alone. */
function depth(documents: number): 'none' | 'thin' | 'fair' {
  return documents === 0 ? 'none' : documents < 5 ? 'thin' : 'fair';
}

const UNASSIGNED: Named = { id: 'unassigned', label: 'Unassigned' };

function Coverage({ standing }: { standing: Standing }) {
  const { cells, status } = standing;
  if (cells.length === 0) return null;
  if (status.measures.documents === 0) return <p className="standing-muted">The grid appears when you start adding documents.</p>;
  const label = (list: Named[], id: string) => list.find(n => n.id === id)?.label ?? id;
  const camps = [...new Set(cells.map(c => c.camp))];
  const subtopics = [...new Set(cells.map(c => c.subtopic))];
  return (
    <section className="standing-card standing-grid" aria-labelledby="standing-grid-title">
      <h2 id="standing-grid-title">Documents by perspective and sub-topic</h2>
      {/* A scrolling box must be reachable by keyboard. */}
      <div className="standing-grid-scroll" role="region" aria-label="Documents grid, scrolls sideways" tabIndex={0}>
        <table>
          <thead><tr><td />{subtopics.map(s => <th key={s} scope="col">{s === UNASSIGNED.id ? UNASSIGNED.label : label(standing.subtopics, s)}</th>)}</tr></thead>
          <tbody>
            {camps.map(camp => (
              <tr key={camp}>
                <th scope="row">{label(standing.camps, camp)}</th>
                {subtopics.map(subtopic => {
                  const cell = cells.find(c => c.camp === camp && c.subtopic === subtopic);
                  const documents = cell?.documents ?? 0;
                  return (
                    <td key={subtopic} className={`standing-cell standing-cell-${depth(documents)}`}>
                      <strong>{documents}</strong>
                      <span className="standing-hidden"> {documents === 1 ? 'document' : 'documents'}, {depth(documents)}</span>
                      <span>{counted(cell?.sourcedNodes ?? 0, 'sourced', 'sourced')}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const PLACES = ['Evidenced', 'Documents', 'Waiting for review', 'Spend'];

/** Holds the figures' place until they arrive, so little below moves (Design on #8841). The grid's is not held: not every
 *  topic has one. */
function Waiting({ failed, inSetup }: { failed: boolean; inSetup?: boolean }) {
  const topic = useTopic();
  if (failed) return <div className="standing"><p className="standing-card standing-muted" role="status">The topic's figures could not be read.</p></div>;
  return (
    <div className="standing">
      {!inSetup && isBuiltinTopic(topic) && (
        <header className="standing-head">
          <h2>{topic.manifest.topic.name} <span className="standing-tag">Built in</span></h2>
          <p>{topic.manifest.topic.issue}</p>
        </header>
      )}
      {!inSetup && <Measure label="Next step" value="–" note={' '} />}
      <div className="standing-measures">
        {PLACES.map(label => <Measure key={label} label={label} value="–" note={' '} />)}
      </div>
      <div className="standing-card standing-hold">
        <p className="standing-muted" role="status">Reading the topic's figures…</p>
      </div>
    </div>
  );
}

export function TopicStanding({ inSetup }: { /** The Continue card is on the page, so it is the next step. */ inSetup?: boolean }) {
  const { standing, index, reading } = useStanding();
  if (!standing) return reading === 'absent' ? null : <Waiting failed={reading === 'failed'} inSetup={inSetup} />;
  return (
    <div className="standing">
      {!inSetup && <Header status={standing.status} />}
      {!inSetup && <NextStep status={standing.status} />}
      <Measures status={standing.status} />
      <Evidence measures={standing.status.measures} index={index} />
      <Coverage standing={standing} />
    </div>
  );
}
