import { read_decrypted_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import { UnreadableContentError, type TenantContext } from '@wisecom/atlas-types';
import { assert_restored_content_matches } from '@/services/restore/restored-content-verifier';
import type { ManifestEntry } from '@wisecom/atlas-types';
import type { RestoreResult, RestoredMessageReport } from '@wisecom/atlas-types';
import {
  decrypt_and_parse_message,
  decrypt_and_parse_mime,
  sanitize_message_for_restore,
  build_restore_payload_from_mime,
  extract_folder_id_from_json,
} from '@/services/restore/restore-message-transformer';
import {
  restore_entry_attachments,
  restore_parsed_attachments,
} from '@/services/restore/restore-attachment-writer';
import type {
  AttachmentOutcomeUnknown,
  AttachmentRestoreResult,
} from '@/services/restore/restore-attachment-writer';
import {
  unknown_attachment_creates,
  unknown_message_create,
  unknown_single_message_result,
} from '@/services/restore/outcome-unknown-messages';
import {
  attachment_shortfall_warning,
  count_attachment_kinds,
} from '@/services/restore/restored-message-report';
import { read_entry_attachments } from '@/services/restore/stored-attachment-read';
import { ensure_subfolder } from '@/services/restore/folder-restore-planner';
import { resolve_folder_paths } from '@/services/shared/recorded-folder-catalog';
import type { RunFatalError } from '@wisecom/atlas-core/services/shared/error-classification/run-fatal-error';
import { refused_item } from '@wisecom/atlas-core/services/shared/restore-target/restore-write-refusals';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { RestoreRoot } from '@/services/restore/restore-destination';
import {
  target_mailbox_ref,
  type RestoreFolderTree,
  type RestoreWriteScope,
  type SingleMessageRestore,
} from '@/services/restore/mailbox-restore-run';

/** The folder_id of a legacy MIME entry, whose RFC 822 payload records no source folder. */
const UNKNOWN_FOLDER_ID = '__unknown__';

/** Creates one message via Graph from its stored payload, then uploads attachments. */
export async function restore_one_entry(
  scope: RestoreWriteScope,
  target_folder_id: string,
  entry: ManifestEntry,
): Promise<EntryRestoreOutcome> {
  if (entry.payload_format === 'mime') {
    return restore_mime_entry(scope, target_folder_id, entry);
  }
  return restore_json_entry(scope, target_folder_id, entry);
}

/**
 * What one entry produced: attachments uploaded, and the attachments that did not make it.
 *
 * The failures travel with the count because the message is already in the mailbox by the time an
 * attachment fails. Dropping them reported a restored message with zero attachments and no errors,
 * which reads as a message that simply had none (issue #341).
 */
export interface EntryRestoreOutcome {
  readonly att: number;
  readonly attachment_errors: string[];
  /** The attachments among `attachment_errors` whose create may have committed (issue #893). */
  readonly attachment_outcome_unknown: readonly AttachmentOutcomeUnknown[];
  readonly report: RestoredMessageReport;
  /** A refusal for the whole mailbox met while uploading the attachments; it ends the restore. */
  readonly refusal?: RunFatalError;
}

/** Builds the outcome of one created message from what it should hold and what was uploaded. */
function entry_outcome(
  object_id: string,
  target_message_id: string,
  target_folder_id: string,
  expected: readonly { readonly is_inline: boolean }[],
  result?: AttachmentRestoreResult,
): EntryRestoreOutcome {
  const uploaded = result?.uploaded ?? { file: 0, inline: 0 };
  const attachment_errors = result?.errors ?? [];
  return {
    ...(result?.refusal !== undefined && { refusal: result.refusal }),
    att: uploaded.file + uploaded.inline,
    attachment_errors,
    attachment_outcome_unknown: result?.outcome_unknown ?? [],
    report: {
      object_id,
      target_message_id,
      target_folder_id,
      attachments_expected: count_attachment_kinds(expected),
      attachments_uploaded: uploaded,
      attachments_failed: attachment_errors.length,
    },
  };
}

/**
 * Restores a Graph JSON entry. Its attachments are read from storage first, so a message is only
 * created once nothing but Graph can keep them from it (issue #1230).
 */
async function restore_json_entry(
  scope: RestoreWriteScope,
  target_folder_id: string,
  entry: ManifestEntry,
): Promise<EntryRestoreOutcome> {
  const json = await decrypt_and_parse_message(scope.ctx, entry);
  const sanitized = sanitize_message_for_restore(json, entry);
  const expected = entry.attachments ?? [];
  const reads = await read_entry_attachments(scope.ctx, expected);
  const new_msg_id = await scope.restore_connector.create_message(
    target_mailbox_ref(scope),
    target_folder_id,
    sanitized,
  );

  if (expected.length === 0)
    return entry_outcome(entry.object_id, new_msg_id, target_folder_id, expected);
  const result = await restore_entry_attachments(scope, new_msg_id, reads);
  return entry_outcome(entry.object_id, new_msg_id, target_folder_id, expected, result);
}

/**
 * Restores a MIME entry by parsing the stored RFC 5322 bytes and feeding the
 * normal JSON create path. Graph's MIME import is not used: imported messages
 * are always drafts and the flag cannot be cleared. Attachments are embedded
 * in the blob, so they come from the parse rather than from storage.
 */
async function restore_mime_entry(
  scope: RestoreWriteScope,
  target_folder_id: string,
  entry: ManifestEntry,
): Promise<EntryRestoreOutcome> {
  const parsed = await decrypt_and_parse_mime(scope.ctx, entry);
  const new_msg_id = await scope.restore_connector.create_message(
    target_mailbox_ref(scope),
    target_folder_id,
    build_restore_payload_from_mime(parsed, entry),
  );

  if (parsed.attachments.length === 0)
    return entry_outcome(entry.object_id, new_msg_id, target_folder_id, []);

  const result = await restore_parsed_attachments(scope, new_msg_id, parsed.attachments);
  return entry_outcome(entry.object_id, new_msg_id, target_folder_id, parsed.attachments, result);
}

/**
 * Restores a single message with its attachments under an opened restore root. No dashboard
 * needed. Writes go through `root.connector`, so a chosen destination also reuses the source
 * folder levels beneath it. `run.recorded_folders` name the source folder as the backup recorded it.
 */
export async function restore_single_message(
  run: SingleMessageRestore,
  root: RestoreRoot,
): Promise<RestoreResult> {
  const { ctx, entry, snapshot_id } = run;
  const folder_id = await resolve_source_folder_id(ctx, entry);

  const named = folder_id === UNKNOWN_FOLDER_ID ? [] : [{ ...entry, folder_id }];
  const folder_map = await resolve_folder_paths(
    {
      connector: run.connector,
      tenant_id: run.tenant_id,
      owner_id: run.source_mailbox,
      recorded_folders: run.recorded_folders,
    },
    named,
  );
  const tree: RestoreWriteScope & RestoreFolderTree = {
    ctx,
    restore_connector: root.connector,
    tenant_id: run.tenant_id,
    target_mailbox: run.target_mailbox,
    root: root.folder,
    folder_map,
    created_folders: new Map<string, string>(),
  };
  const target_fid = await ensure_subfolder(tree, folder_id);

  let outcome: EntryRestoreOutcome;
  try {
    outcome = await restore_one_entry(tree, target_fid, entry);
  } catch (err) {
    // A create that may have committed is reported on the result, not thrown (issue #893).
    const line = `${entry.object_id}: ${err instanceof Error ? err.message : String(err)}`;
    const unknown = unknown_message_create(entry.object_id, target_fid, line, err);
    // A mailbox that just accepted the restore folder refused this message alone (issue #1161).
    if (unknown === undefined) throw root.created ? refused_item(err) : err;
    return unknown_single_message_result(snapshot_id, root.folder.display_name, unknown);
  }
  const att_count = outcome.att;
  const shortfall = attachment_shortfall_warning(outcome.report);

  logger.success(`Restored 1 message${att_count > 0 ? ` + ${att_count} attachments` : ''}`);
  for (const failure of outcome.attachment_errors) logger.warn(`Attachment failed: ${failure}`);
  if (outcome.refusal !== undefined) throw outcome.refusal;
  return {
    snapshot_id,
    restored_count: 1,
    attachment_count: att_count,
    error_count: 0,
    attachment_error_count: outcome.attachment_errors.length,
    errors: outcome.attachment_errors,
    verification_warnings: shortfall ? [shortfall] : [],
    messages: [outcome.report],
    restore_folder_name: root.folder.display_name,
    outcome_unknown: unknown_attachment_creates(
      entry.object_id,
      target_fid,
      outcome.attachment_outcome_unknown,
      '',
    ),
    interrupted: false,
  };
}

/**
 * Resolves the source folder of an entry. MIME entries always carry
 * `folder_id` from backup; only legacy JSON manifests need the payload
 * decrypted to recover `parentFolderId`.
 */
async function resolve_source_folder_id(ctx: TenantContext, entry: ManifestEntry): Promise<string> {
  if (entry.folder_id) return entry.folder_id;
  if (entry.payload_format === 'mime') return UNKNOWN_FOLDER_ID;
  return extract_folder_id_from_json(await decrypt_and_parse_message(ctx, entry));
}

/**
 * Backfills `folder_id` on legacy manifest entries so a folder filter can match them.
 *
 * MIME entries are left alone. They hold raw RFC 822 bytes, so decrypting one and parsing it as
 * JSON throws, and because this runs before any per-entry error handling a single such entry took
 * the whole restore or export with it (issue #205). RFC 822 records no folder, so there is nothing
 * cheap to recover: they stay unresolved, and `filter_entries_by_folder_name` already drops entries
 * without a `folder_id`.
 *
 * A damaged entry stays unresolved the same way. A storage failure propagates: swallowed, it left
 * the entries out of a filtered run as if they were in another folder (issue #1209).
 */
export async function backfill_missing_folder_ids(
  ctx: TenantContext,
  entries: ManifestEntry[],
): Promise<void> {
  const missing = entries.filter((e) => !e.folder_id);
  if (missing.length === 0) return;

  const json_entries = missing.filter((e) => e.payload_format !== 'mime');
  const mime_count = missing.length - json_entries.length;
  if (mime_count > 0) {
    logger.warn(
      `${mime_count} legacy MIME ${mime_count === 1 ? 'entry carries' : 'entries carry'} no ` +
        'folder_id, so a folder filter cannot match them: RFC 822 does not record the source folder.',
    );
  }
  if (json_entries.length === 0) return;

  logger.info(`Backfilling folder_id for ${json_entries.length} legacy entries...`);
  for (const entry of json_entries) {
    // ManifestEntry types folder_id readonly and this backfill fills it in place, so the write
    // needs a mutable view of that one field.
    const writable: { folder_id?: string } = entry;
    try {
      writable.folder_id = await recover_folder_id(ctx, entry);
    } catch (err) {
      // One unreadable payload must not abort a run that can still handle every other entry.
      if (!(err instanceof UnreadableContentError)) throw err;
      logger.warn(
        `Could not recover folder_id for ${entry.object_id}, excluding it from the folder ` +
          `filter: ${err.message}`,
      );
    }
  }
}

/**
 * Reads the source folder from an entry's stored Graph JSON. Damage to the entry throws an
 * `UnreadableContentError`; any other storage error propagates.
 */
async function recover_folder_id(ctx: TenantContext, entry: ManifestEntry): Promise<string> {
  const plaintext = await read_decrypted_content(ctx, entry.storage_key);
  try {
    assert_restored_content_matches(`message ${entry.object_id}`, plaintext, entry.checksum);
    return extract_folder_id_from_json(
      JSON.parse(plaintext.toString('utf-8')) as Record<string, unknown>,
    );
  } catch (err) {
    throw new UnreadableContentError(err instanceof Error ? err.message : String(err), {
      cause: err,
    });
  }
}

/** Logs a human-readable summary line after a batch restore completes. */
export function log_restore_summary(
  restored: number,
  attachments: number,
  errors: number,
  start: number,
): void {
  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  logger.info(`${restored} restored, ${attachments} attachments, ${errors} errors -- ${elapsed}s`);
}
