/**
 * The tenant and the owning segment of a drive: the user who owns a OneDrive, or the site that
 * holds a SharePoint document library. Connector methods that list an owner's drives, libraries
 * or subsites take it.
 */
export interface DriveOwnerRef {
  readonly tenant_id: string;
  /** The drive owner for OneDrive, the site for SharePoint. */
  readonly owner_id: string;
}

/**
 * One drive of an owner. Connector methods that read or write inside a drive take it, and a
 * restore builds it from the target owner and drive, never from the snapshot's source.
 */
export interface DriveRef extends DriveOwnerRef {
  readonly drive_id: string;
}
