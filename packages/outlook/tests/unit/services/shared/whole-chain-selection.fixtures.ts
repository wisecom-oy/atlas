import type { Manifest, ManifestEntry, MailFolder } from '@wisecom/atlas-types';
import {
  filter_manifests_by_date,
  merge_snapshot_entries,
} from '@/services/shared/manifest-entry-merger';

/** What a restore or save selects before its folder filter, and the folders that name its paths. */
export interface WholeChainSelection {
  readonly entries: ManifestEntry[];
  /** The first manifest that records a folder names it. */
  readonly folders: MailFolder[];
}

/**
 * How `restore -s` and `save -s` selected messages up to 7.6: every manifest of the chain read
 * first, then merged together. The reference the one-manifest-at-a-time fold is compared with.
 */
export function select_snapshot_from_whole_chain(
  all: readonly Manifest[],
  snapshot_id: string,
): WholeChainSelection {
  const target = all.find((manifest) => manifest.snapshot_id === snapshot_id)!;
  const cutoff = target.created_at.getTime();
  const older = all.filter(
    (m) => m.snapshot_id !== target.snapshot_id && m.created_at.getTime() <= cutoff,
  );
  const chain = [target, ...newest_first(older)];
  return { entries: merge_snapshot_entries(chain), folders: folders_of(chain) };
}

/** How `restore -m` and `save -m` selected them: every manifest of the mailbox read first. */
export function select_mailbox_from_whole_chain(
  all: readonly Manifest[],
  range: { readonly start_date?: Date; readonly end_date?: Date },
): WholeChainSelection & { readonly snapshot_count: number } {
  const mailbox = newest_first(all);
  const in_range = filter_manifests_by_date(mailbox, range.start_date, range.end_date);
  if (in_range.length === 0) return { snapshot_count: 0, entries: [], folders: [] };
  const before_range = mailbox.slice(mailbox.indexOf(in_range.at(-1)!) + 1);
  return {
    snapshot_count: in_range.length,
    entries: merge_snapshot_entries(in_range, before_range),
    folders: folders_of([...in_range, ...mailbox.filter((m) => !in_range.includes(m))]),
  };
}

function newest_first(manifests: readonly Manifest[]): Manifest[] {
  return [...manifests].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
}

function folders_of(manifests: readonly Manifest[]): MailFolder[] {
  const folders = new Map<string, MailFolder>();
  for (const folder of manifests.flatMap((manifest) => manifest.folders ?? [])) {
    if (!folders.has(folder.folder_id)) folders.set(folder.folder_id, folder);
  }
  return [...folders.values()];
}
