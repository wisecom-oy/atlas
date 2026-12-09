/**
 * Settles an upload whose committing chunk ended without a clear answer by reading the target.
 *
 * The committing chunk of an attachment upload session is sent once (issue #891), so a timeout or
 * a `5xx` on it leaves the attachment possibly present, and the restore used to report it as an
 * unknown outcome for the operator to check by hand. A restore uploads into a message or event it
 * owns, one attachment at a time, so it can make that check itself: it counts the attachments of
 * that name before the upload, and when the commit ends ambiguously it reads the count again, up to
 * four times over about 30 s. A higher count means the commit landed and the upload succeeded. An
 * unchanged count, or a read that fails, keeps the `UploadCommitUnknownError`, since Exchange may
 * still finish the commit after the last read. Nothing is ever sent again.
 */
import { get_active_abort_signal } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { UploadCommitUnknownError } from '@wisecom/atlas-types';
import { sleep } from '@/attempt/graph-attempt-cancellation';
import { describe_graph_error } from '@/retry/graph-request-error-handler';

/** Waits before each read of the target after an ambiguous commit: four reads, about 30 s in all. */
export const COMMIT_CHECK_DELAYS_MS: readonly number[] = [0, 5_000, 10_000, 15_000];

/** Counts the items in the target that the upload would add one to, such as attachments by name. */
export type CommittedItemCounter = () => Promise<number>;

/** What an upload creates, and how to count it in the target. */
export interface CommitCheckTarget {
  /** Names the item in the log line, such as `attachment "Report.docx"`. */
  readonly label: string;
  readonly count_items: CommittedItemCounter;
}

/**
 * Runs `upload`, and when its committing chunk ends ambiguously, reads the target to learn whether
 * the item was created. `count_items` must count only what this upload can add to, in a target no
 * other writer changes while it runs.
 *
 * @throws UploadCommitUnknownError when the item did not appear in any read of the target.
 * @throws any other failure of the upload unchanged.
 */
export async function upload_confirming_commit(
  target: CommitCheckTarget,
  upload: () => Promise<void>,
  delays_ms: readonly number[] = COMMIT_CHECK_DELAYS_MS,
): Promise<void> {
  const before = await count_before_upload(target.count_items);
  try {
    await upload();
  } catch (err) {
    if (!(err instanceof UploadCommitUnknownError) || before === undefined) throw err;
    if (!(await commit_appeared(target.count_items, before, delays_ms))) throw err;
    logger.info(
      `The final upload chunk of ${target.label} ended with ${describe_graph_error(err.cause)}, ` +
        'and a read of the target shows Microsoft 365 committed it',
    );
  }
}

/** The count before the upload, or undefined when it cannot be read and no check is possible. */
async function count_before_upload(count_items: CommittedItemCounter): Promise<number | undefined> {
  try {
    return await count_items();
  } catch (err) {
    logger.debug(`Upload commit check disabled, the target did not read: ${String(err)}`);
    return undefined;
  }
}

/** Whether a read after each delay finds more items than `before`; false once a read fails. */
async function commit_appeared(
  count_items: CommittedItemCounter,
  before: number,
  delays_ms: readonly number[],
): Promise<boolean> {
  for (const delay_ms of delays_ms) {
    try {
      await sleep(delay_ms, get_active_abort_signal());
      if ((await count_items()) > before) return true;
    } catch (err) {
      logger.debug(`Upload commit check stopped, the target did not read: ${String(err)}`);
      return false;
    }
  }
  return false;
}
