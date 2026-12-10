import { describe, it, expect, vi } from 'vitest';
import { list_object_versions } from '@/adapters/listing/s3-object-version-listing';

const BUCKET = 'test-bucket';
// Stops a regression from spinning forever: the loop under test must give up well before this.
const RUNAWAY_LIMIT = 20;

function client_answering(pages: Record<string, unknown>[]): {
  client: never;
  send: ReturnType<typeof vi.fn>;
} {
  const send = vi.fn(async () => {
    if (send.mock.calls.length > RUNAWAY_LIMIT) throw new Error('runaway listing');
    return pages[Math.min(send.mock.calls.length - 1, pages.length - 1)];
  });
  return { client: { send } as never, send };
}

describe('list_object_versions (issue #1076)', () => {
  it('fails on a truncated page without a key marker instead of relisting the first page', async () => {
    const { client, send } = client_answering([
      { Versions: [{ Key: 'outlook/a', VersionId: 'v1', IsLatest: true }], IsTruncated: true },
    ]);

    await expect(list_object_versions(client, BUCKET, 'outlook/')).rejects.toThrow(
      'Storage listing was truncated without a marker to continue from',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('follows the key and version markers across pages', async () => {
    const { client, send } = client_answering([
      {
        Versions: [{ Key: 'outlook/a', VersionId: 'v1' }],
        IsTruncated: true,
        NextKeyMarker: 'outlook/a',
        NextVersionIdMarker: 'v1',
      },
      { DeleteMarkers: [{ Key: 'outlook/b', VersionId: 'd1' }], IsTruncated: false },
    ]);

    const versions = await list_object_versions(client, BUCKET, 'outlook/');

    expect(versions.map((version) => version.version_id)).toEqual(['v1', 'd1']);
    const second = (send.mock.calls[1]![0] as { input: Record<string, unknown> }).input;
    expect(second).toMatchObject({ KeyMarker: 'outlook/a', VersionIdMarker: 'v1' });
  });

  it('accepts a final page that names no marker', async () => {
    const { client } = client_answering([
      { Versions: [{ Key: 'outlook/a', VersionId: 'v1' }], IsTruncated: false },
    ]);

    await expect(list_object_versions(client, BUCKET, 'outlook/')).resolves.toHaveLength(1);
  });
});
