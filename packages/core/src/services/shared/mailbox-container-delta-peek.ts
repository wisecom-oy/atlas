import type { LatestReadableManifest } from '@wisecom/atlas-types';
import { cursor_describes_head } from '@/services/shared/delta-cursor-binding';
import { describe_peek_error, rethrow_if_peek_fatal } from '@/services/shared/status-peek-error';
import { logger } from '@/utils/logger';

/**
 * The status peek Calendar and Contacts share. Both keep one delta link per container (a calendar
 * or a contact folder) in a cursor, and their connectors read a container's whole delta in one call.
 */

/** A calendar or contact folder whose pending delta a status peek counts. */
export interface DeltaPeekContainer {
  readonly id: string;
  readonly name: string;
}

/** The part of a container's delta read that a peek counts. */
export interface DeltaPeekChanges {
  readonly upserted: readonly unknown[];
  readonly removed_ids: readonly string[];
}

/** One container's peek outcome, before the workload renames its id and name fields. */
export interface DeltaContainerPeek extends DeltaPeekContainer {
  readonly has_backup: boolean;
  readonly pending_new: number;
  readonly pending_removed: number;
  readonly is_up_to_date: boolean;
  /** `<ErrorClass>: <message>` when the delta read failed; the container then reports not up to date. */
  readonly peek_error?: string | undefined;
}

/** What a container peek reads: the containers, their resumable links, and the delta call. */
export interface DeltaContainerPeekInput {
  readonly containers: readonly DeltaPeekContainer[];
  readonly delta_link_by_id: Readonly<Record<string, string>>;
  /** Reads a container's changes since `delta_link`. The caller never persists the link it returns. */
  readonly fetch_delta: (container_id: string, delta_link: string) => Promise<DeltaPeekChanges>;
  /** `calendar` or `contact folder`, for the warning a failed peek logs. */
  readonly item_label: string;
}

/** The totals a status result reports over its container rows. */
export interface DeltaPeekSummary {
  readonly is_up_to_date: boolean;
  readonly total_pending_changes: number;
}

/**
 * The cursor links the next incremental backup would resume from, by the rule Calendar and
 * Contacts backups apply: none while a newer manifest is unreadable, since that run reads every
 * container in full (#631), and none once the cursor outlived its snapshot (#703, #704).
 */
export function resumable_container_links(
  links: Readonly<Record<string, string>> | undefined,
  cursor_snapshot_id: string | undefined,
  latest: LatestReadableManifest<{ readonly snapshot_id: string }>,
): Readonly<Record<string, string>> {
  if (latest.unreadable_keys.length > 0) return {};
  if (!cursor_describes_head(cursor_snapshot_id, latest.manifest?.snapshot_id)) return {};
  return links ?? {};
}

/**
 * Peeks every container in order, one at a time. A container without a link reports as never
 * backed up, the way Outlook status reports a folder with no saved delta link.
 */
export async function peek_delta_containers(
  input: DeltaContainerPeekInput,
): Promise<DeltaContainerPeek[]> {
  const rows: DeltaContainerPeek[] = [];
  for (const container of input.containers) {
    const delta_link = input.delta_link_by_id[container.id];
    rows.push(
      delta_link === undefined
        ? never_backed_up_container(container)
        : await peek_one_container(input, container, delta_link),
    );
  }
  return rows;
}

/** Totals the rows. A failed or never backed up container makes the owner not up to date. */
export function summarize_delta_peeks(rows: readonly DeltaContainerPeek[]): DeltaPeekSummary {
  return {
    is_up_to_date: rows.every((row) => row.is_up_to_date),
    total_pending_changes: rows.reduce(
      (sum, row) => sum + row.pending_new + row.pending_removed,
      0,
    ),
  };
}

/** The row for a container with no resumable delta link: the next backup reads it in full. */
function never_backed_up_container(container: DeltaPeekContainer): DeltaContainerPeek {
  const { id, name } = container;
  return { id, name, has_backup: false, pending_new: 0, pending_removed: 0, is_up_to_date: false };
}

/**
 * Peeks one container, rethrowing a failure no other container can escape and recording any other
 * on the row, so a Graph error reads as an error rather than as pending changes.
 */
async function peek_one_container(
  input: DeltaContainerPeekInput,
  container: DeltaPeekContainer,
  delta_link: string,
): Promise<DeltaContainerPeek> {
  const row = { id: container.id, name: container.name, has_backup: true };
  try {
    const changes = await input.fetch_delta(container.id, delta_link);
    const pending_new = changes.upserted.length;
    const pending_removed = changes.removed_ids.length;
    return {
      ...row,
      pending_new,
      pending_removed,
      is_up_to_date: pending_new === 0 && pending_removed === 0,
    };
  } catch (err) {
    rethrow_if_peek_fatal(err);
    const peek_error = describe_peek_error(err);
    logger.warn(`Status peek failed for ${input.item_label} ${container.name}: ${peek_error}`);
    return { ...row, pending_new: 0, pending_removed: 0, is_up_to_date: false, peek_error };
  }
}
