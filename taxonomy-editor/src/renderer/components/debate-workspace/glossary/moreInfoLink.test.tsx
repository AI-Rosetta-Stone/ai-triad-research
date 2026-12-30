// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1861 (Design p/14#562): the entity form's optional 'More info link': the validator's verdicts in Design's words, the Wikipedia label suggestion, the request
// it builds, and the block's behaviour.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { linkProblem, linkRefs, suggestedLabel } from './moreInfoLinkLogic';
import { MoreInfoLinkBlock } from './MoreInfoLinkBlock';
import { buildRegistryAdd, formFromEntry, EMPTY_ADD_FIELDS, type EditorForm } from './editorLogic';

const f = (refUrl: string, refLabel: string) => ({ refUrl, refLabel });

describe('linkProblem', () => {
  it('both empty is no link and no error; a valid pair is fine', () => {
    expect(linkProblem(f('', ''))).toBeNull();
    expect(linkProblem(f('  ', ' '))).toBeNull();
    expect(linkProblem(f('https://en.wikipedia.org/wiki/EU_AI_Act', 'Wikipedia'))).toBeNull();
  });
  it('a bad web address, in Design\'s words, on the URL field', () => {
    const w = 'Enter a web address that starts with http:// or https://.';
    for (const url of ['example.org', 'ftp://example.org/x', 'javascript:alert(1)', 'https:example.org/x', 'https://user:pw@example.org/x']) expect(linkProblem(f(url, 'X'))).toEqual({ field: 'refUrl', message: w });
  });
  it('a URL without a label asks for the label; a label without a URL asks for the address', () => {
    expect(linkProblem(f('https://example.org/x', ''))).toEqual({ field: 'refLabel', message: 'Add a label for this link, for example Wikipedia.' });
    expect(linkProblem(f('', 'Wikipedia'))).toEqual({ field: 'refUrl', message: 'Add the web address for this label, or clear the label.' });
  });
  it('a label over the limit names the limit', () => {
    expect(linkProblem(f('https://example.org/x', 'x'.repeat(121)))).toEqual({ field: 'refLabel', message: 'The label can be at most 120 characters.' });
    expect(linkProblem(f('https://example.org/x', 'x'.repeat(120)))).toBeNull();
  });
});

describe('suggestedLabel', () => {
  it('fills Wikipedia for a wikipedia.org host when the label is empty, never over a typed label', () => {
    expect(suggestedLabel('https://en.wikipedia.org/wiki/X', '')).toBe('Wikipedia');
    expect(suggestedLabel('https://wikipedia.org/wiki/X', '  ')).toBe('Wikipedia');
    expect(suggestedLabel('https://en.wikipedia.org/wiki/X', 'My label')).toBeNull();
    expect(suggestedLabel('https://notwikipedia.org/x', '')).toBeNull();
    expect(suggestedLabel('https://wikipedia.org.evil.example/x', '')).toBeNull();
    expect(suggestedLabel('not a url', '')).toBeNull();
  });
});

describe('the request', () => {
  const form = (alsoAdd: boolean, over: Partial<EditorForm['addFields']>, termKind: EditorForm['termKind'] = 'entity'): EditorForm => ({
    ...formFromEntry(undefined, 'EU AI Act'), choice: 'text', definition: 'A law.', alsoAdd, termKind, addFields: { ...EMPTY_ADD_FIELDS, entityType: 'legislation', ...over },
  });
  it('an entity add carries the trimmed link as fields.external_refs; no link, no field', () => {
    expect(buildRegistryAdd(form(true, { refUrl: ' https://en.wikipedia.org/wiki/EU_AI_Act ', refLabel: ' Wikipedia ' }), 'g-1'))
      .toEqual({ entryId: 'g-1', kind: 'entity', fields: { entity_type: 'legislation', external_refs: [{ label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/EU_AI_Act' }] } });
    expect(buildRegistryAdd(form(true, {}), 'g-1')).toEqual({ entryId: 'g-1', kind: 'entity', fields: { entity_type: 'legislation' } });
    expect(linkRefs(f('https://x.y', ''))).toBeNull();
  });
  it('an organization add never carries one (it has its own url field)', () => {
    const r = buildRegistryAdd(form(true, { orgType: 'think_tank', refUrl: 'https://x.y', refLabel: 'X' }, 'organization'), 'g-1');
    expect(JSON.stringify(r)).not.toContain('external_refs');
  });
});

describe('MoreInfoLinkBlock', () => {
  it('is a collapsed disclosure that opens when a field has text, with the helper naming the label', () => {
    const { container, rerender } = render(<MoreInfoLinkBlock fields={f('', '')} showErrors={false} onChange={() => {}} />);
    expect(screen.getByText('More info link (optional)')).toBeTruthy();
    expect((container.querySelector('details') as HTMLDetailsElement).open).toBe(false);
    rerender(<MoreInfoLinkBlock fields={f('https://x.y/z', 'Wiki')} showErrors={false} onChange={() => {}} />);
    expect((container.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    expect(container.querySelector('.glossary-muted')?.textContent).toContain('It shows on the term card as More info: Wiki.');
  });
  it('fills Wikipedia once on blur of a wikipedia URL, and shows an error only after a field is left or a Save was tried', () => {
    const onChange = vi.fn();
    const first = render(<MoreInfoLinkBlock fields={f('https://en.wikipedia.org/wiki/X', '')} showErrors={false} onChange={onChange} />);
    fireEvent.blur(screen.getByLabelText('More info URL'));
    expect(onChange).toHaveBeenCalledWith({ refLabel: 'Wikipedia' });
    first.unmount();
    render(<MoreInfoLinkBlock fields={f('nope', 'X')} showErrors={false} onChange={onChange} />);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(screen.getByLabelText('More info URL'));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Enter a web address that starts with http:// or https://.');
    expect(screen.getByLabelText('More info URL').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText('More info URL').getAttribute('aria-describedby')).toContain(alert.id);
  });
  it('a Save attempt shows the errors at once; the label count shows near the limit', () => {
    render(<MoreInfoLinkBlock fields={f('https://x.y/z', '')} showErrors onChange={() => {}} />);
    expect(screen.getByRole('alert').textContent).toContain('Add a label for this link, for example Wikipedia.');
    cleanupAndCount();
  });
});

function cleanupAndCount() {
  const { container } = render(<MoreInfoLinkBlock fields={f('https://x.y/z', 'x'.repeat(105))} showErrors={false} onChange={() => {}} />);
  expect(container.textContent).toContain('105 / 120');
}
