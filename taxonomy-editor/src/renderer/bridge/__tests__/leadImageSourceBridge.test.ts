// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2244: the hosted client read a published community debate's lead image from the signed-in user's OWN debate route, which answers 404 for it,
// so the figure never showed. A community debate reads /api/community/debates/:id/lead-image; an own debate keeps /api/debates/:id/lead-image.
// (There is no hosted shared-debate view in the renderer, so no third source.)

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { resilientFetch } = vi.hoisted(() => ({ resilientFetch: vi.fn() }));

vi.mock('../resilience', () => ({
  resilientFetch,
  categorizeEndpoint: () => 'read',
  registerConnectionPoolProvider: vi.fn(),
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../instrumentBridge', () => ({ instrumentBridge: (raw: unknown) => raw }));

const imageResponse = (): Response => ({ ok: true, status: 200, blob: () => Promise.resolve(new Blob(['x'], { type: 'image/webp' })) }) as unknown as Response;

describe('web-bridge getDebateLeadImage source (t/2244)', () => {
  beforeEach(() => { vi.resetModules(); resilientFetch.mockReset(); resilientFetch.mockResolvedValue(imageResponse()); });

  it('reads the community route for a community debate', async () => {
    const { api } = await import('../web-bridge');
    const r = await api.getDebateLeadImage('63c4539c-36c9-4399-9cdf-5c5f38efa353', 'community');
    expect(resilientFetch.mock.calls[0][0]).toBe('/api/community/debates/63c4539c-36c9-4399-9cdf-5c5f38efa353/lead-image');
    expect(r?.image).toMatch(/^data:image\/webp;base64,/);
  });

  it('keeps the own-debate route when no source is given', async () => {
    const { api } = await import('../web-bridge');
    await api.getDebateLeadImage('d1');
    expect(resilientFetch.mock.calls[0][0]).toBe('/api/debates/d1/lead-image');
  });

  it('loadCommunityDebateSession reads /api/community/debates/<id> with the id encoded (t/2404)', async () => {
    resilientFetch.mockResolvedValue({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: () => Promise.resolve({ id: 'x' }), text: () => Promise.resolve('{"id":"x"}'), clone() { return this; } } as unknown as Response);
    const { api } = await import('../web-bridge');
    await api.loadCommunityDebateSession('a b/c');
    expect(resilientFetch.mock.calls[0][0]).toBe('/api/community/debates/a%20b%2Fc');
  });

  it('a 404 from the community route is no image, not an error', async () => {
    resilientFetch.mockResolvedValue({ ok: false, status: 404 } as unknown as Response);
    const { api } = await import('../web-bridge');
    await expect(api.getDebateLeadImage('d1', 'community')).resolves.toBeNull();
  });
});
