import { Box, Text } from 'ink';
import { Fragment } from 'react';
import type { ReactElement } from 'react';
import { table_width_budget } from '@/ui/output-width';

export interface TableColumn<Row> {
  key: keyof Row & string;
  header: string;
  /** Hard cap; longer cells are truncated with a trailing `~`. */
  max_width?: number;
  align?: 'left' | 'right';
  /** Ink color for a cell, decided per row. */
  color?: (row: Row) => string | undefined;
}

interface DataTableProps<Row> {
  columns: TableColumn<Row>[];
  rows: Row[];
}

function cell_text(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value);
}

function fit(text: string, width: number, align: 'left' | 'right'): string {
  const truncated = text.length > width ? text.slice(0, width - 1) + '~' : text;
  return align === 'right' ? truncated.padStart(width) : truncated.padEnd(width);
}

const MIN_COLUMN_WIDTH = 8;
const COLUMN_GAP = 2;

/**
 * Shrinks columns widest-first until the table (plus inter-column gaps) fits the budget.
 * Columns never go below their header length or MIN_COLUMN_WIDTH, whichever is larger.
 */
function fit_widths_to_budget(widths: number[], header_lengths: number[], budget: number): void {
  let total = widths.reduce((sum, w) => sum + w, 0);
  while (total > budget) {
    let widest = -1;
    for (let i = 0; i < widths.length; i++) {
      const floor = Math.max(header_lengths[i] ?? 0, MIN_COLUMN_WIDTH);
      if (widths[i]! > floor && (widest === -1 || widths[i]! > widths[widest]!)) widest = i;
    }
    if (widest === -1) break;
    widths[widest]!--;
    total--;
  }
}

interface TableLineProps {
  cells: ReactElement[];
  /** Set for a table that may be wider than Ink's layout: a width no line of it exceeds. */
  unlimited_width: number | undefined;
}

/**
 * One line of the table. Ink draws no gap that lies beyond its layout width, so a table free to
 * pass that width carries its gaps as text.
 */
function TableLine({ cells, unlimited_width }: TableLineProps): ReactElement {
  if (unlimited_width === undefined) return <Box gap={COLUMN_GAP}>{cells}</Box>;
  return (
    <Box width={unlimited_width} flexShrink={0}>
      <Text>
        {cells.map((cell, i) => (
          <Fragment key={cell.key}>
            {i > 0 ? ' '.repeat(COLUMN_GAP) : ''}
            {cell}
          </Fragment>
        ))}
      </Text>
    </Box>
  );
}

/** Column-aligned table with bold headers; replaces hand-padded console tables. */
export function DataTable<Row extends object>({
  columns,
  rows,
}: DataTableProps<Row>): ReactElement {
  const widths = columns.map((col) => {
    const content = rows.reduce(
      (max, row) => Math.max(max, cell_text(row[col.key]).length),
      col.header.length,
    );
    return Math.min(content, col.max_width ?? content);
  });
  const gaps = COLUMN_GAP * Math.max(widths.length - 1, 0);
  const budget = table_width_budget();
  fit_widths_to_budget(
    widths,
    columns.map((col) => col.header.length),
    budget - gaps,
  );
  // Twice the character count, since a CJK character or an emoji fills two columns.
  const unlimited_width =
    budget === Number.POSITIVE_INFINITY
      ? 2 * widths.reduce((sum, width) => sum + width, gaps)
      : undefined;

  const header = columns.map((col, i) => (
    <Text key={col.key} bold>
      {fit(col.header, widths[i]!, col.align ?? 'left')}
    </Text>
  ));
  const separator = columns.map((col, i) => (
    <Text key={col.key} dimColor>
      {'-'.repeat(widths[i]!)}
    </Text>
  ));
  const row_cells = (row: Row): ReactElement[] =>
    columns.map((col, i) => {
      const color = col.color?.(row);
      return (
        <Text key={col.key} {...(color === undefined ? {} : { color })}>
          {fit(cell_text(row[col.key]), widths[i]!, col.align ?? 'left')}
        </Text>
      );
    });

  return (
    <Box flexDirection="column">
      <TableLine cells={header} unlimited_width={unlimited_width} />
      <TableLine cells={separator} unlimited_width={unlimited_width} />
      {rows.map((row, row_index) => (
        <TableLine key={row_index} cells={row_cells(row)} unlimited_width={unlimited_width} />
      ))}
    </Box>
  );
}
