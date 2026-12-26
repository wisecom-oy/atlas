import type { OperationCost } from '@/domain/graph/cost';
import type { TransferProgressReporter } from '@/ports/shared/transfer-progress.port';
import type { OperationControlOptions } from '@/ports/atlas/progress-event.port';
import type { ChainReadOptions, ChainReadReport } from '@/ports/shared/chain-read.port';

/** Attachments counted by how Graph presents them: listed as files, or embedded in the body. */
export interface AttachmentKindCounts {
  readonly file: number;
  readonly inline: number;
}

/**
 * One message created in the target mailbox: attachment accounting and the Graph ids of the new
 * message and its folder. Counts and ids only, never names or content.
 *
 * `object_id` is the source message in the snapshot. `target_message_id` and `target_folder_id`
 * let a host read the created message back from the target mailbox and compare what Graph stored
 * with the counts above (issue #569).
 *
 * `expected` is what the snapshot holds for the entry (the manifest's attachment list for a JSON
 * entry, the parsed MIME parts for a MIME entry), so a restore that drops or misfiles attachments
 * is visible per message rather than only as a run-wide total (issue #475).
 */
export interface RestoredMessageReport {
  readonly object_id: string;
  readonly target_message_id: string;
  readonly target_folder_id: string;
  readonly attachments_expected: AttachmentKindCounts;
  readonly attachments_uploaded: AttachmentKindCounts;
  readonly attachments_failed: number;
}

/**
 * A message whose create, or whose attachment's create, ended without a clear answer, so it may
 * exist in the target (issue #893). Its line is in `errors` too; this names which errors those are.
 */
export interface OutcomeUnknownMessage {
  /** The source message in the snapshot. */
  readonly object_id: string;
  /** The target folder the message was created in, or was being created in. */
  readonly target_folder_id: string;
  /** The attachment whose create is unknown, when the message itself was created. */
  readonly attachment_name?: string | undefined;
  /** The line reported for it in `errors`. */
  readonly error: string;
}

export interface RestoreResult extends ChainReadReport {
  readonly snapshot_id: string;
  readonly restored_count: number;
  readonly attachment_count: number;
  /**
   * Messages that were not restored. A folder that could not be created counts as every message
   * it held, though it has one line in `errors`.
   */
  readonly error_count: number;
  readonly attachment_error_count: number;
  readonly errors: string[];
  readonly verification_warnings: string[];
  /** One report per message that was created in the target mailbox, in restore order. */
  readonly messages: RestoredMessageReport[];
  readonly restore_folder_name: string;
  /**
   * Messages and attachments whose create may have committed although it failed: a `5xx`, a
   * timeout or a dropped connection after the request was sent. Check the target before restoring
   * them again. Graph's refusals (`400`, `403`, `404`, `409`, `413`) are never listed here.
   */
  readonly outcome_unknown: OutcomeUnknownMessage[];
  /** Graph API cost for this operation. Present when called via the SDK; absent via CLI. */
  readonly graph_cost?: OperationCost;
  readonly interrupted: boolean;
}

export interface RestoreOptions extends OperationControlOptions, ChainReadOptions {
  readonly folder_name?: string;
  readonly message_ref?: string;
  readonly target_mailbox?: string;
  /**
   * Folder path under the top of the target mailbox to restore into, `/` between levels, e.g.
   * `Recovered/2026-03 incident`. Each level is reused when it exists and created when it does
   * not. Absent means a generated `Restore-{timestamp}` folder at the top of the mailbox.
   */
  readonly destination?: string;
  /**
   * Also restore items captured from Recoverable Items. Off by default: an
   * ordinary restore must not resurrect mail somebody deleted, or mail kept
   * only because a hold retained it (issue #141).
   */
  readonly include_recoverable_items?: boolean;
  readonly start_date?: Date;
  readonly end_date?: Date;
  /** CLI presenter hook; when absent the service reports progress nowhere. */
  readonly create_progress?: (
    folders: { name: string; total_items: number }[],
  ) => TransferProgressReporter;
}

export interface RestoreUseCase {
  restore_snapshot(
    tenant_id: string,
    snapshot_id: string,
    options?: RestoreOptions,
  ): Promise<RestoreResult>;
  restore_mailbox(
    tenant_id: string,
    owner_id: string,
    options?: RestoreOptions,
  ): Promise<RestoreResult>;
}
