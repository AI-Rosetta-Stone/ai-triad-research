// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1684: the info button after each Terms group heading (Design t/1684#1-#2).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent } from '@testing-library/react';
import { GroupHelp } from './GroupHelp';
import { GROUP_HELP, GROUP_LABEL, GROUP_ORDER } from './termsSection';

const TEXT = 'Words or phrases this debate coined, or used with a special meaning. Each has a short definition.';
const mount = () => render(<div><GroupHelp label="Coined terms" text={TEXT} /><button type="button">elsewhere</button></div>);
const pop = () => document.querySelector('.terms-help-pop');

describe('the four group texts (Design t/1684#2)', () => {
  it('are the ruled wording, one per group, none empty', () => {
    expect(GROUP_HELP.coined).toBe(TEXT);
    expect(GROUP_HELP.other).toBe('Laws, events and other items, such as reports, that this debate names. They come from the shared registry, not from the debate.');
    expect(GROUP_HELP.organizations).toBe('Organizations this debate names. They come from the shared registry, not from the debate.');
    expect(GROUP_HELP.people).toBe('People this debate names. They come from the shared registry, not from the debate.');
    for (const g of GROUP_ORDER) { expect(GROUP_HELP[g].length).toBeGreaterThan(20); expect(GROUP_LABEL[g].length).toBeGreaterThan(0); }
  });
});

describe('GroupHelp', () => {
  it('is a native button named About <group>, closed at first, with the text on it through aria-describedby', () => {
    mount();
    const btn = screen.getByRole('button', { name: 'About Coined terms' });
    expect(btn.tagName).toBe('BUTTON');
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(pop()).toBeNull();
    const described = document.getElementById(btn.getAttribute('aria-describedby') as string) as HTMLElement;
    expect(described.textContent).toBe(TEXT);
  });
  it('opens on click and shows the text; a second click closes it', () => {
    mount();
    const btn = screen.getByRole('button', { name: 'About Coined terms' });
    fireEvent.click(btn);
    expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(pop()?.textContent).toBe(TEXT);
    fireEvent.click(btn);
    expect(pop()).toBeNull();
  });
  it('Escape closes it, focus returns to the button, and the Escape does not reach outer handlers', () => {
    mount();
    const btn = screen.getByRole('button', { name: 'About Coined terms' });
    fireEvent.click(btn);
    screen.getByRole('button', { name: 'elsewhere' }).focus();
    let outer = 0; const on = () => { outer++; }; document.addEventListener('keydown', on);
    fireEvent.keyDown(btn, { key: 'Escape' });
    document.removeEventListener('keydown', on);
    expect(pop()).toBeNull();
    expect(document.activeElement).toBe(btn);
    expect(outer).toBe(0);
  });
  it('Escape while the popover is closed is not swallowed', () => {
    mount();
    const btn = screen.getByRole('button', { name: 'About Coined terms' });
    let outer = 0; const on = () => { outer++; }; document.addEventListener('keydown', on);
    fireEvent.keyDown(btn, { key: 'Escape' });
    document.removeEventListener('keydown', on);
    expect(outer).toBe(1);
  });
  it('a click outside closes it; one inside it does not', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'About Coined terms' }));
    fireEvent.mouseDown(pop() as Element);
    expect(pop()).not.toBeNull();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'elsewhere' }));
    expect(pop()).toBeNull();
  });
  it('has a 44px touch target around a 24px icon, and is the width of the section under 640px', () => {
    const css = readFileSync(resolve(__dirname, 'GroupHelp.css'), 'utf8'); // jsdom does not apply the stylesheet: pin the source
    expect(css).toMatch(/\.terms-help-btn \{[^}]*min-width: 44px; min-height: 44px/);
    expect(css).toMatch(/\.terms-help-icon \{[^}]*width: 24px; height: 24px/);
    expect(css).toMatch(/@media \(max-width: 639px\) \{[^@]*\.terms-help-pop \{[^}]*left: 0; right: 0/);
  });
});
