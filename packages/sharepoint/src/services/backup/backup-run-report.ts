import { describe_failed_items } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { with_run_object_lock } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { with_summary_unreadable_keys } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import { merge_damaged_manifest_keys } from '@wisecom/atlas-drive/backup/run-outcome/damaged-manifest-report';
import {
  build_package_warnings,
  sum_package_reports,
} from '@wisecom/atlas-drive/backup/run-outcome/package-item-reporter';
import { build_version_errors } from '@wisecom/atlas-drive/backup/run-outcome/version-failure-errors';
import type { SharePointBackupOptions, SharePointBackupResult } from '@wisecom/atlas-types';
import type { SiteRunFigures } from '@/services/backup/backup-builders';
import type { SharePointLibraryScanResult } from '@/services/backup/backup-library-scan';
import type { SiteBackupResume } from '@/services/backup/backup-run-start';
import type { SiteBackupScan } from '@/services/backup/backup-run-scan';

/** The counts, errors, warnings and health verdict the run reports from its scan. */
export function summarize_run_figures(
  scan: SharePointLibraryScanResult,
  ...chain_warnings: (string | undefined)[]
): SiteRunFigures {
  const warnings = [
    ...chain_warnings.filter((warning) => warning !== undefined),
    ...build_package_warnings(sum_package_reports(scan.package_reports)),
    ...describe_failed_items(scan.failed_items),
  ];
  // Version downloads that failed for an unexpected reason leave history out
  // of the snapshot: an error, not a warning, so the run exits EXIT_PARTIAL
  // like every other incomplete backup (issue #92).
  const errors = [
    ...scan.errors,
    ...build_version_errors(
      scan.version_stats.total_versions_failed,
      scan.version_stats.version_failures,
    ),
  ];
  const healthy =
    !scan.interrupted && errors.length === 0 && Object.keys(scan.failed_items).length === 0;
  return {
    libraries_scanned: scan.libraries_scanned,
    files_stored: scan.files_stored,
    files_deduplicated: scan.files_deduplicated,
    deleted_items: scan.deleted_items,
    versions_stored: scan.version_stats.total_versions_stored,
    versions_unavailable: scan.version_stats.total_versions_unavailable,
    errors,
    warnings,
    interrupted: scan.interrupted,
    healthy,
  };
}

/**
 * Reports the run as completed or interrupted, then adds the damaged manifests it saw and its
 * Object Lock policy to the result.
 */
export function report_backup_outcome(
  options: SharePointBackupOptions,
  start: SiteBackupResume,
  scan: SiteBackupScan,
  result: SharePointBackupResult,
): SharePointBackupResult {
  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'sharepoint',
    phase: scan.result.interrupted ? 'interrupted' : 'completed',
    processed: scan.result.items_processed,
  });
  const unreadable_keys = merge_damaged_manifest_keys(
    start.head.unreadable_keys,
    scan.skipped_manifests,
  );
  const reported = with_summary_unreadable_keys(result, unreadable_keys);
  return with_run_object_lock(reported, start.retention.object_lock);
}
