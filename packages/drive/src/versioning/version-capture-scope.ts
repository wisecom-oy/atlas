import type { TenantContext } from '@wisecom/atlas-types';
import type { DriveContentConnector } from '@/drive-ports';
import type { DriveStorageKeys } from '@/shared/storage-keys';

/**
 * Where a historical version's content is read from and stored: the provider's key layout and
 * connector, the tenant context, and the owning segment the content is written under.
 */
export interface VersionContentScope {
  readonly keys: DriveStorageKeys;
  readonly connector: DriveContentConnector;
  readonly ctx: TenantContext;
  /** The drive owner for OneDrive, the site for SharePoint. */
  readonly owner_id: string;
  readonly abort_signal?: AbortSignal | undefined;
}

/** A content scope plus the snapshot the captured version rows are recorded against. */
export interface VersionCaptureScope extends VersionContentScope {
  readonly snapshot_id: string;
}

/** What a provider's caller supplies for a capture; the provider adds its own key layout. */
export type ProviderVersionCaptureScope = Omit<VersionCaptureScope, 'keys'>;
