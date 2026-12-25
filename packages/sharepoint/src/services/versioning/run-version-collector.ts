import { logger } from '@wisecom/atlas-core/utils/logger';
import type {
  SharePointDeltaCursor,
  SharePointFileVersionIndexRepository,
  TenantContext,
} from '@wisecom/atlas-types';
import type { ResumableCursor } from '@wisecom/atlas-drive/shared/delta-cursor/cursor-snapshot-binding';
import type { RunVersionCollector } from '@/services/versioning/version-sync';

/**
 * Builds the run's version bookkeeping from the delta cursor.
 *
 * Steady state costs nothing: the cursor is one object the run already reads,
 * and it carries the dedup watermarks. Only a cursor written before
 * watermarks existed falls back to scanning the version index, once, to seed
 * them; from the next run on that site is on the cheap path (issue #161).
 *
 * After an erasure neither source is complete, so the run starts without watermarks and captures
 * every file's history again; storage deduplicates what was kept (issue #1154).
 */
export async function load_run_version_collector(
  file_indexes: SharePointFileVersionIndexRepository,
  ctx: TenantContext,
  site_id: string,
  resume: Pick<ResumableCursor<SharePointDeltaCursor>, 'watermark_cursor' | 'recapture_history'>,
): Promise<RunVersionCollector> {
  if (resume.recapture_history) {
    return { watermarks: {}, pending: {}, rows: new Map(), recapture_history: true };
  }
  const stored_cursor = resume.watermark_cursor;
  const carried = stored_cursor?.version_watermark_by_file_id;
  const pending = { ...(stored_cursor?.pending_versions_by_file_id ?? {}) };
  const read_etags = { ...(stored_cursor?.versions_read_etag_by_file_id ?? {}) };
  if (carried) return { watermarks: { ...carried }, pending, read_etags, rows: new Map() };
  logger.info(`Seeding version dedup watermarks for ${site_id} from the version index`);
  return {
    watermarks: await file_indexes.load_version_watermarks(ctx, site_id),
    pending,
    read_etags,
    rows: new Map(),
  };
}
