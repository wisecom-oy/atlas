import type {
  CalendarMailboxStats,
  ContactsMailboxStats,
  FullSnapshotHistoryStats,
} from '@wisecom/atlas-types';
import { Box, Text } from 'ink';
import type { ReactElement } from 'react';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { KeyValueList } from '@/ui/components/key-value-list';
import type { KeyValueItem } from '@/ui/components/key-value-list';
import { DataTable } from '@/ui/components/data-table';
import type { TableColumn } from '@/ui/components/data-table';
import { render_static_view } from '@/ui/render';
import { format_bytes, format_microseconds } from '@/command-formatters';

/** The words one workload uses for its items, their containers, and what each item carries. */
interface WorkloadLabels {
  readonly scope: 'calendar' | 'contacts';
  /** `Events` or `Contacts`. */
  readonly items: string;
  /** `Calendars` or `Folders`, the table heading. */
  readonly containers: string;
  /** `Calendar` or `Folder`, the name column. */
  readonly container: string;
  /** `Attachments` or `Photos`. */
  readonly extras: string;
  /** `Attachment` or `Photo`, before ` size`. */
  readonly extra: string;
  /** Short column header for the extras count: `Att` or `Photos`. */
  readonly extras_column: string;
  /** Short column header for the extras size: `Att size` or `Photo size`. */
  readonly extra_size_column: string;
}

const CALENDAR_LABELS: WorkloadLabels = {
  scope: 'calendar',
  items: 'Events',
  containers: 'Calendars',
  container: 'Calendar',
  extras: 'Attachments',
  extra: 'Attachment',
  extras_column: 'Att',
  extra_size_column: 'Att size',
};

const CONTACTS_LABELS: WorkloadLabels = {
  scope: 'contacts',
  items: 'Contacts',
  containers: 'Folders',
  container: 'Folder',
  extras: 'Photos',
  extra: 'Photo',
  extras_column: 'Photos',
  extra_size_column: 'Photo size',
};

/** The newest snapshot's counts, for the overview and one container row alike. */
interface ContentTotals {
  readonly items: number;
  readonly size_bytes: number;
  readonly extras: number;
  readonly extra_size_bytes: number;
}

/** Calendar and Contacts stats in one shape, so both render through the same view. */
interface FullSnapshotView extends ContentTotals {
  readonly history: FullSnapshotHistoryStats;
  readonly containers: ({ readonly name: string } & ContentTotals)[];
  readonly months: { month: string; snapshots: number; items: number; size: string }[];
}

/** Renders one mailbox's Calendar statistics as banner, overview, and tables. */
export async function print_calendar_stats(stats: CalendarMailboxStats): Promise<void> {
  await print_full_snapshot_stats(CALENDAR_LABELS, {
    history: stats,
    items: stats.total_events,
    size_bytes: stats.total_size_bytes,
    extras: stats.attachment_count,
    extra_size_bytes: stats.attachment_size_bytes,
    containers: stats.calendars.map((calendar) => ({
      name: calendar.calendar_name,
      items: calendar.event_count,
      size_bytes: calendar.total_size_bytes,
      extras: calendar.attachment_count,
      extra_size_bytes: calendar.attachment_size_bytes,
    })),
    months: stats.monthly_breakdown.map((month) => ({
      month: month.month,
      snapshots: month.snapshot_count,
      items: month.event_count,
      size: format_bytes(month.size_bytes),
    })),
  });
}

/** Renders one mailbox's Contacts statistics as banner, overview, and tables. */
export async function print_contacts_stats(stats: ContactsMailboxStats): Promise<void> {
  await print_full_snapshot_stats(CONTACTS_LABELS, {
    history: stats,
    items: stats.total_contacts,
    size_bytes: stats.total_size_bytes,
    extras: stats.photo_count,
    extra_size_bytes: stats.photo_size_bytes,
    containers: stats.folders.map((folder) => ({
      name: folder.folder_name,
      items: folder.contact_count,
      size_bytes: folder.total_size_bytes,
      extras: folder.photo_count,
      extra_size_bytes: folder.photo_size_bytes,
    })),
    months: stats.monthly_breakdown.map((month) => ({
      month: month.month,
      snapshots: month.snapshot_count,
      items: month.contact_count,
      size: format_bytes(month.size_bytes),
    })),
  });
}

async function print_full_snapshot_stats(
  labels: WorkloadLabels,
  view: FullSnapshotView,
): Promise<void> {
  await render_static_view(
    <Box flexDirection="column">
      <Banner
        title={banner_title(labels.scope, 'Statistics')}
        subtitle={`Mailbox: ${view.history.owner_id}`}
      />
      <Text bold>Overview</Text>
      <KeyValueList items={build_overview_items(labels, view)} />
      {view.containers.length > 0 ? <ContainerTable labels={labels} view={view} /> : undefined}
      {view.months.length > 0 ? <MonthTable labels={labels} view={view} /> : undefined}
    </Box>,
  );
}

/** The history first, then the newest snapshot's totals, then the aggregation time. */
function build_overview_items(labels: WorkloadLabels, view: FullSnapshotView): KeyValueItem[] {
  return [
    ...history_items(view.history),
    { label: labels.items, value: String(view.items) },
    { label: 'Total size', value: format_bytes(view.size_bytes) },
    { label: labels.extras, value: String(view.extras) },
    { label: `${labels.extra} size`, value: format_bytes(view.extra_size_bytes) },
    { label: 'Aggregation time', value: format_microseconds(view.history.aggregation_us) },
  ];
}

function history_items(history: FullSnapshotHistoryStats): KeyValueItem[] {
  const snapshots = { label: 'Snapshots', value: String(history.snapshot_count) };
  if (history.latest_backup_at === undefined) {
    return [snapshots, { label: 'Latest backup', value: 'never backed up' }];
  }
  return [
    snapshots,
    { label: 'First backup', value: history.first_backup_at ?? '-' },
    { label: 'Latest backup', value: history.latest_backup_at },
    { label: 'Latest snapshot', value: history.latest_snapshot_id ?? '-' },
  ];
}

interface ContainerRow {
  name: string;
  items: number;
  size: string;
  extras: number;
  extra_size: string;
}

function ContainerTable({
  labels,
  view,
}: {
  labels: WorkloadLabels;
  view: FullSnapshotView;
}): ReactElement {
  const columns: TableColumn<ContainerRow>[] = [
    { key: 'name', header: labels.container, max_width: 36 },
    { key: 'items', header: labels.items },
    { key: 'size', header: 'Size' },
    { key: 'extras', header: labels.extras_column },
    { key: 'extra_size', header: labels.extra_size_column },
  ];
  const rows: ContainerRow[] = view.containers.map((container) => ({
    name: container.name,
    items: container.items,
    size: format_bytes(container.size_bytes),
    extras: container.extras,
    extra_size: format_bytes(container.extra_size_bytes),
  }));
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{`${labels.containers} (latest snapshot)`}</Text>
      <DataTable columns={columns} rows={rows} />
    </Box>
  );
}

type MonthRow = FullSnapshotView['months'][number];

function MonthTable({
  labels,
  view,
}: {
  labels: WorkloadLabels;
  view: FullSnapshotView;
}): ReactElement {
  const columns: TableColumn<MonthRow>[] = [
    { key: 'month', header: 'Month' },
    { key: 'snapshots', header: 'Snapshots' },
    { key: 'items', header: labels.items },
    { key: 'size', header: 'Size' },
  ];
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>Monthly Breakdown</Text>
      <Text dimColor>{`${labels.items} and size of each month's newest snapshot`}</Text>
      <DataTable columns={columns} rows={view.months} />
    </Box>
  );
}
