import type { DriveFileVersionRecord } from '@/drive-ports';
import { drive_path_key } from '@/shared/manifest-entries/drive-path-key';
import { version_logical_path } from '@/versioning/version-reference';

/** A file that has had a path, and all rows of its history. */
export interface PathClaimant {
  /** The row that puts the file at the path. */
  readonly version: DriveFileVersionRecord;
  readonly history: readonly DriveFileVersionRecord[];
}

/** One backup's sight of a file: when, and whether the file was at the path. */
interface Sighting {
  readonly time: number;
  readonly at_path: boolean;
}

/** A claimant, its sightings, and the times it was modified while at the path. */
interface Timeline<Claimant> {
  readonly claimant: Claimant;
  readonly sightings: readonly Sighting[];
  readonly modified_at_path: readonly number[];
}

/**
 * Which file was at a path at the cutoff, or undefined when the rows cannot say. The order of
 * `claimants` never matters.
 *
 * Only one file can be at a path at a time, so the times at which backups saw the claimants there
 * put them in order. It is the file that the last backup up to the cutoff saw there. The file that
 * the next backup saw there takes its place in two cases: it was modified at the path between that
 * last sighting and the cutoff, or a backup up to the cutoff saw that the earlier file had left.
 * With no backup up to the cutoff it is the file that was seen there first.
 *
 * A modification time alone does not order two files, because an upload can keep an old date.
 */
export function find_occupant_at<Claimant extends PathClaimant>(
  claimants: readonly Claimant[],
  cutoff: Date | undefined,
): Claimant | undefined {
  const limit = cutoff?.getTime() ?? Infinity;
  const timelines = claimants.map(build_timeline);
  const last_before = with_highest(timelines, (timeline) => last_seen(timeline, limit));
  const first_after = with_highest(timelines, (timeline) => {
    const next = first_seen_after(timeline, limit);
    return next === undefined ? undefined : -next;
  });

  if (last_before.length > 1) return undefined;
  const [earlier] = last_before;
  const later = first_after.length === 1 ? first_after[0] : undefined;
  if (earlier === undefined || later === undefined) return (earlier ?? later)?.claimant;

  const last_sighting = last_seen(earlier, limit) ?? -Infinity;
  const until_cutoff = (time: number): boolean => time > last_sighting && time <= limit;
  const had_left = earlier.sightings.some(({ time }) => until_cutoff(time));
  const had_arrived = later.modified_at_path.some(until_cutoff);
  return (had_left || had_arrived ? later : earlier).claimant;
}

/** Reads a claimant's rows as sightings, oldest first. */
function build_timeline<Claimant extends PathClaimant>(claimant: Claimant): Timeline<Claimant> {
  const path_key = row_key(claimant.version);
  const sightings = claimant.history
    .map((row) => ({
      time: Date.parse(row.backup_at),
      at_path: row.change_type !== 'deleted' && row_key(row) === path_key,
    }))
    .filter(({ time }) => !Number.isNaN(time))
    .sort((a, b) => a.time - b.time);
  // A row has the path of its backup, not of its modification time. The file was at the path when
  // it was modified only if the next backup saw it there: it can have been moved since.
  const modified_at_path = claimant.history
    .map((row) => Date.parse(row.last_modified_at ?? ''))
    .filter((modified) => sightings.find(({ time }) => time >= modified)?.at_path === true);
  return { claimant, sightings, modified_at_path };
}

function row_key(row: DriveFileVersionRecord): string {
  return drive_path_key(row.drive_id, version_logical_path(row));
}

/** When a backup up to `limit` last saw the file at the path. */
function last_seen({ sightings }: Timeline<unknown>, limit: number): number | undefined {
  return sightings.findLast(({ at_path, time }) => at_path && time <= limit)?.time;
}

/** When a backup after `limit` first saw the file at the path. */
function first_seen_after({ sightings }: Timeline<unknown>, limit: number): number | undefined {
  return sightings.find(({ at_path, time }) => at_path && time > limit)?.time;
}

/** The items that share the highest score. Items without a score are left out. */
function with_highest<Item>(
  items: readonly Item[],
  score_of: (item: Item) => number | undefined,
): Item[] {
  let top = -Infinity;
  let leaders: Item[] = [];
  for (const item of items) {
    const score = score_of(item);
    if (score === undefined || score < top) continue;
    if (score > top) leaders = [];
    top = score;
    leaders.push(item);
  }
  return leaders;
}
