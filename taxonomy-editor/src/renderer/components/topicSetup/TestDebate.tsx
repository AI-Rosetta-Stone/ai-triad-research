// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5: one short debate with the approved voices, to hear them. Paid, and it cannot be stopped part-way (t/3149#5).

import { useState } from 'react';
import { api } from '@bridge';
import { CostNote } from './CostNote';
import { StepStatusPanel, type StepStatusActions } from './StepStatusPanel';
import { useSavedRead } from './useSavedRead';
import { useTopicStep } from './useTopicStep';

interface Line { speaker: string; type: string; content: string }

export function TestDebate({ campName, actions }: { campName: (key: string) => string; actions: Pick<StepStatusActions, 'onOpenSettings' | 'onRaiseBudget'> }) {
  const run = useTopicStep('voices-test');
  const [lines, setLines] = useState<Line[]>([]);
  const [reads, setReads] = useState(0);
  const read = useSavedRead(() => api.readTopicSetupTestDebate(), found => setLines(found.transcript), reads);
  const hear = async () => {
    await run.run('Test-CampPersona', {});
    setReads(n => n + 1);
  };
  return (
    <section className="topic-voice" aria-label="Test debate">
      <h2>Hear them</h2>
      <button type="button" className="btn btn-primary" disabled={run.running} onClick={() => void hear()}>Hear them debate</button>
      <CostNote command="Test-CampPersona" note="It cannot be stopped part-way." />
      {run.running && <p role="status">The debate is running. It can take several minutes, and you can leave this screen.</p>}
      <StepStatusPanel running={false} progress={{}} result={run.result} actions={{ ...actions, onRaiseBudget: usd => { run.clear(); actions.onRaiseBudget(usd); }, onCancel: run.cancel, onRetry: () => void hear(), onStop: run.clear }} />
      {read.problem && <p className="topic-status topic-status--error" role="alert">⚠ {read.problem}</p>}
      {lines.length > 0 && (
        <ol className="topic-voice-lines">
          {lines.map((line, i) => <li key={i}><strong>{campName(line.speaker)}</strong><p>{line.content}</p></li>)}
        </ol>
      )}
    </section>
  );
}
