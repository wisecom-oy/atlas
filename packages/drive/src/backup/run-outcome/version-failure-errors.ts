/**
 * Reports version downloads that failed for an unexpected reason as run errors: one line for each
 * file whose failure is known by name, such as a version list Graph did not return (issue #1161),
 * and one line that counts the rest. Those versions are left out of the snapshot, so the run is
 * incomplete and exits partial (issue #92).
 */
export function build_version_errors(
  total_versions_failed: number,
  named_failures: readonly string[] = [],
): string[] {
  const unnamed = total_versions_failed - named_failures.length;
  if (unnamed <= 0) return [...named_failures];
  return [
    ...named_failures,
    `${unnamed} version download(s) failed unexpectedly ` +
      `-- see the per-version reasons above; those versions are not in this snapshot`,
  ];
}
