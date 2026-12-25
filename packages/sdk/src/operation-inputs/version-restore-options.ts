import { types } from 'node:util';
import type { DriveVersionRestoreOptions, SdkOperationOptions } from '@wisecom/atlas-types';
import type { Camelize } from '@wisecom/atlas-types/public/case-convert';
import { adapt_provided_operation_options } from '@/operation-inputs/operation-options';

/** The published `restoreVersion` options, the same for OneDrive and SharePoint. */
type VersionRestoreSdkOptions = Camelize<
  Omit<DriveVersionRestoreOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;

/**
 * Checks and converts `restoreVersion` options at the call boundary. A cutoff that is not a real
 * instant fails here with the method named: it would compare false with every version and so
 * exclude none, and a rollback to before an incident would upload what came after it (issue #1211).
 */
export function adapt_version_restore_options(
  options: VersionRestoreSdkOptions | undefined,
  method: string,
): DriveVersionRestoreOptions {
  const adapted = adapt_provided_operation_options(options, method);
  if (adapted.before !== undefined && !is_valid_date(adapted.before)) {
    throw new TypeError(
      `${method} requires before to be a valid Date, such as new Date('2026-03-10T00:00:00Z')`,
    );
  }
  return adapted;
}

/** Whether a value is a `Date` of any realm that names an instant. */
function is_valid_date(value: unknown): boolean {
  return types.isDate(value) && !Number.isNaN(value.getTime());
}
