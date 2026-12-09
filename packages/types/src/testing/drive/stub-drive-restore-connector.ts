import type { DriveSharingWriteOutcome } from '@/ports/drive/drive-sharing.port';
import type { DriveOwnerRef, DriveRef } from '@/ports/drive/drive-ref.port';
import type { LargeFileContent } from '@/ports/drive/large-file-content.port';
import type { DriveUploadTarget } from '@/ports/drive/upload-target.port';

/** A drive or document library as both drive connectors list it. */
export interface StubRestoreDrive {
  readonly drive_id: string;
  readonly drive_name: string;
}

/**
 * The connector calls a drive restore makes: listing the target's drives or libraries, creating
 * folders, uploading files and reapplying sharing. Both `OneDriveConnector` and
 * `SharePointSiteConnector` have these methods with these signatures.
 */
export interface DriveRestoreConnector {
  list_drives(owner: DriveOwnerRef): Promise<StubRestoreDrive[]>;
  list_document_libraries(site: DriveOwnerRef): Promise<StubRestoreDrive[]>;
  create_folder(drive: DriveRef, parent_id: string, folder_name: string): Promise<string>;
  upload_small_file(target: DriveUploadTarget, content: Buffer): Promise<string | undefined>;
  upload_large_file(
    target: DriveUploadTarget,
    content: LargeFileContent,
  ): Promise<string | undefined>;
  grant_item_access(drive_id: string, item_id: string): Promise<DriveSharingWriteOutcome>;
  create_item_link(drive_id: string, item_id: string): Promise<DriveSharingWriteOutcome>;
}

/**
 * One restore call and where it was addressed. A call that takes a ref records its tenant, owner
 * (the site for SharePoint) and drive; a sharing call names only the drive and the item.
 */
export interface DriveRestoreCall {
  readonly method: keyof DriveRestoreConnector;
  readonly tenant_id?: string;
  readonly owner_id?: string;
  readonly drive_id?: string;
  /** The item a sharing write was sent to. */
  readonly item_id?: string;
}

export interface StubDriveRestoreConnector {
  readonly connector: DriveRestoreConnector;
  /** Every call in order, with where it was addressed. */
  readonly calls: DriveRestoreCall[];
}

/** The tenant, owner and drive of a ref or an upload target, without its other fields. */
function address_of(
  ref: DriveOwnerRef & { readonly drive_id?: string },
): Omit<DriveRestoreCall, 'method'> {
  return {
    tenant_id: ref.tenant_id,
    owner_id: ref.owner_id,
    ...(ref.drive_id === undefined ? {} : { drive_id: ref.drive_id }),
  };
}

/**
 * A restore's connector over the target's `drives`, recording where each call was addressed.
 * Created folders and uploaded files get ids that carry their drive, and every sharing write
 * applies.
 */
export function stub_drive_restore_connector(
  drives: readonly StubRestoreDrive[],
): StubDriveRestoreConnector {
  const calls: DriveRestoreCall[] = [];
  let sequence = 0;
  const applied: DriveSharingWriteOutcome = { status: 'applied' };
  const connector: DriveRestoreConnector = {
    list_drives: async (owner) => {
      calls.push({ method: 'list_drives', ...address_of(owner) });
      return [...drives];
    },
    list_document_libraries: async (site) => {
      calls.push({ method: 'list_document_libraries', ...address_of(site) });
      return [...drives];
    },
    create_folder: async (drive, _parent_id, folder_name) => {
      calls.push({ method: 'create_folder', ...address_of(drive) });
      return `${drive.drive_id}/folder-${++sequence}-${folder_name}`;
    },
    upload_small_file: async (target) => {
      calls.push({ method: 'upload_small_file', ...address_of(target) });
      return `${target.drive_id}/item-${++sequence}`;
    },
    upload_large_file: async (target) => {
      calls.push({ method: 'upload_large_file', ...address_of(target) });
      return `${target.drive_id}/item-${++sequence}`;
    },
    grant_item_access: async (drive_id, item_id) => {
      calls.push({ method: 'grant_item_access', drive_id, item_id });
      return applied;
    },
    create_item_link: async (drive_id, item_id) => {
      calls.push({ method: 'create_item_link', drive_id, item_id });
      return applied;
    },
  };
  return { connector, calls };
}
