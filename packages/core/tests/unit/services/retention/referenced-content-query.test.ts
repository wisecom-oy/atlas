import { describe, expect, it, vi } from 'vitest';
import type { ObjectStorage, ReferencedContentQuery, TenantContext } from '@wisecom/atlas-types';
import {
  StorageError,
  UnreadableObjectsError,
  UnsupportedFormatVersionError,
} from '@wisecom/atlas-types';
import { in_memory_versioned_storage } from '@wisecom/atlas-types/testing/object-storage/in-memory-versioned-storage';
import {
  read_only_storage,
  type ReadOnlyStorageHooks,
} from '@wisecom/atlas-types/testing/object-storage/read-only-storage';
import { find_referenced_content } from '@/services/retention/referenced-content-query';
import type { ReferencedKeySet } from '@/services/retention/referenced-key-set';
import type {
  PrunableManifest,
  SnapshotPruneTarget,
} from '@/services/retention/snapshot-prune-target';
import { is_absent_object_error } from '@/services/shared/error-classification/absent-object';

/** Issue #1150: which candidates an owner still references, decided without a lease. */

interface TestManifest extends PrunableManifest {
  readonly blobs: readonly string[];
}

/** A target over plaintext manifests under `manifests/o/`, each a JSON list of blob keys. */
function target_over(ctx: TenantContext): SnapshotPruneTarget<TestManifest> {
  const read_manifest = async (key: string): Promise<TestManifest | undefined> => {
    let body: string;
    try {
      body = (await ctx.storage.get(key)).toString();
    } catch (err) {
      if (is_absent_object_error(err)) return undefined;
      throw new StorageError(`Could not read ${key}`, { cause: err });
    }
    if (body === 'newer') throw new UnsupportedFormatVersionError(`${key} has a newer format`);
    if (body === 'damaged') throw new UnreadableObjectsError('damaged', [key]);
    return { snapshot_id: key, created_at: new Date(0), blobs: JSON.parse(body) as string[] };
  };
  return {
    label: 'Test',
    ctx,
    manifest_prefix: 'manifests/o/',
    content_prefixes: ['data/o/', 'attachments/o/'],
    quarantine_prefixes: ['_quarantine/manifests/o/'],
    stale_satellites: [],
    list_summaries: async () => ({
      summaries: (await ctx.storage.list('manifests/o/')).map((manifest_key) => ({
        snapshot_id: manifest_key,
        created_at: new Date(0),
        manifest_key,
        entry_count: 0,
        total_size_bytes: 0,
      })),
      unreadable_keys: [],
    }),
    read_manifest,
    add_references: (manifest: TestManifest, references: ReferencedKeySet) => {
      for (const key of manifest.blobs) references.add(key);
    },
  } as unknown as SnapshotPruneTarget<TestManifest>;
}

async function rig(manifests: Record<string, string>, hooks: ReadOnlyStorageHooks = {}) {
  const { storage } = in_memory_versioned_storage();
  const put = (key: string, body: string): Promise<void> => storage.put(key, Buffer.from(body));
  for (const [name, body] of Object.entries(manifests)) await put(`manifests/o/${name}`, body);
  const view = read_only_storage(storage, hooks);
  const destroy = vi.fn();
  const factory = {
    create_readonly: vi.fn(async () => ({ storage: view.storage, destroy }) as never),
  };
  const find = (query: Partial<ReferencedContentQuery> = {}) =>
    find_referenced_content(
      factory,
      't',
      { candidates: ['data/o/a', 'data/o/b', 'data/o/x'], ...query },
      target_over,
    );
  return { storage, put, view, factory, destroy, find };
}

const TWO_SNAPSHOTS = { '1.json': '["data/o/a"]', '2.json': '["data/o/b"]' };

describe('find_referenced_content', () => {
  it('sorts every candidate into one list, in the order given, and writes nothing', async () => {
    const { find, view, destroy } = await rig(TWO_SNAPSHOTS);

    expect(await find({ candidates: ['data/o/x', 'data/o/b', 'data/o/a'] })).toEqual({
      status: 'complete',
      referenced: ['data/o/b', 'data/o/a'],
      unreferenced: ['data/o/x'],
    });
    expect(view.refused).toEqual([]);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it.each([
    ["another owner's content", 'data/other/a'],
    ['a manifest', 'manifests/o/1.json'],
    ['a prefix without an object name', 'data/o/'],
    ['a key with a different case', 'DATA/o/a'],
  ])('refuses %s instead of calling it unreferenced', async (_label, key) => {
    const { find, destroy } = await rig(TWO_SNAPSHOTS);

    await expect(find({ candidates: ['data/o/a', key] })).rejects.toThrow(TypeError);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('names a damaged manifest and says nothing about any candidate', async () => {
    const { find } = await rig({ ...TWO_SNAPSHOTS, '3.json': 'damaged' });

    expect(await find()).toEqual({
      status: 'unknown',
      reason: 'unreadable_objects',
      unreadable_keys: ['manifests/o/3.json'],
    });
  });

  it('has no answer for a manifest a newer Atlas wrote', async () => {
    const { find } = await rig({ ...TWO_SNAPSHOTS, '3.json': 'newer' });

    expect(await find()).toEqual({ status: 'unknown', reason: 'unreadable_objects' });
  });

  it('has no answer while the owner has a quarantined manifest', async () => {
    const { find, put } = await rig(TWO_SNAPSHOTS);
    await put('_quarantine/manifests/o/3.json', 'anything');

    expect(await find()).toEqual({ status: 'unknown', reason: 'quarantined_objects' });
  });

  it('does not call the content of an owner without snapshots unreferenced', async () => {
    const { find } = await rig({});

    expect(await find()).toEqual({ status: 'unknown', reason: 'no_snapshots' });
  });

  it('rejects when storage refuses a read, rather than answering without that manifest', async () => {
    const { find, destroy } = await rig(TWO_SNAPSHOTS, {
      before_read: (_count, operation, key) => {
        if (operation === 'get' && key.endsWith('2.json')) {
          throw Object.assign(new Error('AccessDenied'), { name: 'AccessDenied' });
        }
      },
    });

    await expect(find()).rejects.toThrow(StorageError);
    expect(destroy).toHaveBeenCalledOnce();
  });
});

describe('find_referenced_content while the bucket changes', () => {
  /** Runs `change` right before the manifest read numbered `at`. */
  async function changed_before_read(name: string, change: (r: Changing) => Promise<void>) {
    let r: Changing | undefined;
    const built = await rig(TWO_SNAPSHOTS, {
      before_read: async (_count, operation, key) => {
        if (operation !== 'get' || !key.endsWith(name) || r === undefined) return;
        const changing = r;
        r = undefined;
        await change(changing);
      },
    });
    r = built;
    return built.find();
  }
  type Changing = Pick<Awaited<ReturnType<typeof rig>>, 'storage' | 'put'>;

  it('notices a prune that folds an unread manifest into one already read', async () => {
    // Snapshot 1 is read first. The fold then moves b into it and removes snapshot 2, so neither
    // read sees b, although it is referenced before, during and after the call.
    const result = await changed_before_read('2.json', async ({ storage, put }) => {
      await put('manifests/o/1.json', '["data/o/a","data/o/b"]');
      await storage.delete('manifests/o/2.json');
    });

    expect(result).toEqual({ status: 'unknown', reason: 'changed_during_read' });
  });

  it('notices a snapshot written after the listing', async () => {
    const result = await changed_before_read('2.json', ({ put }) =>
      put('manifests/o/3.json', '["data/o/x"]'),
    );

    expect(result).toEqual({ status: 'unknown', reason: 'changed_during_read' });
  });

  it('notices a manifest rewritten under its own key', async () => {
    const result = await changed_before_read('2.json', ({ put }) =>
      put('manifests/o/1.json', '["data/o/a","data/o/x"]'),
    );

    expect(result).toEqual({ status: 'unknown', reason: 'changed_during_read' });
  });

  it('reports the change, not damage, when a listed manifest is replaced mid-write', async () => {
    const result = await changed_before_read('2.json', ({ put }) =>
      put('manifests/o/2.json', 'damaged'),
    );

    expect(result).toEqual({ status: 'unknown', reason: 'changed_during_read' });
  });

  it('does not trust a listed manifest that a read could not find', async () => {
    const { find } = await rig(TWO_SNAPSHOTS, {
      before_read: (_count, operation, key) => {
        if (operation === 'get' && key.endsWith('2.json')) {
          throw Object.assign(new Error('gone'), { name: 'NoSuchKey' });
        }
      },
    });

    expect(await find()).toEqual({ status: 'unknown', reason: 'changed_during_read' });
  });
});

describe('find_referenced_content when cancelled', () => {
  it('makes no request when it is already cancelled', async () => {
    const { find, factory } = await rig(TWO_SNAPSHOTS);

    expect(await find({ abort_signal: AbortSignal.abort() })).toEqual({
      status: 'unknown',
      reason: 'interrupted',
    });
    expect(factory.create_readonly).not.toHaveBeenCalled();
  });

  it('gives no answer and makes no further request wherever the signal fires', async () => {
    const whole = await rig(TWO_SNAPSHOTS);
    await whole.find();

    for (let at = 1; at <= whole.view.reads.length; at++) {
      const controller = new AbortController();
      const { find, view, destroy } = await rig(TWO_SNAPSHOTS, {
        before_read: (count) => {
          if (count === at) controller.abort();
        },
      });

      expect(await find({ abort_signal: controller.signal })).toEqual({
        status: 'unknown',
        reason: 'interrupted',
      });
      expect(view.reads).toHaveLength(at);
      expect(destroy).toHaveBeenCalledOnce();
    }
  });

  it('honours should_interrupt as well as the signal', async () => {
    const { find } = await rig(TWO_SNAPSHOTS);
    expect(await find({ should_interrupt: () => true })).toMatchObject({ reason: 'interrupted' });
  });
});

describe('find_referenced_content memory', () => {
  it('holds one manifest at a time', async () => {
    const manifests = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`${i}.json`, `["data/o/${i}"]`]),
    );
    let live = 0;
    let most = 0;
    const { factory } = await rig(manifests);
    const result = await find_referenced_content(
      factory,
      't',
      { candidates: ['data/o/49'] },
      (ctx: TenantContext & { storage: ObjectStorage }) => {
        const target = target_over(ctx);
        return {
          ...target,
          read_manifest: async (key: string) => {
            most = Math.max(most, ++live);
            return target.read_manifest(key);
          },
          add_references: (manifest, references) => {
            target.add_references(manifest, references);
            live--;
          },
        };
      },
    );

    expect(result).toMatchObject({ referenced: ['data/o/49'] });
    expect(most).toBe(1);
  });
});
