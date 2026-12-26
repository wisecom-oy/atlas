import React from 'react';
import { logger } from '@wisecom/atlas-core';
import type {
  OneDriveVerificationResult,
  SharePointVerificationResult,
} from '@wisecom/atlas-types';
import { note_unverified_chain } from '@/command-chain-gap';
import { report_unreadable_keys } from '@/command-unreadable-objects';
import {
  count_unreadable,
  note_unreadable_objects,
  verification_failure_lines,
} from '@/commands/shared/verification-failure-lines';
import { ErrorList } from '@/ui/components/error-list';
import { render_static_view } from '@/ui/render';

/** Prints what a OneDrive or SharePoint verification found and sets exit 1 on any failure. */
export async function report_drive_verification(
  result: OneDriveVerificationResult | SharePointVerificationResult,
): Promise<void> {
  report_unreadable_keys(result.unreadable_keys);
  note_unverified_chain(result);
  if (result.failed_file_ids.length === 0 && result.index_issues.length === 0) {
    logger.success(`All ${result.total_checked} entries passed verification`);
    return;
  }

  logger.error(
    `Failures: files=${result.failed_file_ids.length}, index=${result.index_issues.length}`,
  );
  const failures = [
    ...verification_failure_lines(result.failed_file_ids, result.failures),
    ...result.index_issues.map((issue) => `index: ${issue}`),
  ];
  await render_static_view(<ErrorList errors={failures} max={failures.length} />);
  note_unreadable_objects(count_unreadable(result.failures));
  process.exitCode = 1;
}
