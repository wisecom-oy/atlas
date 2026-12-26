import { logger } from '@wisecom/atlas-core';
import type { RetentionExtensionReport } from '@wisecom/atlas-types';

/**
 * Prints what a backup with `--extend-retention` did to the objects its snapshot reuses. A failure
 * is among the run's errors too, which set the exit code.
 */
export function report_retention_extension(report: RetentionExtensionReport | undefined): void {
  if (report === undefined) return;
  const { extended, already_sufficient, failed, checked_all_content } = report;
  const line =
    `Retention of reused objects: ${extended} extended, ` +
    `${already_sufficient} already long enough, ${failed} failed`;
  const scope = checked_all_content
    ? ''
    : ' (content an earlier run locked for long enough is not counted)';
  if (failed > 0) logger.warn(line + scope);
  else logger.info(line + scope);
}
