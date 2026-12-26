/** Columns Ink lays text out in when stdout has no width of its own. */
const ASSUMED_COLUMNS = 80;

let columns_assumed = false;

/**
 * Gives a stdout that is not a terminal a width. Node sets `process.stdout.columns` only for a TTY,
 * and for any other stdout Ink asks stderr, `/dev/tty`, `tput` and `resize` instead. A scheduler or
 * wrapper whose terminal reports one column then got its output one character per line, with every
 * value cut to its first character (issue #804). `COLUMNS` decides when it is set, the POSIX
 * convention, and otherwise 80 columns are assumed. A terminal keeps its own width.
 *
 * This runs at module load, so it must never throw: on some stdout implementations `columns` is a
 * read-only accessor, and an exception here would take down every command before it starts.
 */
export function apply_output_width(): void {
  if (process.stdout.isTTY) return;
  const requested = Number(process.env['COLUMNS']);
  const is_requested = Number.isInteger(requested) && requested > 0;
  try {
    Object.defineProperty(process.stdout, 'columns', {
      value: is_requested ? requested : ASSUMED_COLUMNS,
      configurable: true,
    });
    columns_assumed = !is_requested;
  } catch {
    // A stdout that refuses the override keeps its own width; layout is cosmetic, crashing is not.
  }
}

/**
 * The widest a table may be: the width of the terminal, or the one `COLUMNS` asks for. Unlimited
 * when neither exists, because cutting a cell to fit an assumed width loses part of a URL or an ID
 * from a log or a file for nothing.
 */
export function table_width_budget(): number {
  if (columns_assumed) return Number.POSITIVE_INFINITY;
  return process.stdout.columns || ASSUMED_COLUMNS;
}
