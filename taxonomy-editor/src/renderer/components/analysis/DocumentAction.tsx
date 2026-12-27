// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3483 (D-291): a page that quotes a document offers the document: the source card's action, `Open document`, or a search and a line saying no link is stored.

import { useEffect } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { safeExternalUrl } from '../policy/SourceCard';
import { CardActions } from './FactSourceCard';

export interface QuotedDocument { id: string; title?: string | null; url?: string | null; authors?: string[] }

export function DocumentAction({ source }: { source: QuotedDocument }) {
  const url = safeExternalUrl(source.url);
  const rejected = !url && !!source.url?.trim();
  useEffect(() => {
    if (!rejected) return;
    getGlobalRecorder()?.record({ type: 'system.error', component: 'document-action', level: 'warn', message: 'Stored source URL is not http(s); dropped, offering Search', data: { docId: source.id } });
  }, [rejected, source.id]);
  const title = source.title?.trim() ?? '';
  return <CardActions view={{ url, title: title || source.id, titleIsSlug: !title, authors: source.authors ?? [] }} noTitleNoLink={false} />;
}
