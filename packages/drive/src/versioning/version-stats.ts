import { append_all } from '@wisecom/atlas-core/utils/append-all';
import type { VersionSyncResult } from '@/versioning/version-sync';

/** Adds one file's version sync outcome to the run's version totals and named failures. */
export function accumulate_version_stats(
  result: VersionSyncResult,
  current: {
    total_versions_stored: number;
    total_versions_unavailable: number;
    total_versions_failed: number;
    version_failures?: string[];
  },
  set: (stored: number, unavailable: number, failed: number) => void,
): void {
  if (result.named_failures) append_all((current.version_failures ??= []), result.named_failures);
  set(
    current.total_versions_stored + result.new_versions_stored,
    current.total_versions_unavailable + result.versions_unavailable,
    current.total_versions_failed + result.versions_failed,
  );
}
