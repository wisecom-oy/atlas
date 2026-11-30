import { describe, expect, it, vi } from 'vitest';
import { run_usage_listing } from '@/services/stats/storage-usage-run';
import { decode_state, fresh_state } from '@/services/stats/storage-usage-state';
import { fake_inventory, marker, version } from './storage-usage.fixtures';

const IDENTITY = { tenant_id: 'fixture', endpoint_id: 'fixture', breakdown: 'owner' } as const;

describe('storage usage owner listings', () => {
  it('scans separate owners concurrently and counts direct keys and hidden versions once', async () => {
    const bucket = fake_inventory({
      page_size: 2,
      objects: [
        version('data/direct', 8),
        version('data/a/one', 4),
        version('data/b/two', 6),
        marker('data/c/three'),
        version('data/c/three', 7, false),
      ],
    });
    let in_flight = 0;
    let peak = 0;
    const list_object_page = vi.fn<typeof bucket.list_object_page>(async (request) => {
      const is_owner = request.prefix.startsWith('data/') && request.prefix !== 'data/';
      if (is_owner) peak = Math.max(peak, ++in_flight);
      try {
        return await bucket.list_object_page(request);
      } finally {
        if (is_owner) in_flight--;
      }
    });
    const state = fresh_state(IDENTITY, new Date());

    await run_usage_listing(state, { ...bucket, list_object_page }, {});

    expect(peak).toBe(3);
    expect(state.by_workload['outlook']).toMatchObject({
      current_objects: 3,
      current_bytes: 18,
      noncurrent_objects: 1,
      noncurrent_bytes: 7,
      delete_markers: 1,
    });
    expect(state.prefixes).toEqual([]);
  });

  it('resumes a version 2 cursor as a flat listing', async () => {
    const saved = {
      ...fresh_state(IDENTITY, new Date()),
      version: 2,
      discovery: { done: true },
      prefixes: [{ prefix: 'data/', mode: 'versions', cursor: { key_marker: '1' } }],
    };
    const token = Buffer.from(JSON.stringify(saved)).toString('base64url');
    const state = decode_state(token, IDENTITY);
    const bucket = fake_inventory({
      page_size: 1,
      objects: [version('data/a/one', 4), version('data/b/two', 6)],
    });
    const list_object_page = vi.fn(bucket.list_object_page);

    await run_usage_listing(state, { ...bucket, list_object_page }, {});

    expect(list_object_page).toHaveBeenCalledExactlyOnceWith({
      prefix: 'data/',
      mode: 'versions',
      cursor: { key_marker: '1' },
    });
    expect(state.by_workload['outlook']).toMatchObject({ current_objects: 1, current_bytes: 6 });
    expect(state.version).toBe(3);
  });
});
