// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1823 (spec §6, TL amendment t/1822#4): the delegated toggle's click guard.

import { describe, it, expect, afterEach } from 'vitest';
import { rowClickToggles } from './rowToggle';

function row(): { el: HTMLElement; text: HTMLElement; mark: HTMLElement; caret: HTMLElement; link: HTMLElement } {
  document.body.innerHTML = `<div id="row"><button id="caret">D1</button><span id="text">Whether the <span id="markin"><button id="mark" aria-haspopup="dialog">merged design</button></span> protects artists</span><a id="link" href="#x">C1</a></div><p id="outside">elsewhere</p>`;
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  return { el: $('row'), text: $('text'), mark: $('mark'), caret: $('caret'), link: $('link') };
}
const none = null;

afterEach(() => { window.getSelection()?.removeAllRanges(); document.body.innerHTML = ''; });

describe('rowClickToggles (t/1823)', () => {
  it('a click on the row prose toggles', () => {
    const r = row();
    expect(rowClickToggles(r.text, r.el, none)).toBe(true);
    expect(rowClickToggles(r.el, r.el, none)).toBe(true);
  });

  it('a click on a term mark, or inside one, does not toggle (it opens the card)', () => {
    const r = row();
    expect(rowClickToggles(r.mark, r.el, none)).toBe(false);
    r.mark.innerHTML = '<span id="inner">merged</span> design';
    expect(rowClickToggles(document.getElementById('inner'), r.el, none)).toBe(false);
  });

  it('a click on another control in the row (the caret, a link) does not toggle the row a second time', () => {
    const r = row();
    expect(rowClickToggles(r.caret, r.el, none)).toBe(false);
    expect(rowClickToggles(r.link, r.el, none)).toBe(false);
  });

  it('a row that is itself a button still toggles on its own click', () => {
    document.body.innerHTML = '<button id="b"><span id="t">text</span></button>';
    const b = document.getElementById('b') as HTMLElement;
    expect(rowClickToggles(document.getElementById('t'), b, none)).toBe(true);
  });

  it('a click that ends a non-empty text selection inside the row does not toggle (TL amendment 2)', () => {
    const r = row();
    const range = document.createRange();
    range.selectNodeContents(r.text.firstChild as Node);
    const sel = window.getSelection() as Selection;
    sel.removeAllRanges();
    sel.addRange(range);
    expect(sel.toString()).toBe('Whether the ');
    expect(rowClickToggles(r.text, r.el, sel)).toBe(false);
  });

  it('a collapsed selection, or one outside the row, does not block the toggle', () => {
    const r = row();
    const sel = window.getSelection() as Selection;
    const caretOnly = document.createRange();
    caretOnly.setStart(r.text.firstChild as Node, 3);
    caretOnly.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caretOnly);
    expect(rowClickToggles(r.text, r.el, sel)).toBe(true);
    const outside = document.createRange();
    outside.selectNodeContents(document.getElementById('outside') as Node);
    sel.removeAllRanges();
    sel.addRange(outside);
    expect(rowClickToggles(r.text, r.el, sel)).toBe(true);
  });
});
