import type { FolderStatus, MailboxConnector, MailboxRef, MailFolder } from '@wisecom/atlas-types';
import {
  describe_peek_error,
  rethrow_if_peek_fatal,
} from '@wisecom/atlas-core/services/shared/status-peek/status-peek-error';
import { STATUS_PEEK_MAX_PAGES } from '@wisecom/atlas-core/services/shared/status-peek/status-peek-limits';
import { logger } from '@wisecom/atlas-core/utils/logger';

/**
 * Messages per delta page during a status peek. Delta pages carry message bodies, so this stays
 * well below the backup page size while keeping a typical incremental to one or two requests.
 */
export const STATUS_PEEK_PAGE_SIZE = 50;

/** Reads a folder's pending delta, up to the page cap, without saving the advanced link. */
export async function peek_folder_delta(
  connector: MailboxConnector,
  mailbox: MailboxRef,
  folder: MailFolder,
  delta_link: string,
): Promise<FolderStatus> {
  let pending_new = 0;
  let stopped_at_cap = false;

  const result = await connector.fetch_delta(
    mailbox,
    folder.folder_id,
    delta_link,
    (page_num, _total, page_messages) => {
      pending_new += page_messages.length;
      stopped_at_cap = page_num >= STATUS_PEEK_MAX_PAGES;
      return !stopped_at_cap;
    },
    STATUS_PEEK_PAGE_SIZE,
  );

  const pending_removed = result.removed_ids.length;
  // Only the final page carries a delta link, so a cap that landed on it lost nothing.
  const pending_capped = stopped_at_cap && result.delta_link === '';
  return {
    folder_id: folder.folder_id,
    folder_name: folder.folder_path,
    has_backup: true,
    pending_new,
    pending_removed,
    pending_capped,
    checkpoint_expired: result.delta_reset,
    // A delta page can be empty before the final one, so a capped read that counted nothing has not
    // shown that nothing is pending (issue #1141). Neither has the full read that replaces a
    // rejected link: it lists what the folder holds now, not what left it since (issue #1212).
    is_up_to_date:
      pending_new === 0 && pending_removed === 0 && !pending_capped && !result.delta_reset,
  };
}

/**
 * Peeks one folder, rethrowing failures that apply to the whole mailbox and recording any other
 * failure on the folder's row so it reads as an error rather than as pending changes.
 */
export async function peek_folder_or_record_error(
  connector: MailboxConnector,
  mailbox: MailboxRef,
  folder: MailFolder,
  delta_link: string,
): Promise<FolderStatus> {
  try {
    return await peek_folder_delta(connector, mailbox, folder, delta_link);
  } catch (err) {
    rethrow_if_peek_fatal(err);
    const peek_error = describe_peek_error(err);
    logger.warn(`Status peek failed for folder ${folder.folder_path}: ${peek_error}`);
    return {
      folder_id: folder.folder_id,
      folder_name: folder.folder_path,
      has_backup: true,
      pending_new: 0,
      pending_removed: 0,
      pending_capped: false,
      checkpoint_expired: false,
      is_up_to_date: false,
      peek_error,
    };
  }
}
