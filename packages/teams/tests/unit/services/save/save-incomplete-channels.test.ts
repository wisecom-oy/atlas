import { describe, expect, it } from 'vitest';
import type { TeamsSnapshotIndex } from '@wisecom/atlas-types';
import { TEAM } from './save-harness';
import {
  SNAPSHOT,
  TENANT,
  build_service,
  collecting_writable,
  fixture,
} from './save-service-harness';
import { read_zip_entries } from './zip-reader';

function json_entry(entries: Map<string, Buffer>, path: string): Record<string, unknown> {
  return JSON.parse(entries.get(path)?.toString('utf-8') ?? '{}') as Record<string, unknown>;
}

function with_incomplete(index: TeamsSnapshotIndex, ids: string[]): TeamsSnapshotIndex {
  return { ...index, incomplete_channel_ids: ids };
}

async function save(index: TeamsSnapshotIndex, channel_id?: string) {
  const { bucket, shards } = fixture();
  const service = build_service(index, shards, bucket);
  const sink = collecting_writable();
  const result = await service.save_snapshot(TENANT, TEAM, {
    snapshot_id: SNAPSHOT,
    ...(channel_id === undefined ? {} : { channel_id }),
    output: sink.stream,
  });
  return { result, entries: read_zip_entries(sink.bytes()) };
}

describe('TeamsSaveService with channels the backup captured incompletely', () => {
  it('marks an incomplete channel in team.json, its messages.json, and the result', async () => {
    const { result, entries } = await save(with_incomplete(fixture().index, ['channel-2']));

    expect(result.incomplete_channel_ids).toEqual(['channel-2']);
    expect(result.errors).toEqual([]);
    expect(result.interrupted).toBe(false);
    expect(json_entry(entries, 'team.json').incomplete_channel_ids).toEqual(['channel-2']);
    expect(json_entry(entries, 'channels/Random-channel2/messages.json').incomplete).toBe(true);
    expect(json_entry(entries, 'channels/General-channel1/messages.json').incomplete).toBe(false);
  });

  it('leaves a complete snapshot unmarked', async () => {
    const { result, entries } = await save(fixture().index);

    expect(result.incomplete_channel_ids).toEqual([]);
    expect(json_entry(entries, 'team.json').incomplete_channel_ids).toEqual([]);
    expect(json_entry(entries, 'channels/General-channel1/messages.json').incomplete).toBe(false);
  });

  it('reports only the incomplete channels the archive holds', async () => {
    const index = with_incomplete(fixture().index, ['channel-2', 'channel-gone']);

    const { result, entries } = await save(index, 'channel-1');

    expect(result.incomplete_channel_ids).toEqual([]);
    expect(json_entry(entries, 'team.json').incomplete_channel_ids).toEqual([]);
  });

  it('does not list an incomplete channel whose shard could not be read', async () => {
    const { bucket, shards, index } = fixture();
    shards.delete('shard/channel-2');
    const service = build_service(with_incomplete(index, ['channel-2']), shards, bucket);
    const sink = collecting_writable();

    const result = await service.save_snapshot(TENANT, TEAM, {
      snapshot_id: SNAPSHOT,
      output: sink.stream,
    });

    expect(result.errors).toHaveLength(1);
    expect(result.incomplete_channel_ids).toEqual([]);
  });
});
