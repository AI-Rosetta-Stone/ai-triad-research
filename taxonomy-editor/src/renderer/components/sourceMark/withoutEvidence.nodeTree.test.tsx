// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3196: the filter with the real NodeTree, wired as PovTab wires it. NodeTree reports its visible ids whenever `nodes` is a new list,
// so a filter that builds a new list on each render re-renders the page without end.

import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { getSourceMarks: async () => ({ status: 'marks', noSourceNodeIds: ['acc-B-001'], citedDocumentCounts: {} }) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), intern: () => 0 }) }));
vi.mock('../conflict/edit-conflicts', () => ({ EditConflictBadge: () => null }));

import { NodeTree } from '../taxonomy/NodeTree';
import { useWithoutEvidenceFilter } from './withoutEvidence';
import type { PovNode } from '../../types/taxonomy';

const node = (id: string, label: string) => ({ id, label, category: 'Beliefs', description: '', children: [], parent_id: null, parent_relationship: null }) as unknown as PovNode;
const NODES = [node('acc-B-001', 'Unsourced belief'), node('acc-B-002', 'Sourced belief')];
let renders = 0;

function Page() {
  const [ids, setIds] = useState<string[]>([]);
  const { shown, bar } = useWithoutEvidenceFilter(NODES, 'acc');
  renders += 1;
  return <>{bar}<NodeTree nodes={shown} selectedNodeId={null} onSelect={() => {}} pov="accelerationist" onVisibleIdsChange={setIds} /><p data-testid="ids">{ids.join(',')}</p></>;
}

describe("the 'Without evidence' filter with NodeTree (t/3196)", () => {
  it('settles after being ticked, showing only the unsourced node', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    sessionStorage.clear();
    sessionStorage.setItem('taxonomy-editor-collapsed-categories:accelerationist', '[]');
    render(<Page />);
    renders = 0;
    fireEvent.click(await screen.findByRole('checkbox', { name: /Without evidence/ }));
    await new Promise(r => setTimeout(r, 50));
    expect(renders).toBeLessThan(10);
    expect(screen.queryByText('Sourced belief')).not.toBeInTheDocument();
  });
});
