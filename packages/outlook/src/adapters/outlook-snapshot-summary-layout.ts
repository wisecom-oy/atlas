import type {
  MailboxPurpose,
  Manifest,
  OutlookSnapshotSummary,
  SnapshotSummary,
} from '@wisecom/atlas-types';
import {
  parse_stored_object_lock,
  summarize_manifest_object_lock,
} from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import {
  optional_string,
  stored_count,
  summary_link,
  type SnapshotSummaryLayout,
} from '@wisecom/atlas-core/services/shared/snapshot-summary/snapshot-summary-layout';
import {
  OUTLOOK_MANIFEST_PREFIX,
  outlook_manifest_key,
  read_outlook_manifest,
} from '@/adapters/outlook-manifest-reader';
import {
  build_outlook_aggregates,
  parse_outlook_aggregates,
} from '@/services/catalog/snapshot-aggregates';
import {
  complete_chain_counts_for_read,
  complete_chain_counts_for_write,
} from '@/services/catalog/chain-counts';
import { delete_outlook_id_sets } from '@/services/catalog/snapshot-id-sets';

/** Directory of the per-mailbox manifest pointers, which the summary index sits beside. */
export const OUTLOOK_MANIFEST_POINTER_PREFIX = '_meta/outlook-manifests';

const MAILBOX_PURPOSES: readonly MailboxPurpose[] = [
  'user',
  'linked',
  'shared',
  'room',
  'equipment',
  'others',
];

/** Key of a mailbox's snapshot summary index, beside its `latest.json` pointer. */
export function outlook_summary_key(owner_id: string): string {
  return `${OUTLOOK_MANIFEST_POINTER_PREFIX}/owners/${owner_id}/summary.json`;
}

/** How the Outlook workload keeps its per-mailbox snapshot summary index (#625). */
export const OUTLOOK_SUMMARY_LAYOUT: SnapshotSummaryLayout<Manifest, OutlookSnapshotSummary> = {
  label: 'Outlook',
  summary_key: outlook_summary_key,
  manifest_prefix: (owner_id) => `${OUTLOOK_MANIFEST_PREFIX}/${owner_id}/`,
  manifest_root_prefix: `${OUTLOOK_MANIFEST_PREFIX}/`,
  manifest_key: outlook_manifest_key,
  read_manifest: read_outlook_manifest,
  summarize: summarize_outlook_manifest,
  parse_details: parse_outlook_summary,
  is_current: is_current_outlook_row,
  // The hashed message IDs live in one object per snapshot, so the summary does not grow with the
  // mailbox; each row carries its chain's message count instead (#921).
  complete_rows: (ctx, owner_id, rows, persist) =>
    persist
      ? complete_chain_counts_for_write(ctx, owner_id, rows, read_outlook_manifest)
      : complete_chain_counts_for_read(ctx, owner_id, rows, read_outlook_manifest),
  forget_rows: delete_outlook_id_sets,
};

/**
 * A row is current when it has aggregates and either its chain count (#921) or, written before
 * that, its inline hashed IDs to compute one from.
 */
function is_current_outlook_row(summary: OutlookSnapshotSummary): boolean {
  if (summary.aggregates === undefined) return false;
  return summary.chain_object_count !== undefined || summary.aggregates.object_ids !== undefined;
}

/** Builds the summary row recorded for an Outlook manifest. */
export function summarize_outlook_manifest(
  manifest: Manifest,
  manifest_key: string,
): OutlookSnapshotSummary {
  const object_lock = summarize_manifest_object_lock(manifest.object_lock);
  return {
    snapshot_id: manifest.snapshot_id,
    created_at: manifest.created_at,
    manifest_key,
    entry_count: manifest.entries.length,
    total_size_bytes: manifest.total_size_bytes,
    owner_id: manifest.owner_id,
    owner_email: manifest.owner_email,
    owner_display_name: manifest.owner_display_name,
    mailbox_purpose: manifest.mailbox_purpose,
    total_objects: manifest.total_objects,
    removed_count: manifest.removed_object_ids?.length ?? 0,
    ...summary_link(manifest.builds_on),
    ...(object_lock ? { object_lock } : {}),
    aggregates: build_outlook_aggregates(manifest),
  };
}

/** Reads a stored Outlook row's mailbox fields; undefined when any is malformed. */
function parse_outlook_summary(
  row: Readonly<Record<string, unknown>>,
  common: SnapshotSummary,
): OutlookSnapshotSummary | undefined {
  const owner_id = optional_string(row, 'owner_id');
  const owner_email = optional_string(row, 'owner_email');
  const owner_display_name = optional_string(row, 'owner_display_name');
  const purpose = optional_string(row, 'mailbox_purpose');
  const total_objects = stored_count(row, 'total_objects');
  const removed_count = stored_count(row, 'removed_count');
  const chain_object_count = stored_count(row, 'chain_object_count');
  const object_lock = parse_stored_object_lock(row.object_lock);
  const aggregates = parse_outlook_aggregates(row.aggregates);
  if (typeof owner_id !== 'string' || owner_email === null || owner_display_name === null) {
    return undefined;
  }
  if (purpose === null || (purpose !== undefined && !is_mailbox_purpose(purpose))) return undefined;
  if (total_objects === undefined || removed_count === undefined || object_lock === null) {
    return undefined;
  }
  if (aggregates === null) return undefined;
  if (row.chain_object_count !== undefined && chain_object_count === undefined) return undefined;
  return {
    ...common,
    owner_id,
    owner_email,
    owner_display_name,
    mailbox_purpose: purpose,
    total_objects,
    removed_count,
    ...(object_lock ? { object_lock } : {}),
    ...(aggregates ? { aggregates } : {}),
    ...(chain_object_count === undefined ? {} : { chain_object_count }),
  };
}

function is_mailbox_purpose(value: string): value is MailboxPurpose {
  return (MAILBOX_PURPOSES as readonly string[]).includes(value);
}
