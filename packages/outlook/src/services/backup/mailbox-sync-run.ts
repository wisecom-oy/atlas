import type {
  BackupProgressReporter,
  MailboxConnector,
  ObjectLockPolicy,
  SyncOptions,
  TenantContext,
} from '@wisecom/atlas-types';

/** The tenant and mailbox one backup run captures. */
export interface BackupMailbox {
  readonly tenant_id: string;
  readonly owner_id: string;
}

/** The mailbox a backup run reads from, and the connector it reads through. */
export interface MailboxSource extends BackupMailbox {
  readonly connector: MailboxConnector;
}

/** Where a run's messages and attachments are read from and stored to. */
export interface MessageCaptureScope extends MailboxSource {
  readonly ctx: TenantContext;
  readonly object_lock_policy?: ObjectLockPolicy;
}

/**
 * What one mailbox backup run holds unchanged from its first folder to its last. Built once the
 * folders, the resume state and the progress reporter are known, and handed to each folder sync.
 */
export interface MailboxSyncRun extends MailboxSource {
  readonly ctx: TenantContext;
  readonly options: SyncOptions;
  readonly progress: BackupProgressReporter;
  /** The delta link each folder resumes from, by folder id. */
  readonly saved_links: Record<string, string>;
  readonly previous_entry_count: number;
  /** Messages across every selected folder, for the run's progress and rate. */
  readonly global_total: number;
  readonly sync_start: number;
  readonly should_interrupt: () => boolean;
  readonly should_force_stop: () => boolean;
}
