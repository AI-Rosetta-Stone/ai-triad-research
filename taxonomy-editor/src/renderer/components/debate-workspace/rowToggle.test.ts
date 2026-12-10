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

  // Quality p/57#752 (B): the survivors.
  it('a click whose target is outside the row never toggles it: a term card in a portal bubbles to the row through React (TL p/407#65)', () => {
    const r = row();
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" id="card"><p id="cardtext">Definition.</p><button id="x" aria-label="Close">x</button></div>');
    expect(rowClickToggles(document.getElementById('cardtext'), r.el, none)).toBe(false);
    expect(rowClickToggles(document.getElementById('x'), r.el, none)).toBe(false);
    expect(rowClickToggles(document.getElementById('card'), r.el, none)).toBe(false);
  });

  it('(8) a control that ENCLOSES the row (an ancestor) does not suppress the toggle: the row must contain the control', () => {
    document.body.innerHTML = '<label id="outer"><div id="row2"><span id="t2">question</span></div></label>';
    const r2 = document.getElementById('row2') as HTMLElement;
    expect(rowClickToggles(document.getElementById('t2'), r2, none)).toBe(true);
  });

  it('(9) a click on a <label> inside the row does not toggle', () => {
    const r = row();
    r.el.insertAdjacentHTML('beforeend', '<label id="lab"><span id="labtext">Label</span></label>');
    expect(rowClickToggles(document.getElementById('labtext'), r.el, none)).toBe(false);
  });

  it('(10) a whitespace-only selection inside the row does not block the toggle', () => {
    const r = row();
    r.text.insertAdjacentHTML('beforeend', '<span id="ws">   </span>');
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('ws') as Node);
    const sel = window.getSelection() as Selection;
    sel.removeAllRanges();
    sel.addRange(range);
    expect(sel.isCollapsed).toBe(false);
    expect(sel.toString()).toBe('   ');
    expect(rowClickToggles(r.text, r.el, sel)).toBe(true);
  });

  it('(11) a selection with only its focus in the row, or only its anchor in the row, still blocks the toggle', () => {
    const r = row();
    const outside = (document.getElementById('outside') as HTMLElement).firstChild as Node;
    const inside = r.text.firstChild as Node;
    const sel = window.getSelection() as Selection;
    sel.setBaseAndExtent(outside, 0, inside, 4); // anchor outside, focus inside
    expect(r.el.contains(sel.anchorNode)).toBe(false);
    expect(r.el.contains(sel.focusNode)).toBe(true);
    expect(rowClickToggles(r.text, r.el, sel)).toBe(false);
    sel.setBaseAndExtent(inside, 0, outside, 4); // anchor inside, focus outside
    expect(r.el.contains(sel.anchorNode)).toBe(true);
    expect(r.el.contains(sel.focusNode)).toBe(false);
    expect(rowClickToggles(r.text, r.el, sel)).toBe(false);
  });
});
