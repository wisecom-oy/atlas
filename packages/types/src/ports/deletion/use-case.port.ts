export interface DeletionResult {
  readonly deleted_objects: number;
  readonly deleted_manifests: number;
  readonly retained_objects: number;
  readonly retained_manifests: number;
  readonly failed_objects: number;
  readonly failed_manifests: number;
}

/** Deletes an Outlook mailbox's backups, or one of its snapshots. */
export interface DeletionUseCase {
  delete_mailbox_data(tenant_id: string, owner_id: string): Promise<DeletionResult>;
  delete_snapshot(tenant_id: string, snapshot_id: string): Promise<DeletionResult>;
}
