import { describe_failed_items } from '@wisecom/atlas-core/services/shared/backup-item-tracking/failed-item-ledger';
import { with_run_object_lock } from '@wisecom/atlas-core/services/shared/object-lock/manifest-object-lock';
import { emit_operation_progress } from '@wisecom/atlas-core/services/shared/run-lifecycle/operation-progress';
import { with_summary_unreadable_keys } from '@wisecom/atlas-core/services/shared/stored-objects/unreadable-object-report';
import { append_all } from '@wisecom/atlas-core/utils/append-all';
import { merge_damaged_manifest_keys } from '@wisecom/atlas-drive/backup/run-outcome/damaged-manifest-report';
import { build_package_warnings } from '@wisecom/atlas-drive/backup/run-outcome/package-item-reporter';
import { build_version_errors } from '@wisecom/atlas-drive/backup/run-outcome/version-failure-errors';
import type { OneDriveBackupOptions, OneDriveBackupResult } from '@wisecom/atlas-types';
import type { DriveRunFigures } from '@/services/backup/backup-builders';
import type { DriveScanAccumulators } from '@/services/backup/backup-drive-processor';
import type { DriveBackupResume } from '@/services/backup/backup-run-start';
import type { DriveBackupScan } from '@/services/backup/backup-run-scan';
import type { VersionStats } from '@/services/backup/delta-item-processor';

/** The counts, errors, warnings and health verdict the run reports from its scan. */
export function summarize_run_figures(
  scan: DriveScanAccumulators,
  version_stats: VersionStats,
  outlived_warning: string | undefined,
): DriveRunFigures {
  const warnings: string[] = outlived_warning === undefined ? [] : [outlived_warning];
  // Version downloads that failed for an unexpected reason leave history out
  // of the snapshot: an error, not a warning, so the run exits EXIT_PARTIAL
  // like every other incomplete backup (issue #92).
  const errors = [
    ...scan.errors,
    ...build_version_errors(version_stats.total_versions_failed, version_stats.version_failures),
  ];
  append_all(warnings, build_package_warnings(scan.package_report));
  // Files left un-backed-up are the run's headline problem: warn per item and
  // hold the run unhealthy until the ledger is empty.
  append_all(warnings, describe_failed_items(scan.failed_items));
  const healthy =
    !scan.interrupted && errors.length === 0 && Object.keys(scan.failed_items).length === 0;
  return {
    drives_scanned: scan.drives_scanned,
    files_stored: scan.files_stored,
    files_deduplicated: scan.files_deduplicated,
    deleted_items: scan.deleted_items,
    versions_stored: version_stats.total_versions_stored,
    versions_unavailable: version_stats.total_versions_unavailable,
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
  options: OneDriveBackupOptions,
  start: DriveBackupResume,
  scan: DriveBackupScan,
  result: OneDriveBackupResult,
): OneDriveBackupResult {
  emit_operation_progress(options, {
    operation: 'backup',
    workload: 'onedrive',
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
