/**
 * Counts in a workload-neutral shape: items, their bytes, and what each item carries besides
 * (a Calendar event's attachments, a contact's photo). Each workload maps them to its own names.
 */
export interface ContainerTotals {
  item_count: number;
  /** Item bytes plus extra bytes. */
  total_size_bytes: number;
  extra_count: number;
  extra_size_bytes: number;
}

/** A calendar or contact folder as the snapshot lists it. */
export interface SnapshotContainer {
  readonly id: string;
  readonly name: string;
}

/** One item's contribution to the container that holds it. */
export interface ItemTotals {
  readonly container_id: string;
  readonly size_bytes: number;
  readonly extra_count: number;
  readonly extra_size_bytes: number;
}

/** One container's totals in the newest snapshot. */
export interface ContainerRow extends ContainerTotals {
  readonly id: string;
  readonly name: string;
}

/** The rows per container and their sum. */
export interface GroupedContainerTotals {
  readonly rows: ContainerRow[];
  readonly totals: ContainerTotals;
}

/**
 * Groups a snapshot's items by container: one row per container the snapshot lists, in its order
 * and empty ones included, then one for any container an item names that the list lacks, labelled
 * with its ID.
 */
export function group_container_totals(
  containers: readonly SnapshotContainer[],
  items: readonly ItemTotals[],
): GroupedContainerTotals {
  const rows = new Map<string, ContainerRow>();
  for (const container of containers) {
    rows.set(container.id, { id: container.id, name: container.name, ...empty_totals() });
  }
  for (const item of items) {
    let row = rows.get(item.container_id);
    if (row === undefined) {
      row = { id: item.container_id, name: item.container_id, ...empty_totals() };
      rows.set(item.container_id, row);
    }
    add_item(row, item);
  }
  const listed = [...rows.values()];
  return { rows: listed, totals: sum_rows(listed) };
}

function add_item(row: ContainerTotals, item: ItemTotals): void {
  row.item_count += 1;
  row.total_size_bytes += item.size_bytes + item.extra_size_bytes;
  row.extra_count += item.extra_count;
  row.extra_size_bytes += item.extra_size_bytes;
}

function sum_rows(rows: readonly ContainerTotals[]): ContainerTotals {
  const totals = empty_totals();
  for (const row of rows) {
    totals.item_count += row.item_count;
    totals.total_size_bytes += row.total_size_bytes;
    totals.extra_count += row.extra_count;
    totals.extra_size_bytes += row.extra_size_bytes;
  }
  return totals;
}

function empty_totals(): ContainerTotals {
  return { item_count: 0, total_size_bytes: 0, extra_count: 0, extra_size_bytes: 0 };
}
