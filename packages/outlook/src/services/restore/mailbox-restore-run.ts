import type {
  MailboxConnector,
  Manifest,
  ManifestEntry,
  OperationControlOptions,
  RestoreConnector,
  RestoreOptions,
  TenantContext,
  TransferProgressReporter,
} from '@wisecom/atlas-types';

/** The mailbox a restore writes into, and the connector it writes through. */
export interface RestoreTarget<TConnector extends RestoreConnector = RestoreConnector> {
  readonly restore_connector: TConnector;
  readonly tenant_id: string;
  readonly target_mailbox: string;
}

/** A restore target that also reads the stored payloads it restores. */
export interface RestoreWriteScope extends RestoreTarget {
  readonly ctx: TenantContext;
}

/** A restore's write scope with where it reports progress: what restoring one folder needs. */
export interface RestoreProgressScope extends RestoreWriteScope {
  readonly dashboard: TransferProgressReporter;
  readonly control: OperationControlOptions;
}

/**
 * The restore-side folder tree: the root the source folders are nested under, the source folder
 * paths by id, and the restore-side folders created so far, cached by source id and by path.
 */
export interface RestoreFolderTree extends RestoreTarget {
  readonly root: { readonly folder_id: string };
  readonly folder_map: Map<string, string>;
  readonly created_folders: Map<string, string>;
}

/**
 * What one restore reads and writes, fixed before its entries are resolved into folders: the
 * source and target mailboxes, the snapshot it reports, and the caller's options.
 */
export interface MailboxRestoreScope {
  readonly ctx: TenantContext;
  readonly tenant_id: string;
  readonly source_mailbox: string;
  readonly target_mailbox: string;
  readonly snapshot_id: string;
  readonly options: RestoreOptions;
}

/** Everything one single-message restore needs: where it reads, what it restores, where it writes. */
export interface SingleMessageRestoreRun extends MailboxRestoreScope {
  readonly connector: MailboxConnector;
  readonly restore_connector: RestoreConnector;
  readonly entry: ManifestEntry;
  readonly manifests: readonly Manifest[];
}

/**
 * What restoring the one message reads from its run: everything but the restore connector and the
 * options, which opening the restore root has already used.
 */
export type SingleMessageRestore = Omit<SingleMessageRestoreRun, 'restore_connector' | 'options'>;

/**
 * What one batch restore holds unchanged from its first folder to its last, once the restore root
 * is open. `created_folders` is shared by every folder, so a parent is created once.
 */
export interface MailboxRestoreRun extends RestoreProgressScope, RestoreFolderTree {
  readonly snapshot_id: string;
  readonly root: { readonly folder_id: string; readonly display_name: string };
}
