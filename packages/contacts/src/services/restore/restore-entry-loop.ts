import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import {
  list_target_once,
  type TargetListings,
} from '@wisecom/atlas-core/services/shared/restore-target/target-listing-once';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { ContactManifestEntry, OperationControlOptions } from '@wisecom/atlas-types';

import {
  type EntryOutcome,
  restore_entry,
  type RestoreWriteDeps,
} from '@/services/restore/restore-contact-writer';
import {
  index_target_contacts,
  type TargetFolderContacts,
} from '@/services/restore/target-folder-contacts';
import { error_message } from '@/services/shared/error-message';
import { is_run_fatal } from '@/services/shared/run-fatal-error';

function describe_entry(entry: ContactManifestEntry): string {
  return entry.display_name ? `${entry.display_name} (${entry.contact_id})` : entry.contact_id;
}

/** The photo a restored contact left out, as one line; none for a skipped or complete contact. */
function photo_error_lines(entry: ContactManifestEntry, outcome: EntryOutcome): string[] {
  if (outcome.status !== 'restored' || outcome.photo_error === undefined) return [];
  return [
    `Contact ${describe_entry(entry)} restored without its photo: ${error_message(outcome.photo_error)}`,
  ];
}

export interface RestoreLoopOutcome {
  readonly processed: number;
  readonly restored: number;
  readonly skipped: number;
  readonly errors: string[];
  readonly interrupted: boolean;
}

/** Run-wide lookups shared by every entry. */
interface RestoreScope {
  readonly target_by_source: ReadonlyMap<string, string>;
  /** Every contact id in the snapshot. */
  readonly snapshot_ids: ReadonlySet<string>;
  /** What each target folder holds, or why it could not be listed, loaded once per folder. */
  readonly listings: TargetListings<TargetFolderContacts>;
}

/**
 * Loads what a target folder already holds once, reused for every entry that targets it. A
 * listing that failed is not repeated: every entry of that folder fails with it (issue #886).
 */
async function existing_contacts_for(
  deps: RestoreWriteDeps,
  folder_id: string,
  scope: RestoreScope,
): Promise<TargetFolderContacts> {
  return list_target_once(
    scope.listings,
    folder_id,
    'the contacts in the target folder',
    async () =>
      index_target_contacts(
        await deps.connector.list_folder_contacts(
          deps.tenant_id,
          deps.target_mailbox_id,
          folder_id,
        ),
        scope.snapshot_ids,
      ),
  );
}

/**
 * Restores one entry into the target folder its source folder was mapped to, and records a
 * created contact's source id so a later entry with the same id in this run is skipped.
 */
async function restore_mapped_entry(
  deps: RestoreWriteDeps,
  entry: ContactManifestEntry,
  scope: RestoreScope,
): Promise<EntryOutcome> {
  const folder_id = scope.target_by_source.get(entry.folder_id);
  if (folder_id === undefined) throw new Error('source folder was not mapped to a target folder');
  const existing = await existing_contacts_for(deps, folder_id, scope);
  const outcome = await restore_entry(deps, entry, folder_id, existing);
  if (outcome.status === 'restored') existing.source_ids.add(entry.contact_id);
  return outcome;
}

/**
 * Restores the given manifest entries in order. A failed entry is recorded and the run continues;
 * auth and licence failures end the run. Interruption is checked before each entry.
 *
 * `snapshot_contact_ids` holds every contact id of the snapshot, not only the entries restored: an
 * original contact the snapshot holds is matched by id, never by content, whichever entries a
 * selected-contact restore picked.
 */
export async function restore_all_entries(
  deps: RestoreWriteDeps,
  entries: readonly ContactManifestEntry[],
  snapshot_contact_ids: ReadonlySet<string>,
  target_by_source: ReadonlyMap<string, string>,
  control: OperationControlOptions,
): Promise<RestoreLoopOutcome> {
  const scope: RestoreScope = {
    target_by_source,
    snapshot_ids: snapshot_contact_ids,
    listings: new Map(),
  };
  const errors: string[] = [];
  let processed = 0;
  let restored = 0;
  let skipped = 0;
  let interrupted = false;

  for (const entry of entries) {
    if (control.should_interrupt?.() === true || control.abort_signal?.aborted === true) {
      interrupted = true;
      break;
    }
    processed += 1;
    try {
      const outcome = await restore_mapped_entry(deps, entry, scope);
      if (outcome.status === 'skipped') skipped += 1;
      else restored += 1;
      append_all(errors, photo_error_lines(entry, outcome));
    } catch (err) {
      if (is_run_fatal(err)) throw err;
      // A write cut short by cancellation is the run stopping. A write that landed anyway is
      // found by its source tag on the next restore (issue #673).
      if (is_active_run_cancelled()) {
        interrupted = true;
        break;
      }
      errors.push(`Contact ${describe_entry(entry)} failed to restore: ${error_message(err)}`);
    }
    emit_operation_progress(control, {
      operation: 'restore',
      workload: 'contacts',
      phase: 'processing',
      processed,
      total: entries.length,
    });
  }

  return { processed, restored, skipped, errors, interrupted };
}
