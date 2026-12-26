import type { NotFoundStreak } from '@/domain/shared/failed-item';

/**
 * A file whose historical versions a drive backup has not finished capturing.
 *
 * The file's content can be in storage while its versions are not: the run stored the content,
 * then stopped before the version capture finished. The next run finds the content already
 * stored, and without this record it would read that as "nothing changed" and skip the versions
 * for good (issue #858). The record is kept until a capture of the file finishes with no failed
 * version.
 *
 * Delta never presents an unchanged file again, so a run reads each pending file that delta did not
 * present by id and captures what it still owes (issue #1071).
 */
export interface PendingVersionCapture {
  /**
   * The drive or library the file lives in, which the run reads it from by id. Absent on records
   * written before issue #1071, which a run looks for in each drive or library it scans.
   */
  readonly drive_id?: string;
  /**
   * Versions the run listed whose content read answered "not found", by version id. One such
   * answer is not proof the version is gone, so it is accepted as expired only once the streak
   * confirms it (issue #855).
   */
  readonly not_found?: Readonly<Record<string, NotFoundStreak>>;
  /**
   * Set while the file's read by id keeps answering "not found". One such answer is not proof the
   * file was deleted, so the record is dropped only once the streak confirms it (issue #850).
   */
  readonly item_not_found?: NotFoundStreak;
}
