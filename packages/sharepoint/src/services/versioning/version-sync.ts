import type { SharePointDeltaItem } from '@wisecom/atlas-types';
import {
  sync_file_versions as sync_drive_file_versions,
  type VersionHistoryState,
  type VersionSyncOutcome,
} from '@wisecom/atlas-drive/versioning/version-sync';
import { capture_owed_file_versions as capture_owed_drive_file_versions } from '@wisecom/atlas-drive/versioning/owed-version-capture';
import type { RunVersionCollector } from '@wisecom/atlas-drive/versioning/run-version-collector';
import type { ProviderVersionCaptureScope } from '@wisecom/atlas-drive/versioning/version-capture-scope';
import { SHAREPOINT_KEYS } from '@/services/shared/storage-keys';

export {
  type VersionHistoryState,
  type VersionSyncOutcome,
  type VersionSyncResult,
} from '@wisecom/atlas-drive/versioning/version-sync';
export {
  collect_run_versions,
  forget_pending_versions,
  type RunVersionCollector,
} from '@wisecom/atlas-drive/versioning/run-version-collector';

/**
 * Stores every historical version of the file that the dedup watermark does not already cover.
 * `scope.owner_id` is the site.
 */
export async function sync_file_versions(
  scope: ProviderVersionCaptureScope,
  item: SharePointDeltaItem,
  history: VersionHistoryState,
): Promise<VersionSyncOutcome> {
  return sync_drive_file_versions({ ...scope, keys: SHAREPOINT_KEYS }, item, history);
}

/**
 * Captures the file's historical versions when its content was just stored, an earlier capture did
 * not finish (issue #858), or none was recorded at the file's current eTag (issue #1158).
 * `undefined` when nothing was owed and Graph was not asked.
 */
export async function capture_owed_file_versions(
  scope: ProviderVersionCaptureScope,
  item: SharePointDeltaItem,
  versions: RunVersionCollector,
  content_deduplicated: boolean,
): Promise<VersionSyncOutcome | undefined> {
  return capture_owed_drive_file_versions(
    { ...scope, keys: SHAREPOINT_KEYS },
    item,
    versions,
    content_deduplicated,
  );
}
