// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-2 (Platform Architect, p/494#28): the sign-in links carry the page's topic prefix and NO return parameter (the prefixed address is what
// tells the server where to return, t/2383). The round trip is t/2383's; this asserts the address the link has.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { SignInNotice } from './SignInNotice';
import { __resetPageTopicForTests } from '../../lib/siteAddress';

function onPage(pathname: string, target: 'web' | 'desktop'): void {
  vi.stubEnv('VITE_TARGET', target);
  vi.stubGlobal('location', { ...window.location, pathname });
  __resetPageTopicForTests();
}

describe('SignInNotice addresses (t/2177 S2-2)', () => {
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); __resetPageTopicForTests(); });

  it('on a topic page both links carry the prefix and no return parameter', () => {
    onPage('/t/energy/', 'web');
    render(<SignInNotice line="Sign in to ask." />);
    expect(screen.getByText('Sign in with GitHub')).toHaveAttribute('href', '/t/energy/api/auth/fresh-login/github');
    expect(screen.getByText('Sign in with Google')).toHaveAttribute('href', '/t/energy/api/auth/fresh-login/google');
  });

  it('on a page with no topic the links are unchanged', () => {
    onPage('/', 'web');
    render(<SignInNotice line="Sign in to ask." />);
    expect(screen.getByText('Sign in with GitHub')).toHaveAttribute('href', '/api/auth/fresh-login/github');
  });

  it('in the desktop build the address is never read', () => {
    onPage('/t/energy/', 'desktop');
    render(<SignInNotice line="Sign in to ask." />);
    expect(screen.getByText('Sign in with GitHub')).toHaveAttribute('href', '/api/auth/fresh-login/github');
  });
});
