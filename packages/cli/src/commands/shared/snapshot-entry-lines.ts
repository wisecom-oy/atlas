/** Entries a snapshot listing prints unless `--all` is given, as `atlas outlook list -s` does. */
export const DEFAULT_ENTRY_LIMIT = 50;

/** One entry of a snapshot listing: the ID `read` and `restore` take, and the columns below it. */
export interface SnapshotEntryLine {
  readonly id: string;
  readonly fields: readonly string[];
}

/**
 * Prints each entry as its full ID on one line and its aligned columns indented below it, capped at
 * {@link DEFAULT_ENTRY_LIMIT} unless `show_all` is set.
 *
 * The ID is written with `console.log`, never through a table or Ink: both fit text to the terminal
 * width, and a Graph item ID runs past 150 characters, so a truncated or wrapped ID would no longer
 * be the one `--event` or `--contact` accepts.
 */
export function print_snapshot_entry_lines(
  lines: readonly SnapshotEntryLine[],
  show_all: boolean,
): void {
  const shown = show_all ? lines : lines.slice(0, DEFAULT_ENTRY_LIMIT);
  const widths = column_widths(shown);
  for (const line of shown) {
    console.log(line.id);
    console.log(`  ${pad_columns(line.fields, widths)}`);
  }
  if (shown.length < lines.length) {
    console.log(`\n... (${shown.length} of ${lines.length} shown, use --all for full list)`);
  }
}

/** The widest value of each column across the printed lines. */
function column_widths(lines: readonly SnapshotEntryLine[]): number[] {
  const widths: number[] = [];
  for (const line of lines) {
    line.fields.forEach((field, index) => {
      widths[index] = Math.max(widths[index] ?? 0, field.length);
    });
  }
  return widths;
}

/** Pads every column but the last to its width, so the columns of consecutive entries align. */
function pad_columns(fields: readonly string[], widths: readonly number[]): string {
  return fields
    .map((field, index) => (index === fields.length - 1 ? field : field.padEnd(widths[index] ?? 0)))
    .join('  ')
    .trimEnd();
}
