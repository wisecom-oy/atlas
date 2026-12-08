import type { ObjectStorage } from '@wisecom/atlas-types';

/** An owner discovered from the live manifest namespace. */
export interface SnapshotOwnerKeys {
  readonly owner_id: string;
  readonly keys: string[];
  readonly prefix?: string;
}

/** Finds owner directories with a delimiter, with a flat-list fallback for other storage adapters. */
export async function list_snapshot_owners(
  storage: ObjectStorage,
  root: string,
): Promise<SnapshotOwnerKeys[]> {
  const owners = new Map<string, SnapshotOwnerKeys>();
  if (!storage.list_key_pages) {
    for (const key of await storage.list(root)) add_key(owners, root, key);
    return [...owners.values()];
  }

  for await (const page of storage.list_key_pages(root, '/')) {
    for (const { key } of page.keys) add_key(owners, root, key);
    for (const prefix of page.common_prefixes) {
      if (!prefix.startsWith(root) || !prefix.endsWith('/')) continue;
      const owner_id = prefix.slice(root.length, -1);
      if (!owner_id || owner_id.includes('/')) continue;
      owners.set(owner_id, { owner_id, prefix, keys: owners.get(owner_id)?.keys ?? [] });
    }
  }
  // S3 separates objects and common prefixes in its reply. Restore key order for tied snapshots.
  return [...owners.values()].sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.keys[0] ?? a.prefix ?? ''),
      Buffer.from(b.keys[0] ?? b.prefix ?? ''),
    ),
  );
}

function add_key(owners: Map<string, SnapshotOwnerKeys>, root: string, key: string): void {
  if (!key.startsWith(root)) return;
  const owner_id = key.slice(root.length).split('/')[0];
  if (!owner_id) return;
  const owner = owners.get(owner_id);
  if (owner) owner.keys.push(key);
  else owners.set(owner_id, { owner_id, keys: [key] });
}
