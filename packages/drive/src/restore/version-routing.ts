import type {
  DriveOwnerRef,
  DriveUploadOptions,
  DriveVersionPlacement,
  DriveVersionRestoreOptions,
  TenantContext,
} from '@wisecom/atlas-types';
import type { SelectedVersion } from '@/versioning/version-selection';

/** A selected version and the drive its bytes are written to. */
export interface RoutedVersion extends SelectedVersion {
  readonly drive_id: string;
  /**
   * Set when the version must not overwrite a file that is already at its path, also in place. It
   * is the error reported when there is one.
   */
  readonly occupied_error?: string | undefined;
}

/** Where every selected version goes. */
export interface VersionRouting {
  readonly routed: readonly RoutedVersion[];
  /** Selected versions left out of `routed`. */
  readonly files_skipped: number;
  /** Why versions were left out: one error for several files when they share a cause. */
  readonly errors: readonly string[];
}

/** Decides where the selected versions of one owner go. */
export type VersionRouter = (
  ctx: TenantContext,
  owner: DriveOwnerRef,
  selected: readonly SelectedVersion[],
  options: DriveVersionRestoreOptions,
) => Promise<VersionRouting>;

/** Routes every version to the drive its row records, without asking whether the drive exists. */
export function route_to_recorded_drives(selected: readonly SelectedVersion[]): VersionRouting {
  return {
    routed: selected.map((candidate) => ({ ...candidate, drive_id: candidate.version.drive_id })),
    files_skipped: 0,
    errors: [],
  };
}

/**
 * How the version's upload treats a file already at its path. 'replace' on the original path becomes
 * a new service version and leaves the old current one in history. 'fail' guarantees that neither a
 * sibling copy nor a version barred by `occupied_error` silently overwrites something.
 */
export function conflict_behavior_of(
  version: RoutedVersion,
  placement: DriveVersionPlacement,
): NonNullable<DriveUploadOptions['conflict_behavior']> {
  return placement === 'in-place' && version.occupied_error === undefined ? 'replace' : 'fail';
}

/** Names the version's original path and why it was not restored. */
export function describe_version_failure(version: RoutedVersion, err: unknown): string {
  const reason = err instanceof Error ? err.message : String(err);
  const occupied = is_path_occupied(err) ? version.occupied_error : undefined;
  return `${version.original_path}: ${occupied ?? reason}`;
}

/**
 * Whether an upload failed because its path is taken. Graph answers `409` to the request, or to
 * the last chunk of an upload session, whose error names the status differently.
 */
function is_path_occupied(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { statusCode: request_status, status_code: chunk_status } = err as {
    statusCode?: unknown;
    status_code?: unknown;
  };
  return request_status === 409 || chunk_status === 409;
}
