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

function Header({ status }: { status: Standing['status'] }) {
  const builtin = isBuiltinTopic(useTopic());
  return (
    <header className="standing-head">
      <h1>{status.name} <span className="standing-tag">{builtin ? 'Built in' : status.state === 'Ready' ? 'Ready' : 'Setting up'}</span></h1>
      {status.issue && <p>{status.issue}</p>}
    </header>
  );
}

/** The one recommendation, in the command's own words. Its button comes with the screen it opens. */
function NextStep({ status }: { status: Standing['status'] }) {
  const next = status.nextAction;
  if (!next) return null;
  return (
    <section className="standing-card standing-next" aria-labelledby="standing-next-title">
      <p className="standing-label">Next step</p>
      <h2 id="standing-next-title">{nextTitle(next)}</h2>
      <p>{next.reason}</p>
    </section>
  );
}

/** PowerShell answers the stage as a number. Past setup, stage 6 is documents; a command's name is never a title. */
function nextTitle({ stage }: { stage: unknown }): string {
  const step = SETUP_STEPS.find(s => s.stage === String(stage));
  if (step) return `Step ${step.stage}: ${step.name}`;
  return String(stage) === '6' ? 'Add documents' : 'Keep the topic up to date';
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
      <div className="standing-grid-scroll">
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
                    <td key={subtopic} className={`standing-cell standing-cell-${depth(documents)}`} aria-label={`${depth(documents)}, ${counted(documents, 'document', 'documents')}`}>
                      <strong>{documents}</strong>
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

export function TopicStanding({ inSetup, titled = true }: {
  /** The Continue card is on the page, so it is the next step. */
  inSetup?: boolean;
  /** False where the page already shows the topic's name and question. */
  titled?: boolean;
}) {
  const { standing, index } = useStanding();
  if (!standing) return null;
  return (
    <div className="standing">
      {!inSetup && titled && <Header status={standing.status} />}
      {!inSetup && <NextStep status={standing.status} />}
      <Measures status={standing.status} />
      <Evidence measures={standing.status.measures} index={index} />
      <Coverage standing={standing} />
    </div>
  );
}
