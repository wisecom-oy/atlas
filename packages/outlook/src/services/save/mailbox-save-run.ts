import type {
  OperationControlOptions,
  SaveOptions,
  TenantContext,
  TransferProgressReporter,
} from '@wisecom/atlas-types';
import type { ArchiveTarget } from '@/services/save/save-zip-writer';

/**
 * What one save reads and writes, fixed before its entries are grouped into folders: the mailbox,
 * the snapshot it reports, the caller's options, and the archive it writes.
 */
export interface MailboxSaveScope {
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly owner_id: string;
  readonly snapshot_id: string;
  readonly options: SaveOptions;
  readonly target: ArchiveTarget;
  /** The archive's path, or empty for a stream target. */
  readonly output_path: string;
}

/** What one save into an archive holds unchanged from its first folder to its last. */
export interface MailboxSaveRun {
  readonly ctx: TenantContext;
  readonly snapshot_id: string;
  readonly target: ArchiveTarget;
  readonly output_path: string;
  /** POSIX mode of the published file; owner-only when absent. */
  readonly output_mode?: number | undefined;
  readonly skip_integrity: boolean;
  /** The archive folder path of each source folder, by folder id. */
  readonly folder_map: Map<string, string>;
  readonly dashboard: TransferProgressReporter;
  readonly control: OperationControlOptions;
}
