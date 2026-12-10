// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1321: the Why view's Intellectual Lineage tab. One row per lineage entry the statement names (the name as a button, the matched
// phrase under it, always visible); the button opens the entry's details in the shared popup card (PopoverCard). One popup at a time.

import { useCallback, useMemo, useState } from 'react';
import { api } from '@bridge';
import { PopoverCard } from './PopoverCard';
import { lineageItemsOf, type LineageItem } from './lineageItems';
import { GlossaryText } from './glossary/glossarySlice';
import './LineageWhyView.css';

export const LINEAGE_EMPTY = 'No intellectual lineage recorded for this statement.';

function LineagePopup({ item, anchor, onClose }: { item: LineageItem; anchor: HTMLElement; onClose: () => void }) {
  return (
    <PopoverCard anchor={anchor} onClose={onClose} title={item.name}>
      {item.phrase && <p className="why-node-card-text lineage-card-phrase">Matched in the statement: &ldquo;{item.phrase}&rdquo;</p>}
      <p className="why-node-card-text">{item.summary ?? 'No description recorded for this entry.'}</p>
      {item.example && <p className="why-node-card-text"><span className="lineage-card-label">Example:</span> {item.example}</p>}
      {item.links.length > 0 && (
        <ul className="lineage-card-links">
          {item.links.map(l => (
            <li key={l.url}>
              <button type="button" className="why-node-card-link" title={l.url} onClick={() => { void api.openExternal(l.url); }}>
                {l.label}<span className="lineage-card-external"> (opens in your browser)</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PopoverCard>
  );
}

export function LineageWhyView({ content }: { content: string }) {
  const items = useMemo(() => lineageItemsOf(content), [content]);
  const [open, setOpen] = useState<{ name: string; anchor: HTMLElement } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  if (items.length === 0) return <p className="taxrefs-why-empty">{LINEAGE_EMPTY}</p>;
  const openItem = items.find(i => i.name === open?.name);
  return (
    <div className="lineage-why-list">
      {items.map(item => (
        <div key={item.name} className="debate-why-row">
          <button
            type="button" className="debate-why-row-trigger lineage-why-trigger" aria-haspopup="dialog" aria-expanded={open?.name === item.name}
            onClick={e => { const anchor = e.currentTarget; setOpen(prev => (prev?.name === item.name ? null : { name: item.name, anchor })); }}
          >
            <span className="debate-why-row-label">{item.name}</span>
          </button>
          {item.phrase && <p className="debate-why-row-text">Matched in the statement: &ldquo;<GlossaryText text={item.phrase} />&rdquo;</p>}
        </div>
      ))}
      {open && openItem && <LineagePopup key={open.name} item={openItem} anchor={open.anchor} onClose={close} />}
    </div>
  );
}
