// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { LeadImage } from '@lib/debate/leadImageCredit';

const getDebateLeadImage = vi.fn();
vi.mock('@bridge', () => ({ api: { getDebateLeadImage: (...a: unknown[]) => getDebateLeadImage(...a) } }));
const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { DebateLeadImage, leadImageSourceOf } from './DebateLeadImage';

const li: LeadImage = {
  source: 'openverse', openverse_id: 'x1', title: 'T', creator: 'C', license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
  landing_url: 'https://example.org/p', query: 'q', matched_terms: ['a', 'b'], alt: 'An alt', content_type: 'image/jpeg', bytes: 10,
  width: 800, height: 400, sha256: 'b'.repeat(64), blob_key: 'debate-d1.lead.jpg', stored_at: '2026-12-15T00:00:00.000Z',
};

describe('DebateLeadImage (t/2276)', () => {
  beforeEach(() => { getDebateLeadImage.mockReset(); record.mockReset(); });

  it('reads the bytes through the bridge and shows the figure with alt from lead_image', async () => {
    getDebateLeadImage.mockResolvedValue({ image: 'data:image/jpeg;base64,AAAA' });
    render(<DebateLeadImage debateId="d1" leadImage={li} />);
    expect(await screen.findByRole('img', { name: 'An alt' })).toHaveAttribute('src', 'data:image/jpeg;base64,AAAA');
    expect(getDebateLeadImage).toHaveBeenCalledWith('d1');
  });

  it('asks the community route for a community debate and the own route otherwise (t/2244)', async () => {
    getDebateLeadImage.mockResolvedValue({ image: 'data:image/jpeg;base64,AAAA' });
    render(<DebateLeadImage debateId="c1" leadImage={li} source="community" />);
    await screen.findByRole('img', { name: 'An alt' });
    expect(getDebateLeadImage).toHaveBeenCalledWith('c1', 'community');
    expect(leadImageSourceOf({ id: 'c1', community_metadata: { submitted_by_display: 'x' } })).toBe('community');
    expect(leadImageSourceOf({ id: 'd1' })).toBeUndefined();
    expect(leadImageSourceOf(null)).toBeUndefined();
  });

  it('reserves the frame while the bytes load, then shows the image', async () => {
    let resolve!: (v: { image: string }) => void;
    getDebateLeadImage.mockReturnValue(new Promise(r => { resolve = r; }));
    render(<DebateLeadImage debateId="d1" leadImage={li} />);
    expect(screen.getByTestId('debate-lead-image-pending')).toBeInTheDocument();
    resolve({ image: 'data:image/jpeg;base64,AAAA' });
    expect(await screen.findByRole('img', { name: 'An alt' })).toBeInTheDocument();
    expect(screen.queryByTestId('debate-lead-image-pending')).toBeNull();
  });

  it('does not call the bridge and shows nothing when the debate has no lead_image', () => {
    const { container } = render(<DebateLeadImage debateId="d1" leadImage={undefined} />);
    expect(getDebateLeadImage).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it('shows nothing when the bridge answers null (file gone or record invalid)', async () => {
    getDebateLeadImage.mockResolvedValue(null);
    const { container } = render(<DebateLeadImage debateId="d1" leadImage={li} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('records a warning and shows nothing when the bridge refuses (integrity error)', async () => {
    getDebateLeadImage.mockRejectedValue(Object.assign(new Error('sha mismatch'), { name: 'ActionableError' }));
    const { container } = render(<DebateLeadImage debateId="d1" leadImage={li} />);
    await waitFor(() => expect(record).toHaveBeenCalled());
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'DebateLeadImage', level: 'warn' });
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
